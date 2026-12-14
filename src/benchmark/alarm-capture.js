'use strict'

// Development experiment only. Never connect to a supplied MongoDB URI.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { MongoClient } = require('mongodb')

const root = path.join(__dirname, 'work')
fs.mkdirSync(root, { recursive: true })
const work = fs.mkdtempSync(path.join(root, 'capture-'))
const binary = path.join(work, 'processor')
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8' }).trim()

async function port() {
  const socket = net.createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const n = socket.address().port
  socket.close()
  return n
}

async function until(label, check) {
  for (let i = 0; i < 300; i++) {
    const result = await check()
    if (result) return result
    await sleep(100)
  }
  throw Error('Timeout waiting for ' + label)
}

const point = {
  _id: 1,
  tag: 'CONTACT',
  type: 'digital',
  group1: 'LAB',
  group2: 'Bay',
  description: 'Inverted contact',
  origin: 'supervised',
  kconv1: -1,
  kconv2: 0,
  stateTextTrue: 'ON',
  stateTextFalse: 'OFF',
  eventTextTrue: 'ON',
  eventTextFalse: 'OFF',
  alarmState: 1,
  isEvent: false,
  alarmDisabled: false,
  priority: 0,
  // An earlier outstanding alarm keeps the summary set through OFF transitions.
  alarmed: true,
  alarmRange: 0,
  value: 0,
  invalid: false,
  unit: '',
  updatesCnt: 0,
  historianPeriod: -1,
  invalidDetectTimeout: 0,
  frozenDetectTimeout: 0,
}
const origin = Date.UTC(2026, 0, 1)
function trace(count) {
  const timeTag = new Date()
  return Array.from({ length: count }, (_, i) => ({
    timeTag,
    valueAtSource: i % 2,
    timeTagAtSource: new Date(origin + i),
    timeTagAtSourceOk: true,
    invalidAtSource: i % 8 === 4,
  }))
}

async function feed(db, queue, samples) {
  if (queue)
    return db.collection('sourceDataQueue').insertMany(
      samples.map((sourceDataUpdate) => ({
        pointKey: 1,
        timeTag: sourceDataUpdate.timeTag,
        sourceDataUpdate,
      })),
    )
  return db.collection('realtimeData').bulkWrite(
    samples.map((sourceDataUpdate) => ({
      updateOne: {
        filter: { _id: 1 },
        update: { $set: { sourceDataUpdate } },
      },
    })),
  )
}

