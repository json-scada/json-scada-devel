'use strict'

// Standalone projection over a dedicated reporting replica. No realtime
// connection, listener or dependency from the operator request path.
const { MongoClient } = require('mongodb')
const { isDeepStrictEqual } = require('node:util')

const projection = Object.fromEntries(
  [
    'stream',
    'kind',
    'group1',
    'occurrence',
    'at',
    'end',
    'position',
    'generation',
    'change',
    'reason',
    'definition',
    'session',
    'attempt',
    'success',
    'staffed',
    'momentary',
  ].map((key) => [key, 1])
)
const version = 'presentation-v1'
const width = 600000
const validDate = (v) => v instanceof Date && Number.isFinite(+v)
const number = (v) => Number.isSafeInteger(v) && v > 0
const label = (v) =>
  typeof v === 'string' && v.length <= 256 && v.trim() === v && v.length > 0
function check(ok, code = 'INVALID_EVENT') {
  if (!ok) throw new Error(code)
}

// Convert immutable H4 decisions only when the exporter can supply the
// historical route. Never infer delivery from a list read or acknowledgement.
function controlEvents(action, route) {
  check(
    action.action === 'control' &&
      label(action._id) &&
      action.group1 === route.group1 &&
      action.definition === route.definition &&
      action.revision === route.revision &&
      label(route.position) &&
      validDate(action.at)
  )
  const events = []
  for (const [index, item] of action.events.entries()) {
    const change = action._id + '/' + index
    if (
      [
        'shelve',
        'expired',
        'unshelve',
        'service',
        'overdue',
        'restore',
        'mode',
      ].includes(item.action)
    ) {
      events.push({
        kind: 'suppression',
        group1: action.group1,
        position: route.position,
        definition: action.definition,
        at: action.at,
        change,
        reason: item.action === 'mode' ? 'mode/' + item.mode : item.action,
      })
      continue
    }
    if (!['held', 'presented'].includes(item.action)) continue
    const { raised, occurrence } = item
    check(
      raised.occurrence === occurrence &&
        raised.rule.id === route.definition &&
        raised.rule.revision === route.revision &&
        raised.point === route.point &&
        raised.generation === route.generation &&
        Number.isSafeInteger(raised.at)
    )
    const identity = { group1: action.group1, occurrence }
    events.push({
      ...identity,
      kind: 'occurrence',
      definition: action.definition,
      at: new Date(raised.at),
    })
    const common = { ...identity, position: route.position, at: action.at }
    events.push(
      item.action === 'presented' ?
        { ...common, kind: 'presentation', generation: 1 }
      : {
          ...common,
          kind: 'suppression',
          change,
          definition: action.definition,
          reason: 'held',
        }
    )
  }
  return events
}

// The journal offset orders commits. Logical keys deliberately exclude
// browser identity for demands, but retain it for delivery attempts.
function normalize(e) {
  const { kind, group1, occurrence, position, generation, at } = e
  check(label(group1) && validDate(at))
  const fact = { kind, group1, at }
  if (kind === 'coverage' || kind === 'gap') {
    if (kind === 'coverage') {
      check(typeof e.staffed === 'boolean')
      fact.staffed = e.staffed
    }
    check(label(position) && validDate(e.end) && e.end > at)
    return {
      key: [kind, group1, position, +at, +e.end],
      fact: { ...fact, position, end: e.end },
    }
  }
  if (kind === 'suppression') {
    check(
      label(position) &&
        label(e.change) &&
        label(e.reason) &&
        label(e.definition)
    )
    if (occurrence !== undefined) {
      check(label(occurrence))
      fact.occurrence = occurrence
    }
    return {
      key: [kind, group1, position, e.change],
      fact: {
        ...fact,
        position,
        definition: e.definition,
        change: e.change,
        reason: e.reason,
      },
    }
  }
  check(label(occurrence))
  fact.occurrence = occurrence
  if (kind === 'return') return { key: [kind, occurrence], fact }
  if (kind === 'occurrence') {
    if (e.definition !== undefined) {
      check(label(e.definition))
      fact.definition = e.definition
    }
    if (e.momentary !== undefined) {
      check(typeof e.momentary === 'boolean')
      fact.momentary = e.momentary
    }
    return { key: [kind, occurrence], fact }
  }
  check(label(position))
  fact.position = position
  check(number(generation))
  fact.generation = generation
  const demand = [group1, position, occurrence, generation]
  if (kind === 'ack') return { key: [kind, ...demand, +at], fact }
  if (kind === 'presentation') return { key: [kind, ...demand], fact, demand }
  check(
    kind === 'delivery' &&
      label(e.session) &&
      label(e.attempt) &&
      typeof e.success === 'boolean'
  )
  return {
    key: [kind, ...demand, e.session, e.attempt],
    demand,
    fact: {
      ...fact,
      session: e.session,
      attempt: e.attempt,
      success: e.success,
    },
  }
}

