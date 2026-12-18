'use strict'

// Opt-in live capture. Never imported by the server or either processor.
const { MongoClient, ObjectId, Timestamp } = require('mongodb')
const { createHash, randomUUID } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { controlEvents, normalize } = require('./alarm-report')

function check(ok, code = 'INVALID_EVIDENCE') {
  if (!ok) throw new Error(code)
}
const label = (s) =>
  typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s
const positive = (n) => Number.isSafeInteger(n) && n > 0

function routes(config) {
  const { stream, legacy = [], managed = [], evidence = false } = config
  check(
    label(stream) &&
      Array.isArray(legacy) &&
      Array.isArray(managed) &&
      typeof evidence === 'boolean' &&
      legacy.length + managed.length <= 256 &&
      (legacy.length || managed.length || evidence),
    'INVALID_MANIFEST'
  )
  const keys = new Set()
  for (const r of [...legacy, ...managed]) {
    const controlled = managed.includes(r)
    const key = JSON.stringify(
      controlled ? [r.group1, r.definition, r.revision] : [r.group1, r.position]
    )
    check(
      label(r.group1) &&
        label(r.position) &&
        !keys.has(key) &&
        (!controlled ||
          (label(r.definition) &&
            positive(r.point) &&
            positive(r.revision) &&
            positive(r.generation))),
      'INVALID_ROUTE'
    )
    keys.add(key)
  }
  return { stream, legacy, managed, evidence }
}

function translate(change, config) {
  const { operationType: op, fullDocument: row, wallTime } = change
  const name = change.ns?.coll
  if (name === 'alarmsData' && op === 'delete') return [] // retention
  check((op === 'insert' || op === 'update') && row, 'SOURCE_GAP')
  if (name === 'alarmReportEvidence') {
    check(op === 'insert' && ['gap', 'coverage', 'delivery'].includes(row.kind))
    return [normalize(row).fact] // strip producer metadata
  }
  const { group1 } = row
  if (name === 'managedAlarmActions') {
    check(op === 'insert')
    if (row.action !== 'control') return []
    const bindings = config.managed.filter(
      (r) => r.group1 === group1 && r.definition === row.definition
    )
    if (!bindings.length) return []
    const route = bindings.find((r) => r.revision === row.revision)
    check(route, 'ROUTE_CHANGED')
    // The occurrence insert owns the first presentation, including controls.
    const events = controlEvents(row, route).filter(
      (e) => e.kind !== 'presentation'
    )
    for (const item of row.events) {
      if (item.action !== 'cleared') continue
      check(
        item.sample.active === false &&
          item.raised.occurrence === item.occurrence &&
          item.raised.rule.id === route.definition &&
          item.raised.rule.revision === route.revision &&
          item.raised.point === route.point &&
          item.raised.generation === route.generation
      )
      events.push({
        kind: 'return',
        group1,
        occurrence: item.occurrence,
        at: item.sample.at,
      })
    }
    return events
  }

  const legacy = name === 'alarmsData'
  const delta = change.updateDescription
  if (op === 'update') {
    const fixed =
      legacy ?
        ['group1', 'pointKey', 'timeTag', 'alarmRange']
      : ['group1', 'position', 'raised', 'presentedAt']
    check(
      ![...Object.keys(delta.updatedFields), ...delta.removedFields].some((k) =>
        fixed.includes(k.split('.')[0])
      ),
      'ROUTE_CHANGED'
    )
  }
  let occurrence, definition, at, positions
  if (legacy) {
    positions = config.legacy.filter((r) => r.group1 === group1)
    if (!positions.length) return []
    check(row._id instanceof ObjectId && Number.isSafeInteger(row.pointKey))
    occurrence = 'legacy/' + row._id.toHexString()
    definition = 'legacy/' + row.pointKey + '/' + (row.alarmRange ?? 0)
    at = row.timeTag
  } else {
    check(name === 'managedAlarmOccurrences')
    const raised = row.raised
    definition = raised.rule.id
    const bindings = config.managed.filter(
      (r) => r.group1 === group1 && r.definition === definition
    )
    if (!bindings.length) return []
    positions = bindings.filter(
      (r) =>
        r.position === row.position &&
        r.revision === raised.rule.revision &&
        r.point === raised.point &&
        r.generation === raised.generation
    )
    check(
      positions.length === 1 && raised.occurrence === row._id,
      'ROUTE_CHANGED'
    )
    occurrence = row._id
    check(Number.isSafeInteger(raised.at))
    at = new Date(raised.at)
  }
  const id = { group1, occurrence }
  const events = []
  const fields = op === 'insert' ? row : delta.updatedFields
  const demands = (kind, time) => {
    for (const { position } of positions)
      events.push({ ...id, kind, position, generation: 1, at: time })
  }
  if (op === 'insert') {
    check(typeof row.active === 'boolean')
    const fact = { ...id, kind: 'occurrence', definition, at }
    if (legacy && !row.active) fact.momentary = true
    events.push(fact)
    demands('presentation', legacy ? wallTime : (row.presentedAt ?? wallTime))
  }
  if (fields.active === false && !(legacy && op === 'insert'))
    events.push({
      ...id,
      kind: 'return',
      at: legacy ? fields.timeTagNormal : fields.returnedAt,
    })
  if (legacy ? fields.ack === 1 : fields.acknowledged === true)
    demands('ack', legacy ? fields.timeTagAck : fields.ackAt)
  return events
}