async function legacy(db, uri, lang, mode) {
  const queue = mode === 'queue'
  const dir = path.join(work, db.databaseName)
  const cwd = path.join(dir, 'run', 'node')
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(path.join(dir, 'sql'))
  const cfg = path.join(dir, 'json-scada.json')
  fs.writeFileSync(
    cfg,
    JSON.stringify({
      nodeName: 'lab',
      mongoConnectionString: uri,
      mongoDatabaseName: db.databaseName,
    }),
  )
  const rt = db.collection('realtimeData')
  await rt.insertOne({ ...point })
  if (queue)
    await db
      .collection('sourceDataQueue')
      .createIndex({ timeTag: 1 }, { expireAfterSeconds: 600 })
  const metrics = await port()
  const log = path.join(dir, 'processor.log')
  const fd = fs.openSync(log, 'w')
  const args = ['1', '2', cfg]
  if (lang === 'node')
    args.unshift(
      path.resolve(__dirname, '../cs_data_processor/cs_data_processor.js'),
    )
  const child = spawn(lang === 'go' ? binary : process.execPath, args, {
    cwd,
    stdio: ['ignore', fd, fd],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      JS_CSDATAPROC_SOURCE_QUEUE: String(queue),
      JS_CSDATAPROC_CS_BATCH_LOOKUP: String(mode === 'batch'),
      JS_CSDATAPROC_METRICS_PORT: String(metrics),
      JS_CSDATAPROC_SQL_FILES_PATH: path.join(dir, 'sql') + path.sep,
    },
  })
  fs.closeSync(fd)
  const exited = once(child, 'exit')
  const stats = async () => {
    assert.equal(child.exitCode, null, log)
    return fetch('http://127.0.0.1:' + metrics + '/metrics', {
      signal: AbortSignal.timeout(1000),
    })
      .then((r) => r.json())
      .catch(() => null)
  }
  try {
    await until(log, async () => (await stats())?.processActive)
    await sleep(1000)
    const samples = trace(16)
    const start = await db.admin().command({ ping: 1 })
    await feed(db, queue, samples)
    await until(
      log,
      async () => (await stats())?.counters.changesProcessed >= samples.length,
    )
    await until(
      'occurrence flush',
      async () =>
        (await db.collection('alarmsData').countDocuments()) === samples.length,
    )
    await until(
      'SOE flush',
      async () =>
        (await db.collection('soeData').countDocuments()) === samples.length,
    )
    await until(
      'point flush',
      async () =>
        await rt.findOne({
          _id: 1,
          timeTagAtSource: samples.at(-1).timeTagAtSource,
        }),
    )
    const values = samples.map((s) => 1 - s.valueAtSource)
    const text = fs.readFileSync(log, 'utf8')
    assert.equal(
      text.includes('Change stream batch lookup: ENABLED'),
      mode === 'batch',
    )
    assert.equal(text.includes('Polling sourceDataQueue'), queue)
    const converted = [...text.matchAll(/UPD 1 CONTACT (\d) DELAY/g)].map((m) =>
      Number(m[1]),
    )
    assert.deepEqual(converted, values, log)
    const events = async (name) =>
      db
        .collection(name)
        .find({ pointKey: 1 })
        .sort({ timeTagAtSource: 1 })
        .toArray()
    const soe = await events('soeData')
    const alarms = await events('alarmsData')
    assert.deepEqual(
      soe.map((e) => [e.timeTagAtSource, e.eventText, e.invalid]),
      samples.map((s, i) => [
        s.timeTagAtSource,
        values[i] ? 'ON' : 'OFF',
        s.invalidAtSource,
      ]),
    )
    assert.deepEqual(
      alarms.map((e) => [e.timeTagAtSource, e.value, e.ack, e.active]),
      samples.map((s, i) => [s.timeTagAtSource, values[i], 0, false]),
    )
    const final = await rt.findOne({ _id: 1 })
    const audio = await until(
      'beep flush',
      async () => await rt.findOne({ _id: -1, value: 1 }),
    )
    assert.deepEqual(
      [final.value, final.timeTagAtSource, final.alarmed],
      [values.at(-1), samples.at(-1).timeTagAtSource, true],
    )
    assert.deepEqual(
      [audio.value, audio.beepType, audio.beepGroup1List],
      [1, 2, ['LAB']],
    )
    assert.equal(
      (text.match(/NEW BEEP, tag: CONTACT/g) || []).length,
      samples.length,
    )
    const { rtCoalesced } = (await stats()).counters
    assert.ok(rtCoalesced > 0)
    return {
      mode,
      lang,
      converted,
      soe: soe.length,
      alarms: alarms.length,
      final: final.value,
      beepType: audio.beepType,
      rtCoalesced,
      start: start.operationTime,
      samples,
    }
  } finally {
    child.kill('SIGKILL')
    await exited
  }
}

async function main() {
  console.error(work)
  execFileSync('go', ['build', '-o', binary, '.'], {
    cwd: path.resolve(__dirname, '../cs_data_processor-go'),
  })
  const id = docker(
    'run',
    '--rm',
    '-d',
    '-p',
    '127.0.0.1::27017',
    'mongo:8.0',
    'mongod',
    '--bind_ip_all',
    '--syncdelay',
    '2',
    '--replSet',
    'rs1',
    '--oplogSize',
    '16',
    '--wiredTigerCacheSizeGB',
    '0.5',
    '--setParameter',
    'journalCommitInterval=10',
    '--setParameter',
    'minSnapshotHistoryWindowInSeconds=10',
    '--setParameter',
    'storageEngineConcurrencyAdjustmentAlgorithm=fixedConcurrentTransactions',
  )
  let client
  try {
    const uri =
      'mongodb://' + docker('port', id, '27017/tcp') + '/?directConnection=true'
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 })
    await client.connect()
    const admin = client.db('admin')
    await admin.command({
      replSetInitiate: {
        _id: 'rs1',
        members: [{ _id: 0, host: '127.0.0.1:27017' }],
      },
    })
    await until(
      'primary',
      async () => (await admin.command({ hello: 1 })).isWritablePrimary,
    )
    const runs = []
    for (const lang of ['go', 'node']) {
      const group = await Promise.allSettled(
        ['stream', 'batch', 'queue'].map(async (mode) => {
          const db = client.db(lang + '_' + mode)
          const row = await legacy(db, uri, lang, mode)
          console.error(lang, mode, row.rtCoalesced)
          return row
        }),
      )
      for (const r of group) {
        if (r.status === 'rejected') throw r.reason
        runs.push(r.value)
      }
    }
    await study(client, runs)
  } finally {
    await client?.close()
    docker('rm', '-f', id)
  }
}

