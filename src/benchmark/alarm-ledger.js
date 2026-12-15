'use strict'

// K2. Use the original operations, never updateLookup or a final-value sort.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { setTimeout: sleep } = require('node:timers/promises')
const { isDeepStrictEqual } = require('node:util')

const bursts = 16
const width = 64
const interval = 50
const size = bursts * width
const save = (file, value) =>
  fs.writeFileSync(file, JSON.stringify(value) + '\n')
const source = (s, key) => [
  key,
  +s.timeTagAtSource,
  s.valueAtSource,
  s.invalidAtSource,
  s.timeTagAtSourceOk,
]

// Oracle for the approved inverted digital contact. Legacy records both
// edges even during bad quality. Shadow retains its demand through bad quality.
function expected(samples, rule) {
  const input = samples.map((s) => source(s, 1))
  const alarms = [],
    soe = [],
    decisions = [],
    captured = [],
    occurrences = []
  let active = '',
    invalid = false,
    previous
  for (const [i, raw] of samples.entries()) {
    const sequence = i + 1
    const at = +raw.timeTagAtSource
    const value = 1 - raw.valueAtSource
    const text = value ? 'ON' : 'OFF'
    if (previous != null) alarms.push(['clear', previous, false])
    alarms.push(['insert', at, value, text, Boolean(value), 0, 1])
    previous = value ? at : null
    soe.push([at, text, raw.invalidAtSource, 1])
    if (!rule) continue
    captured.push([sequence, ...input[i], value, raw.invalidAtSource])
    const emit = (kind, id, revision) =>
      decisions.push([
        decisions.length + 1,
        sequence,
        kind,
        id,
        value,
        revision,
        1, // point
        1, // generation
        sequence, // zero-delay qualification
        revision ? rule : '',
        revision ? 2 : 0, // policy
      ])
    if (invalid !== raw.invalidAtSource) {
      invalid = raw.invalidAtSource
      emit(invalid ? 'invalid' : 'valid', active, active ? 3 : 0)
    }
    if (invalid) continue
    if (value && !active) {
      active = rule + '/1/' + sequence
      emit('raise', active, 3)
      occurrences.push([active, sequence, null, true, false])
    } else if (!value && active) {
      emit('return', active, 3)
      occurrences.at(-1)[2] = sequence
      occurrences.at(-1)[3] = false
      active = ''
    }
  }
  return {
    input,
    soe,
    alarms,
    ...(rule && { captured, decisions, occurrences }),
  }
}

function compare(want, got) {
  const mismatches = {}
  for (const key of new Set([...Object.keys(want), ...Object.keys(got)])) {
    const a = want[key] || [],
      b = got[key] || []
    let count = 0,
      first
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (!isDeepStrictEqual(a[i], b[i])) {
        if (count === 0)
          first = {
            ordinal: i + 1,
            expected: a[i] ?? null,
            actual: b[i] ?? null,
          }
        count++
      }
    }
    if (count)
      mismatches[key] = {
        count,
        first,
        expectedLength: a.length,
        actualLength: b.length,
      }
  }
  return mismatches
}

// Read to a durable end marker after drain. A count-limited read would hide
// extra transitions. Preserve commit order within each independent writer.
async function observed(db, start, queue, store, samples, run) {
  const result = { input: [], soe: [], alarms: [] }
  const ids = new Map()
  const sent = new Map(samples.map((s) => [+s.timeTagAtSource, +s.timeTag]))
  const persistence = { soe: [], alarms: [] }
  function latency(channel, event, row) {
    const begin = sent.get(+row.timeTagAtSource)
    if (begin != null && event.wallTime)
      persistence[channel].push(+event.wallTime - begin)
  }
  const stream = db.watch([], {
    startAtOperationTime: start,
    maxAwaitTimeMS: 200,
  })
  try {
    await db.collection('ledgerEnd').insertOne({ _id: 1 })
    const deadline = performance.now() + 30000
    for (;;) {
      if (performance.now() > deadline) throw Error('ledger end marker missing')
      const event = await stream.tryNext()
      if (!event) continue
      const name = event.ns.coll,
        row = event.fullDocument
      const change = event.updateDescription?.updatedFields
      if (name === 'ledgerEnd' && event.operationType === 'insert') break
      if (name === 'realtimeData' && change?.sourceDataUpdate && !queue)
        result.input.push(
          source(change.sourceDataUpdate, event.documentKey._id),
        )
      if (name === 'sourceDataQueue' && row && queue)
        result.input.push(source(row.sourceDataUpdate, row.pointKey))
      if (name === 'soeData' && event.operationType !== 'insert') {
        result.soe.push([event.operationType])
      } else if (name === 'soeData' && row) {
        latency('soe', event, row)
        result.soe.push([
          +row.timeTagAtSource,
          row.eventText,
          row.invalid,
          row.pointKey,
        ])
      }
      if (name === 'alarmsData') {
        const id = String(event.documentKey._id)
        if (event.operationType === 'insert') {
          latency('alarms', event, row)
          ids.set(id, +row.timeTagAtSource)
          result.alarms.push([
            'insert',
            +row.timeTagAtSource,
            row.value,
            row.alarmText,
            row.active,
            row.ack,
            row.pointKey,
          ])
        } else result.alarms.push(['clear', ids.get(id), change?.active])
      }
    }
  } finally {
    await stream.close()
  }
  run.persistenceMs = Object.fromEntries(
    Object.entries(persistence).map(([key, times]) => {
      times.sort((a, b) => a - b)
      const percentile = (p) => times[Math.ceil(p * times.length) - 1]
      return [
        key,
        {
          count: times.length,
          p50: percentile(0.5),
          p95: percentile(0.95),
          p99: percentile(0.99),
          max: times.at(-1),
        },
      ]
    }),
  )
  if (store) {
    const rows = (name, field) =>
      store
        .collection(name)
        .find()
        .sort({ [field]: 1 })
        .toArray()
    result.captured = (await rows('inputs', 'sequence')).map((r) => [
      r.sequence,
      ...source(r.raw, r.point),
      r.sample.value,
      r.sample.invalid,
    ])
    result.decisions = (await rows('decisions', '_id')).map((r) => [
      r._id,
      r.sequence,
      r.kind,
      r.occurrence,
      r.value,
      r.rule.revision,
      r.point,
      r.generation,
      r.qualifier,
      r.rule.id,
      r.rule.policy,
    ])
    result.occurrences = (await rows('occurrences', 'raised.sequence')).map(
      (r) => [
        r._id,
        r.raised.sequence,
        r.returned?.sequence ?? null,
        r.active,
        r.acknowledged,
      ],
    )
  }
  return result
}