// Shared mode reads the JSON-SCADA primary. Otherwise require the dedicated,
// non-voting, priority-zero secondary.
async function inspect(db, shared = false) {
  const admin = db.client.db('admin')
  const read = {
    readPreference: shared ? 'primary' : 'secondary',
    maxTimeMS: 5000,
  }
  const h = await admin.command({ hello: 1 }, read)
  const { config } = await admin.command({ replSetGetConfig: 1 }, read)
  const member = config.members.find((m) => m.host === h.me)
  check(
    (shared ?
      h.isWritablePrimary
    : h.secondary && member?.votes === 0 && member.priority === 0) &&
      h.lastWrite?.majorityOpTime?.ts &&
      config.settings?.replicaSetId,
    shared ? 'REPLICA_SET_REQUIRED' : 'DEDICATED_SECONDARY_REQUIRED'
  )
  return {
    id: config.settings.replicaSetId,
    set: h.setName,
    // startAtOperationTime is inclusive. Exclude the pre-enrollment boundary.
    start: new Timestamp(h.lastWrite.majorityOpTime.ts.add(1)),
  }
}

const tx = {
  readConcern: { level: 'snapshot' },
  writeConcern: { w: 'majority' },
  readPreference: 'primary',
  timeoutMS: 15000,
}

// Shared mode is chosen only when neither URI is set. Explicit URIs always
// require a dedicated source member and a separate reporting replica set.
async function capture(source, target, manifest, signal, shared = false) {
  const config = routes(manifest)
  const { stream } = config
  check(
    target.databaseName === 'alarm_reporting' &&
      (shared ?
        source.client === target.client
      : source.client.options.directConnection),
    'INVALID_CONNECTION'
  )
  const origin = await inspect(source, shared)
  const hello = await target.command({ hello: 1 })
  check(
    hello.isWritablePrimary &&
      hello.setName &&
      (shared ? hello.setName === origin.set : hello.setName !== origin.set),
    'SEPARATE_REPORT_REPLICA_REQUIRED'
  )
  const binding = createHash('sha256')
    .update(JSON.stringify([1, origin.id, source.databaseName, config]))
    .digest('hex')
  const heads = target.collection('reportSource')
  const journal = target.collection('reportEvents')
  const key = { _id: 'committed' }
  const latest = () =>
    journal.findOne(
      {},
      {
        sort: { _id: -1 },
        projection: { stream: 1 },
        readConcern: { level: 'majority' },
      }
    )
  let head = await heads.findOne(key, { readConcern: { level: 'majority' } })
  if (!head) {
    check(
      !(await latest()) &&
        !(await target.collection('reportCheckpoints').findOne({})),
      'MISSING_WATERMARK'
    )
    head = {
      ...key,
      stream,
      binding,
      through: 0,
      start: origin.start,
      fence: randomUUID(),
    }
    await heads.insertOne(head, { writeConcern: { w: 'majority' } })
  }
  check(
    head.stream === stream &&
      head.binding === binding &&
      label(head.fence) &&
      Number.isSafeInteger(head.through) &&
      head.through >= 0 &&
      (head.token || (head.through === 0 && head.start instanceof Timestamp)),
    'SOURCE_CHANGED'
  )
  const last = await latest()
  check(
    head.through ? last?._id === head.through && last.stream === stream : !last,
    'INCONSISTENT_JOURNAL'
  )
  const names = []
  if (config.legacy.length) names.push('alarmsData')
  if (config.managed.length)
    names.push('managedAlarmActions', 'managedAlarmOccurrences')
  if (config.evidence) names.push('alarmReportEvidence')
  const cursor = source.watch(
    [
      {
        $match: {
          $or: [
            { 'ns.coll': { $in: names } },
            { 'to.coll': { $in: names } },
            { operationType: { $in: ['invalidate', 'dropDatabase'] } },
          ],
        },
      },
    ],
    {
      ...(head.token ?
        { resumeAfter: head.token }
      : { startAtOperationTime: head.start }),
      readPreference: shared ? 'primary' : 'secondary',
      fullDocument: 'updateLookup',
      batchSize: 32,
      maxAwaitTimeMS: 500,
    }
  )
  console.log('Alarm exporter starting')
  let saved = Date.now(),
    inspected = saved
  try {
    while (!signal.aborted) {
      if (Date.now() - inspected >= 10000) {
        const current = await inspect(source, shared)
        check(
          current.id.equals(origin.id) && current.set === origin.set,
          'SOURCE_CHANGED'
        )
        inspected = Date.now()
      }
      const events = []
      let changed = false
      for (let i = 0; i < 32 && events.length < 256 && !signal.aborted; i++) {
        const change = await cursor.tryNext()
        if (!change) break
        changed = true
        for (const e of translate(change, config))
          events.push(normalize(e).fact)
      }
      check(!cursor.closed, 'SOURCE_GAP')
      if (!changed && Date.now() - saved < 10000) continue
      const token = cursor.resumeToken
      if (!changed && !token) continue
      check(
        token &&
          events.length <= 1024 &&
          Number.isSafeInteger(head.through + events.length)
      )
      const next = {
        ...head,
        token,
        through: head.through + events.length,
        fence: randomUUID(),
      }
      const rows = events.map((e, i) => ({
        ...e,
        stream,
        _id: head.through + i + 1,
      }))
      await target.client.withSession((session) =>
        session.withTransaction(async () => {
          const result = await heads.replaceOne(
            {
              ...key,
              stream,
              binding,
              through: head.through,
              fence: head.fence,
            },
            next,
            { session }
          )
          check(result.matchedCount === 1, 'STALE_EXPORTER')
          if (rows.length) await journal.insertMany(rows, { session })
        }, tx)
      )
      head = next
      saved = Date.now()
    }
  } finally {
    await cursor.close()
  }
}