async function aggregate(db, opts, event) {
  const { key, fact, demand } = normalize(event)
  const facts = db.collection('reportFacts')
  const id = (parts) => JSON.stringify([version, ...parts])
  const _id = id(key)
  const prior = await facts.findOne({ _id }, opts)
  if (prior) {
    check(isDeepStrictEqual(prior.fact, fact), 'CONFLICTING_EVENT')
    return
  }
  await facts.insertOne({ _id, version, offset: event._id, fact }, opts)
  // Gaps may span arbitrarily many intervals. Retain the range intact for
  // coverage queries instead of expanding it or producing zero-count rows.
  if (['gap', 'coverage', 'return', 'ack'].includes(fact.kind)) return
  async function count(source, fields) {
    const group1 = source.group1,
      position = source.position ?? null
    const begin = new Date(Math.floor(+source.at / width) * width)
    await db.collection('reportBuckets').updateOne(
      { _id: id([group1, position, +begin]) },
      {
        $setOnInsert: { version, group1, position, begin },
        $set: { offset: event._id },
        $inc: fields,
      },
      { ...opts, upsert: true }
    )
  }
  if (fact.kind === 'occurrence') return count(fact, { occurrences: 1 })
  if (fact.kind === 'suppression') return count(fact, { suppressionEvents: 1 })
  // Link the first successful delivery to the demand interval even when
  // the delivery was imported first or arrived in a later interval.
  const successId = id(['success', ...demand])
  if (fact.kind === 'presentation') {
    const delivered = await facts.findOne({ _id: successId }, opts)
    return count(fact, { demands: 1, deliveredDemands: delivered ? 1 : 0 })
  }
  await count(
    fact,
    fact.success ? { successfulAttempts: 1 } : { failedAttempts: 1 }
  )
  if (!fact.success) return
  const first = await facts.updateOne(
    { _id: successId },
    { $setOnInsert: { version, offset: event._id } },
    { ...opts, upsert: true }
  )
  if (first.upsertedCount) {
    const presented = await facts.findOne(
      { _id: id(['presentation', ...demand]) },
      opts
    )
    if (presented) await count(presented.fact, { deliveredDemands: 1 })
  }
}

// Process a fixed committed prefix per invocation. A bounded batch may be
// retried by MongoDB. Its counters, deduplication facts and cursor commit once.
async function drain(db, { batch = 32, maxBatches = 100 } = {}) {
  check(db.databaseName === 'alarm_reporting', 'WRONG_DATABASE')
  check(
    number(batch) && batch <= 100 && number(maxBatches) && maxBatches <= 1000,
    'INVALID_LIMIT'
  )
  const source = db.collection('reportSource')
  const checkpoints = db.collection('reportCheckpoints')
  const read = {
    readPreference: 'primary',
    readConcern: { level: 'majority' },
    maxTimeMS: 5000,
  }
  const head = await source.findOne({ _id: 'committed' }, read)
  check(
    head &&
      label(head.stream) &&
      Number.isSafeInteger(head.through) &&
      head.through >= 0,
    'INVALID_SOURCE'
  )
  const { stream, through } = head
  await checkpoints.updateOne(
    { _id: version },
    { $setOnInsert: { stream, offset: 0 } },
    { upsert: true, writeConcern: { w: 'majority' }, maxTimeMS: 5000 }
  )
  let offset
  for (let i = 0; i < maxBatches; i++) {
    offset = await db.client.withSession((session) =>
      session.withTransaction(
        async () => {
          const opts = { session, maxTimeMS: 5000 }
          const cp = await checkpoints.findOne({ _id: version, stream }, opts)
          check(
            cp && Number.isSafeInteger(cp.offset) && cp.offset >= 0,
            'STREAM_CHANGED'
          )
          const current = await source.findOne(
            { _id: 'committed', stream },
            opts
          )
          check(
            current &&
              Number.isSafeInteger(current.through) &&
              current.through >= Math.max(through, cp.offset),
            'SOURCE_REWOUND'
          )
          if (cp.offset >= through) return cp.offset
          const end = Math.min(through, cp.offset + batch)
          // This provisional advance locks the cursor before we read facts.
          // It rolls back with the batch on any gap, conflict or interruption.
          const claim = await checkpoints.updateOne(
            { _id: version, stream, offset: cp.offset },
            { $set: { offset: end } },
            opts
          )
          check(claim.matchedCount === 1, 'STALE_CHECKPOINT')
          const rows = await db
            .collection('reportEvents')
            .find(
              { _id: { $gt: cp.offset, $lte: end } },
              { ...opts, projection }
            )
            .sort({ _id: 1 })
            .limit(batch)
            .toArray()
          let cursor = cp.offset
          for (const e of rows) {
            check(e.stream === stream && e._id === cursor + 1, 'INPUT_GAP')
            await aggregate(db, opts, e)
            cursor++
          }
          check(cursor === end, 'INPUT_GAP')
          return end
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
          timeoutMS: 15000,
        }
      )
    )
    if (offset >= through) break
  }
  return {
    version,
    stream,
    offset,
    through,
    remaining: Math.max(0, through - offset),
  }
}

async function main() {
  // Without JS_ALARM_REPORT_URI, use alarm_reporting on the JSON-SCADA server.
  const { reportingStore } = require('./app/services/alarm-reporting-store')
  const store = reportingStore(process.env.JS_ALARM_REPORT_URI)
  const client = new MongoClient(store.uri, {
    ...store.options,
    maxPoolSize: 2,
    serverSelectionTimeoutMS: 5000,
  })
  try {
    await client.connect()
    const db = client.db()
    const hello = await db.command({ hello: 1 })
    check(hello.setName, 'REPLICA_SET_REQUIRED')
    if (process.argv[2] === '--calculate') {
      const { calculate } = require('./alarm-metrics')
      const request = JSON.parse(
        require('node:fs').readFileSync(process.argv[3], 'utf8')
      )
      const result = await calculate(db, request)
      console.log(
        JSON.stringify({
          id: result._id,
          watermark: result.watermark,
          version: result.version,
        })
      )
    } else {
      check(process.argv.length === 2, 'INVALID_ARGUMENT')
      console.log(JSON.stringify(await drain(db)))
    }
  } finally {
    await client.close()
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      'Alarm reporting stopped',
      /^[A-Z_]+$/.test(error.message) ? error.message : 'STORE_ERROR'
    )
    process.exitCode = 1
  })
module.exports = { drain, controlEvents, normalize }