// Watch the original operation. An updateLookup may already show the last
// sample of a burst. Queue inserts carry their own immutable post-image.
function open(db, mode, checkpoint) {
  const queue = mode === 'queue'
  const source = db.collection(queue ? 'sourceDataQueue' : 'realtimeData')
  const match = queue
    ? { operationType: 'insert' }
    : {
        operationType: 'update',
        'updateDescription.updatedFields.sourceDataUpdate': { $exists: true },
      }
  return source.watch([{ $match: match }], {
    ...(checkpoint.token
      ? { resumeAfter: checkpoint.token }
      : { startAtOperationTime: checkpoint.start }),
    maxAwaitTimeMS: 200,
    batchSize: 128,
  })
}

async function read(stream, offset, size) {
  const rows = []
  const deadline = performance.now() + 10000
  while (rows.length < size) {
    assert.ok(performance.now() < deadline, 'incomplete input batch')
    const e = await stream.tryNext()
    if (!e) continue
    const input =
      e.operationType === 'insert'
        ? e.fullDocument
        : e.updateDescription.updatedFields
    const key =
      e.operationType === 'insert' ? input.pointKey : e.documentKey._id
    assert.equal(key, point._id)
    const raw = input.sourceDataUpdate
    assert.ok([0, 1].includes(raw.valueAtSource))
    rows.push({
      _id: { generation: 1, token: e._id },
      sequence: offset + rows.length + 1,
      pointKey: key,
      revision: 1,
      raw,
      value: 1 - raw.valueAtSource,
      queueId: e.operationType === 'insert' ? e.documentKey._id : null,
    })
  }
  return rows
}

const cursor = (db) => db.collection('checkpoint').findOne({ _id: 'contact' })
async function prepare(db, start) {
  await db.collection('captured').createIndex({ sequence: 1 }, { unique: true })
  await db
    .collection('checkpoint')
    .insertOne({ _id: 'contact', sequence: 0, epoch: 1, start })
}

async function commit(db, prior, rows, interrupt = false) {
  await db.client.withSession((session) =>
    session.withTransaction(
      async () => {
        await db.collection('captured').insertMany(rows, { session })
        const last = rows.at(-1)
        const result = await db
          .collection('checkpoint')
          .updateOne(
            { _id: prior._id, epoch: prior.epoch, sequence: prior.sequence },
            { $set: { sequence: last.sequence, token: last._id.token } },
            { session },
          )
        if (!result.matchedCount) throw Error('stale leader or cursor')
        if (interrupt) throw Error('before commit')
      },
      { writeConcern: { w: 'majority', j: true } },
    ),
  )
}

async function verify(db, samples) {
  const rows = await db
    .collection('captured')
    .find()
    .sort({ sequence: 1 })
    .toArray()
  assert.deepEqual(
    rows.map((r) => [r.sequence, r.raw, r.value]),
    samples.map((s, i) => [i + 1, s, 1 - s.valueAtSource]),
  )
  assert.equal((await cursor(db)).sequence, samples.length)
  assert.deepEqual((await cursor(db)).token, rows.at(-1)._id.token)
}

async function snapshot(db) {
  return Promise.all(
    ['realtimeData', 'soeData', 'alarmsData'].map((name) =>
      db.collection(name).find().sort({ _id: 1 }).toArray(),
    ),
  )
}