async function main() {
  const { JS_ALARM_EXPORT_URI: input, JS_ALARM_REPORT_URI: output } =
    process.env
  // Set both URIs for the recommended separate reporting server, or neither
  // to use alarm_reporting on the JSON-SCADA server.
  check(!input === !output && process.argv.length === 3, 'USAGE')
  const manifest = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  const opts = { maxPoolSize: 2, serverSelectionTimeoutMS: 5000 }
  const stop = new AbortController()
  for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => stop.abort())
  if (!input) {
    const { reportingStore } = require('./app/services/alarm-reporting-store')
    const store = reportingStore()
    const client = new MongoClient(store.uri, { ...store.options, ...opts })
    try {
      const target = client.db()
      const source = client.db(store.source)
      await capture(source, target, manifest, stop.signal, true)
    } finally {
      await client.close()
    }
    return
  }
  const source = new MongoClient(input, {
    ...opts,
    directConnection: true,
    readPreference: 'secondary',
  })
  const target = new MongoClient(output, { ...opts, readPreference: 'primary' })
  try {
    await capture(source.db(), target.db(), manifest, stop.signal)
  } finally {
    await Promise.all([source.close(), target.close()])
  }
}
if (require.main === module)
  main().catch((e) => {
    console.error(
      'Alarm export stopped',
      e.code === 286 ? 'HISTORY_LOST'
      : /^[A-Z_]+$/.test(e.message) ? e.message
      : 'STORE_ERROR'
    )
    process.exitCode = 1
  })
module.exports = { translate, routes }