function rss(pid) {
  const status = fs.readFileSync('/proc/' + pid + '/status', 'utf8')
  return Number(status.match(/^VmRSS:\s+(\d+)/m)[1]) * 1024
}
async function storage(db) {
  const { dataSize, storageSize, indexSize } = await db.command({ dbStats: 1 })
  return { dataSize, storageSize, indexSize }
}
async function exercise(lab, lang, mode, run) {
  const {
    work,
    primary,
    replica,
    sink,
    seed,
    processor,
    launch,
    shadowBin,
    uri,
    trace,
    feed,
    until,
  } = lab
  const label = lang + '_' + mode
  const db = primary.client.db(label)
  const queue = mode === 'queue'
  const store = queue
    ? null
    : sink.client.db('alarmShadow', { writeConcern: { w: 'majority' } })
  const dir = path.join(work, label)
  lab.install(label)
  await seed(db)
  if (queue)
    await db
      .collection('sourceDataQueue')
      .createIndex({ timeTag: 1 }, { expireAfterSeconds: 600 })
  if (store) await store.dropDatabase()
  const { cwd, manifest, proc, stats } = await processor(
    primary,
    db,
    lang,
    label,
    mode,
  )
  let shadow
  try {
    if (store) {
      shadow = launch('shadow-' + label, shadowBin, [manifest], cwd, {
        SHADOW_SOURCE_URI: uri(replica.p),
        SHADOW_STORE_URI: uri(sink.p),
      })
      await until('shadow startup', async () => {
        shadow.check()
        return shadow.read().includes('shadow ready')
      })
    }
    await sleep(1000)
    const log = proc.read()
    if (
      log.includes('Polling sourceDataQueue') !== queue ||
      log.includes('Change stream batch lookup: ENABLED') !== (mode === 'batch')
    )
      throw Error('capture path mismatch')
    const samples = trace(size)
    const want = expected(samples, store && lab.definitionId)
    save(path.join(dir, 'expected.json'), want)
    const disk = async () => ({
      processor: await storage(db),
      shadow: store ? await storage(store) : null,
    })
    run.beforeBytes = await disk()
    if (!(await stats('/reset'))) throw Error('metrics reset failed')
    const { operationTime: start } = await db.admin().command({ ping: 1 })
    const begin = performance.now()
    const history = (run.history = [])
    let sent = 0
    async function measure() {
      const m = await stats()
      if (!m) throw Error('metrics unavailable')
      shadow?.check()
      const cp =
        store &&
        (await store
          .collection('checkpoint')
          .findOne(
            { _id: 'shadow' },
            { projection: { inputs: 1, delivered: 1, 'engine.serial': 1 } },
          ))
      const processed = m.counters.changesProcessed
      history.push({
        ms: Math.round(performance.now() - begin),
        sent,
        processed,
        backlog: Math.max(0, sent - processed),
        rssBytes: rss(proc.pid),
        queues: m.gauges,
        ...(store && {
          shadowRssBytes: rss(shadow.pid),
          captureBacklog: sent - (cp?.inputs || 0),
          projectionBacklog: (cp?.engine?.serial || 0) - (cp?.delivered || 0),
        }),
      })
      return m
    }
    await measure()
    for (let i = 0; i < bursts; i++) {
      const batch = samples.slice(sent, sent + width)
      const timeTag = new Date()
      for (const sample of batch) sample.timeTag = timeTag
      await feed(db, queue, batch)
      sent += batch.length
      await measure()
      await sleep(Math.max(0, begin + (i + 1) * interval - performance.now()))
    }
    run.offerMs = performance.now() - begin
    run.offeredPerSecond = Math.round((size * 1000) / run.offerMs)
    save(path.join(dir, 'samples.json'), samples)
    let idleSince, progress, m
    do {
      await sleep(100)
      m = await measure()
      const last = history.at(-1)
      const drained =
        last.processed >= size &&
        !last.captureBacklog &&
        !last.projectionBacklog &&
        !last.queues.queue_alarms &&
        !last.queues.queue_soe &&
        !last.queues.queue_rtdata &&
        (await db.collection('alarmsData').countDocuments()) >= size &&
        (await db.collection('soeData').countDocuments()) >= size
      const c = m.counters
      const current =
        c.changesReceived +
        c.changesProcessed +
        c.notChanged +
        c.mongoDocsWritten
      if (!drained) idleSince = undefined
      else if (idleSince == null || current !== progress) idleSince = last.ms
      progress = current
      run.drained = idleSince != null && last.ms - idleSince >= 3000
    } while (!run.drained && performance.now() - begin < 60000)
    const peak = (key) => Math.max(...history.map((r) => r[key]))
    run.elapsedMs = history.at(-1).ms
    run.drainMs = run.drained
      ? Math.max(0, Math.round(idleSince - run.offerMs))
      : null
    run.handledPerSecond = run.drained
      ? Math.round((1000 * size) / idleSince)
      : null
    run.maxBacklog = peak('backlog')
    run.maxRssBytes = peak('rssBytes')
    run.maxQueues = Object.fromEntries(
      Object.keys(m.gauges).map((key) => [
        key,
        Math.max(...history.map((r) => r.queues[key])),
      ]),
    )
    if (store) {
      run.maxCaptureBacklog = peak('captureBacklog')
      run.maxProjectionBacklog = peak('projectionBacklog')
      run.maxShadowRssBytes = peak('shadowRssBytes')
    }
    run.latencyMs = m.latencyMs
    run.counters = m.counters
    run.afterBytes = await disk()
    const actual = await observed(db, start, queue, store, samples, run)
    save(path.join(dir, 'actual.json'), actual)
    run.rows = Object.fromEntries(
      Object.keys(want).map((k) => [
        k,
        { expected: want[k].length, actual: actual[k].length },
      ]),
    )
    run.mismatches = compare(want, actual)
    const rt = db.collection('realtimeData')
    const final = await rt.findOne({ _id: 1 })
    const beep = await rt.findOne({ _id: -1 })
    run.finalOk =
      final.value === 0 &&
      final.invalid === false &&
      +final.timeTagAtSource === +samples.at(-1).timeTagAtSource &&
      final.alarmed === true &&
      beep.value === 1 &&
      beep.beepType === 2 &&
      isDeepStrictEqual(beep.beepGroup1List, ['LAB'])
    run.passed =
      run.finalOk &&
      run.drained &&
      !Object.keys(run.mismatches).length &&
      m.counters.changesProcessed === size &&
      m.counters.changesReceived === size &&
      m.counters.errors === 0 &&
      m.counters.droppedOnBackpressure === 0 &&
      m.latencyMs.endToEnd.count > 0 &&
      run.persistenceMs.alarms.count === size &&
      run.persistenceMs.soe.count === size
  } finally {
    if (shadow) await shadow.stop()
    await proc.stop()
  }
}
async function run(lab) {
  const report = {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: __dirname,
      encoding: 'utf8',
    }).trim(),
    dirty: Boolean(
      execFileSync('git', ['status', '--porcelain'], {
        cwd: __dirname,
        encoding: 'utf8',
      }).trim(),
    ),
    date: new Date(),
    fixture: 'inverted digital contact, generation 1, 1 invalid sample every 8',
    schema: 'mongo_seed/b_create-db.js',
    node: process.version,
    go: execFileSync('go', ['version'], { encoding: 'utf8' }).trim(),
    mongo: (await lab.primary.admin.command({ buildInfo: 1 })).version,
    definitionId: lab.definitionId,
    bursts,
    width,
    interval,
    runs: [],
  }
  for (const lang of ['go', 'node'])
    for (const mode of ['stream', 'batch', 'queue']) {
      const row = { lang, mode, passed: false }
      report.runs.push(row)
      try {
        await exercise(lab, lang, mode, row)
      } catch (err) {
        row.error = err.message
      }
      save(path.join(lab.work, 'ledger.json'), report)
      console.log(lang, mode, row.passed, row.error || row.mismatches)
      const summary = {
        ...report,
        runs: report.runs.map(({ history, counters, latencyMs, ...r }) => ({
          ...r,
          processed: counters?.changesProcessed,
          errors: counters?.errors,
          dropped: counters?.droppedOnBackpressure,
          realtimeMs: latencyMs?.endToEnd,
          receiveMs: latencyMs?.sourceToRecv,
        })),
      }
      fs.writeFileSync(
        path.join(lab.work, 'summary.json'),
        JSON.stringify(summary, null, 2) + '\n',
      )
    }
  if (!report.runs.every((r) => r.passed))
    throw Error('transition ledger check failed')
}
module.exports = { run, expected, compare }