async function recover(db, run) {
  const { mode, start, samples } = run
  const before = await snapshot(db)
  await prepare(db, start)
  const initial = await cursor(db)
  async function restart(prior, n) {
    const stream = open(db, mode, prior)
    try {
      return await read(stream, prior.sequence, n)
    } finally {
      await stream.close()
    }
  }
  const first = await restart(initial, 4)
  await assert.rejects(commit(db, initial, first, true), /before commit/)
  assert.equal(await db.collection('captured').countDocuments(), 0)
  assert.deepEqual(await cursor(db), initial)
  const retry = await restart(await cursor(db), 4)
  assert.deepEqual(retry, first)
  await commit(db, initial, retry)
  // Discard all reader state after the successful transaction. A contender
  // takes over while the old owner still has a batch in memory.
  if (mode === 'stream' && run.lang === 'go') {
    const admin = db.admin()
    const term = (await admin.command({ replSetGetStatus: 1 })).term
    await admin.command({ replSetStepDown: 2, force: true })
    await until('new primary term', async () => {
      const status = await admin.command({ replSetGetStatus: 1 })
      return status.myState === 1 && Number(status.term) > Number(term)
    })
  }
  const old = await cursor(db)
  const stale = await restart(old, 4)
  await db
    .collection('checkpoint')
    .updateOne({ _id: old._id }, { $inc: { epoch: 1 } })
  await assert.rejects(commit(db, old, stale), /stale leader/)
  assert.equal(await db.collection('captured').countDocuments(), 4)
  const leader = await cursor(db)
  const remaining = await restart(leader, samples.length - leader.sequence)
  assert.deepEqual(remaining.slice(0, 4), stale)
  await commit(db, leader, remaining)
  await verify(db, samples)
  assert.deepEqual(await snapshot(db), before)
}

// Measure only the incremental durable capture path with a known backlog.
// The source has already committed before the reader starts.
async function measure(db, mode) {
  const size = 128
  const samples = trace(2048)
  const queue = mode === 'queue'
  await db.collection('realtimeData').insertOne({ ...point })
  if (queue) await db.createCollection('sourceDataQueue')
  const { operationTime } = await db.admin().command({ ping: 1 })
  await prepare(db, operationTime)
  await feed(db, queue, samples)
  let prior = await cursor(db)
  const stream = open(db, mode, prior)
  const times = []
  const start = performance.now()
  try {
    while (prior.sequence < samples.length) {
      const rows = await read(stream, prior.sequence, size)
      const t = performance.now()
      await commit(db, prior, rows)
      times.push(performance.now() - t)
      prior = await cursor(db)
    }
  } finally {
    await stream.close()
  }
  const elapsed = performance.now() - start
  await verify(db, samples)
  const stats = await db.command({ collStats: 'captured' })
  const bytes = stats.size / stats.count
  const batches = times.length
  times.sort((a, b) => a - b)
  // Warm cursor, one new source write at a time. Include read and durable
  // commit, exclude the driver's own acknowledged write time.
  const live = open(db, mode, prior)
  const latency = []
  const extra = trace(32)
  try {
    assert.equal(await live.tryNext(), null)
    for (const sample of extra) {
      await feed(db, queue, [sample])
      const t = performance.now()
      const rows = await read(live, prior.sequence, 1)
      await commit(db, prior, rows)
      latency.push(performance.now() - t)
      prior = await cursor(db)
    }
  } finally {
    await live.close()
  }
  await verify(db, samples.concat(extra))
  latency.sort((a, b) => a - b)
  return {
    mode,
    liveSamples: latency.length,
    liveCaptureP95ms: +latency[Math.ceil(latency.length * 0.95) - 1].toFixed(2),
    peakBacklog: samples.length,
    batches,
    extraDocumentWritesPerSample: 1 + batches / samples.length,
    bytesPerSample: bytes,
    logicalMiBPerHourAt1000PerSecond: Math.round((bytes * 3600000) / 2 ** 20),
    recoveredPerSecond: Math.round((samples.length * 1000) / elapsed),
    commitP50ms: +times[Math.ceil(batches * 0.5) - 1].toFixed(2),
    commitP95ms: +times[Math.ceil(batches * 0.95) - 1].toFixed(2),
  }
}

// Force genuine history loss on the disposable server only. A fresh cursor
// from "now" would silently omit input, so code 286 must stop recovery.
async function exhaust(client, runs) {
  const fill = client.db('pressure').collection('pad')
  const log = client.db('local').collection('oplog.rs')
  // Lose two known transitions per source, ending at the original value.
  for (const { lang, mode } of runs) {
    const db = client.db(lang + '_' + mode)
    const missed = trace(18).slice(16)
    const observer = open(db, mode, await cursor(db))
    await feed(db, mode === 'queue', missed)
    try {
      const expected = await read(observer, 16, 2)
      assert.deepEqual(
        expected.map((r) => r.raw),
        missed,
      )
    } finally {
      await observer.close()
    }
    if (mode === 'queue') await db.collection('sourceDataQueue').deleteMany({})
  }
  const { operationTime: last } = await client.db('admin').command({ ping: 1 })
  for (let i = 0; i < 12; i++) {
    await fill.insertOne({ pad: Buffer.alloc(4 * 1024 * 1024) })
    await sleep(100)
  }
  let polls = 0
  await until('oplog rollover', async () => {
    // Advance the stable timestamp even on an otherwise idle server.
    if (++polls % 10 === 0)
      await fill.insertOne({ pad: Buffer.alloc(1024 * 1024) })
    const first = await log.findOne({}, { sort: { $natural: 1 } })
    return first.ts.greaterThan(last)
  })
  for (const { lang, mode } of runs) {
    const db = client.db(lang + '_' + mode)
    const prior = await cursor(db)
    const stream = open(db, mode, prior)
    try {
      await assert.rejects(stream.tryNext(), (e) => e.code === 286)
    } finally {
      await stream.close()
    }
    assert.deepEqual(await cursor(db), prior)
  }
}

async function study(client, runs) {
  for (const run of runs)
    await recover(client.db(run.lang + '_' + run.mode), run)
  const measurements = []
  for (const mode of ['stream', 'batch', 'queue']) {
    measurements.push(await measure(client.db('perf_' + mode), mode))
    console.error(measurements.at(-1))
  }
  await lateQueue(client.db('late'))
  await exhaust(client, runs)
  const results = {
    date: new Date(),
    mongo: (await client.db('admin').command({ buildInfo: 1 })).version,
    node: process.version,
    go: execFileSync('go', ['version'], { encoding: 'utf8' }).trim(),
    latePollMissed: 1,
    lateInsertCaptured: 1,
    primaryTermChanged: true,
    runs: runs.map(({ samples, start, ...r }) => ({
      ...r,
      abortedAndRetried: true,
      staleLeaderRejected: true,
      replayed: samples.length,
      legacyUnchanged: true,
      historyLossCode: 286,
      unrecoverableSequences: [17, 18],
    })),
    measurements,
  }
  fs.writeFileSync(
    path.join(work, 'results.json'),
    JSON.stringify(results, null, 2) + '\n',
  )
  console.log('Passed:', work)
}

// A delayed insert is outside the default one-second polling overlap.
// The insertion stream is complete but orders it after newer telemetry.
async function lateQueue(db) {
  await db.createCollection('sourceDataQueue')
  const { operationTime: start } = await db.admin().command({ ping: 1 })
  const samples = trace(2)
  samples[1].timeTag = new Date(+samples[0].timeTag - 2000)
  await feed(db, true, samples)
  const from = new Date(+samples[0].timeTag - 1000)
  assert.equal(
    await db
      .collection('sourceDataQueue')
      .countDocuments({ timeTag: { $gt: from } }),
    1,
  )
  const stream = open(db, 'queue', { start })
  try {
    const rows = await read(stream, 0, 2)
    assert.deepEqual(
      rows.map((r) => r.raw),
      samples,
    )
    assert.notDeepEqual(rows[0].queueId, rows[1].queueId)
  } finally {
    await stream.close()
  }
}

if (require.main === module)
  main().catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
module.exports = { work, binary, docker, port, until, point, trace, feed }
