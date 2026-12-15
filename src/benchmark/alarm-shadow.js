'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawn, spawnSync, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { setTimeout: sleep } = require('node:timers/promises')
const { MongoClient, ObjectId } = require('mongodb')
const {
  work,
  binary,
  docker,
  port,
  until,
  point,
  trace,
  feed,
} = require('./alarm-capture')

const shadowBin = path.join(work, 'shadow')
const containers = [],
  clients = [],
  children = new Set()
const uri = (p) => 'mongodb://127.0.0.1:' + p + '/?directConnection=true'
const evidenceRoot = process.env.ALARM_SHADOW_EVIDENCE_DIR
const evidenceDirs = []
function evidenceVolume() {
  const dir = fs.mkdtempSync(path.join(evidenceRoot, 'json-scada-evidence-'))
  evidenceDirs.push(dir)
  // Run as this user so the harness can remove the files afterwards.
  return [
    '--user',
    process.getuid() + ':' + process.getgid(),
    '-v',
    dir + ':/data/db',
  ]
}
async function server(set) {
  const p = await port()
  const id = docker(
    'run',
    '-d',
    '--rm',
    '--network',
    'host',
    // Deployments keep evidence commits off the telemetry journal device.
    // ALARM_SHADOW_EVIDENCE_DIR places the evidence data files on another one.
    ...(set === 'evidence' && evidenceRoot ? evidenceVolume() : []),
    'mongo:8.0',
    'mongod',
    '--bind_ip',
    '127.0.0.1',
    '--port',
    String(p),
    '--replSet',
    set,
    '--wiredTigerCacheSizeGB',
    '0.5',
    '--setParameter',
    'journalCommitInterval=10',
    '--setParameter',
    'minSnapshotHistoryWindowInSeconds=10',
    '--setParameter',
    'storageEngineConcurrencyAdjustmentAlgorithm=fixedConcurrentTransactions',
  )
  containers.push(id)
  await until('private mongod', async () =>
    docker('logs', id).includes('Waiting for connections'),
  )
  const client = await MongoClient.connect(uri(p), {
    serverSelectionTimeoutMS: 5000,
  })
  clients.push(client)
  return { client, p, id, admin: client.db('admin'), host: '127.0.0.1:' + p }
}
async function init(s, set, other) {
  const members = [{ _id: 0, host: s.host }]
  if (other) members.push({ _id: 1, host: other.host, votes: 0, priority: 0 })
  await s.admin.command({ replSetInitiate: { _id: set, members } })
  await until(
    'primary',
    async () => (await s.admin.command({ hello: 1 })).isWritablePrimary,
  )
  if (other)
    await until(
      'secondary',
      async () => (await other.admin.command({ hello: 1 })).secondary,
    )
}
function launch(name, cmd, args, cwd, env) {
  const log = path.join(work, name + '.log')
  const fd = fs.openSync(log, 'w')
  const child = spawn(cmd, args, {
    cwd,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    stdio: ['ignore', fd, fd],
  })
  fs.closeSync(fd)
  children.add(child)
  child.done = once(child, 'exit').then(([code]) => {
    children.delete(child)
    return code
  })
  child.read = () => fs.readFileSync(log, 'utf8')
  child.check = () => {
    if (!children.has(child)) throw Error(child.read().slice(-1000))
  }
  child.stop = async () => {
    child.kill('SIGKILL')
    await child.done
  }
  return child
}

const count = 100
// CI runs the same correctness checks on fresh replicas. Only the standalone
// benchmark runs timed pairs and evaluates the performance thresholds.
const integrationOnly =
  require.main === module && process.argv[2] === '--integration-only'
// Fifteen pairs: with five, one host stall in either leg moves a median of
// per-window p99 by more than the 20% budget (A/A control, K5).
const pairs = integrationOnly ? 0 : Number(process.env.ALARM_SHADOW_PAIRS || 15)
// A/A control: the "on" leg runs without the shadow reader. Measures how
// much the shared host alone moves the paired comparison.
const placebo = process.env.ALARM_SHADOW_PLACEBO === '1'
// Cumulative CPU and stall counters, sampled around each timed window.
const readNumber = (file, pattern) => {
  try {
    const m = fs.readFileSync(file, 'utf8').match(pattern)
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}
const cpuMs = (pid) => {
  if (!pid) return 0
  try {
    const f = fs.readFileSync('/proc/' + pid + '/stat', 'utf8')
    const v = f.slice(f.lastIndexOf(')') + 2).split(' ')
    return ((Number(v[11]) + Number(v[12])) * 1000) / 100
  } catch {
    return null
  }
}
const containerMs = (id) => {
  const us = readNumber(
    '/sys/fs/cgroup/system.slice/docker-' + id + '.scope/cpu.stat',
    /usage_usec (\d+)/,
  )
  return us == null ? null : us / 1000
}
const stallMs = (kind) =>
  (readNumber('/proc/pressure/' + kind, /^some .*total=(\d+)/m) ?? 0) / 1000
const ledger = require.main === module && process.argv[2] === '--ledger'
const faults = require.main === module && process.argv[2] === '--faults'
const definitionId = ledger
  ? new ObjectId('000000000000000000000041')
  : new ObjectId()
async function seed(db) {
  // Keep background system-tag creation out of the measured update count.
  await db.collection('processInstances').insertOne({
    processName: 'CS_DATA_PROCESSOR',
    processInstanceNumber: 1,
    activeNodeName: 'lab',
    activeNodeKeepAliveTimeTag: new Date(),
    enabled: true,
    logLevel: 0,
    nodeNames: [],
    commStatusTags: false,
  })
  const docs = [{ ...point, pointGeneration: 1 }]
  for (let i = 2; i <= count; i++)
    docs.push({
      ...point,
      _id: i,
      tag: 'T' + i,
      type: 'analog',
      alarmDisabled: true,
      alarmed: false,
      kconv1: 1,
      zeroDeadband: 0,
      hiLimit: 1e9,
      loLimit: -1e9,
      hysteresis: 0,
    })
  await db.collection('realtimeData').insertMany(docs)
  await db
    .collection('alarmPhilosophies')
    .insertOne({ group1: 'LAB', version: 2, state: 'approved' })
  await db.collection('alarmDefinitionRevisions').insertOne({
    definitionId,
    pointKey: 1,
    condition: 'alarmState',
    version: 3,
    group1: 'LAB',
    state: 'approved',
    philosophyVersion: 2,
    content: { priority: 0 },
    source: {
      tag: 'CONTACT',
      generation: 1,
      type: 'digital',
      threshold: 1,
      disabled: false,
      isEvent: false,
    },
  })
}
async function processor(primary, db, lang, label = lang, mode) {
  const dir = path.join(work, label),
    cwd = path.join(dir, 'run', 'node')
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(path.join(dir, 'sql'))
  const config = path.join(dir, 'json-scada.json')
  fs.writeFileSync(
    config,
    JSON.stringify({
      nodeName: 'lab',
      mongoConnectionString: uri(primary.p),
      mongoDatabaseName: db.databaseName,
    }),
  )
  const manifest = path.join(dir, 'manifest.json')
  fs.writeFileSync(
    manifest,
    JSON.stringify({
      sourceDB: db.databaseName,
      sourceSet: 'telemetry',
      storeSet: 'evidence',
      bindings: [
        {
          key: 1,
          generation: 1,
          kind: 'digital',
          scale: -1,
          rules: [
            {
              id: definitionId,
              revision: 3,
              policy: 2,
              priority: 0,
              limit: 1,
              level: 1,
            },
          ],
        },
      ],
    }),
  )
  const metrics = await port()
  const proc = launch(
    label,
    lang === 'go' ? binary : process.execPath,
    [
      ...(lang === 'go'
        ? []
        : [
            path.resolve(
              __dirname,
              '../cs_data_processor/cs_data_processor.js',
            ),
          ]),
      '1',
      mode ? '1' : '0',
      config,
    ],
    cwd,
    {
      JS_CSDATAPROC_SOURCE_QUEUE: String(mode === 'queue'),
      JS_CSDATAPROC_CS_BATCH_LOOKUP: String(mode === 'batch'),
      JS_CSDATAPROC_METRICS_PORT: String(metrics),
      JS_CSDATAPROC_SQL_FILES_PATH: path.join(dir, 'sql') + path.sep,
    },
  )
  const stats = async (suffix = '') => {
    proc.check()
    return fetch('http://127.0.0.1:' + metrics + '/metrics' + suffix, {
      signal: AbortSignal.timeout(1500),
    })
      .then((r) => r.json())
      .catch(() => null)
  }
  try {
    await until('active processor', async () => (await stats())?.processActive)
  } catch (error) {
    await proc.stop()
    throw error
  }
  return { cwd, manifest, proc, stats }
}

let serial = 0
const comparisons = []
async function test(
  primary,
  replica,
  sink,
  lang,
  results,
  managed,
  bursts,
  rejected,
) {
  const step = (phase, samples) => {
    if (integrationOnly && process.env.ALARM_TEST_TRACE)
      fs.appendFileSync(
        process.env.ALARM_TEST_TRACE,
        JSON.stringify({ processor: lang, phase, samples }) + '\n',
      )
  }
  step('seed')
  const db = primary.client.db('test_' + lang)
  const store = sink.client.db('alarmShadow', {
    writeConcern: { w: 'majority' },
  })
  // Only the disposable shadow replica set is reset between implementations.
  await store.dropDatabase()
  // One-shot diagnostics have only the evidence URI. Keep probes outside
  // measured windows, including the damaged projection and recovery checks.
  function diagnostics(reason) {
    step('diagnostics ' + reason)
    const result = spawnSync(shadowBin, ['--diagnostics', 'evidence'], {
      env: { SHADOW_STORE_URI: uri(sink.p) },
      encoding: 'utf8',
      timeout: 8000,
    })
    assert.equal(
      result.status,
      reason === 'OK' ? 0 : 2,
      result.stdout + result.stderr,
    )
    const report = JSON.parse(result.stdout)
    assert.equal(report.reason, reason)
    assert.equal(report.mode, 'shadow')
    assert.equal(report.ready, reason === 'OK')
    assert.ok(report.version)
    assert.doesNotMatch(
      result.stdout,
      /mongodb:|occurrence|pointKey|manifest|token/i,
    )
    return report
  }
  diagnostics('NO_CHECKPOINT')
  await seed(db)
  const { cwd, manifest, proc, stats } = await processor(primary, db, lang)
  // A local read can observe the projection before a snapshot probe sees
  // its commit. Wait on the same snapshot boundary as --diagnostics.
  const checkpoint = () =>
    store
      .collection('checkpoint')
      .findOne({ _id: 'shadow' }, { readConcern: { level: 'snapshot' } })
  let expected = 0
  const start = async (source = replica) => {
    const child = launch('shadow-' + ++serial, shadowBin, [manifest], cwd, {
      SHADOW_SOURCE_URI: uri(source.p),
      SHADOW_STORE_URI: uri(sink.p),
    })
    if (source === primary) {
      await until('refuse primary', async () => !children.has(child))
      assert.notEqual(await child.done, 0)
      assert.match(child.read(), /secondary/)
      return
    }
    await until('shadow ready', async () => {
      child.check()
      return child.read().includes('shadow ready')
    })
    await caughtUp(child)
    return child
  }
  async function caughtUp(child) {
    await until('projection', async () => {
      child.check()
      const c = await checkpoint()
      return (
        (c?.inputs ?? 0) === expected &&
        (c?.delivered ?? 0) === (c?.engine?.serial ?? 0)
      )
    })
  }
  step('reject primary')
  await start(primary)
  let shadow = await start()
  const samples = trace(16)
  step('before restart', samples.slice(0, 8))
  await feed(db, false, samples.slice(0, 8))
  expected = 8
  await caughtUp(shadow)
  await shadow.stop()
  step('during outage', samples.slice(8))
  await feed(db, false, samples.slice(8))
  expected = 16
  shadow = await start()
  await until(
    'legacy alarm rows',
    async () => (await db.collection('alarmsData').countDocuments()) === 16,
  )
  const rows = await store
    .collection('occurrences')
    .find()
    .sort({ 'raised.sequence': 1 })
    .toArray()
  const legacy = await db
    .collection('alarmsData')
    .find({ pointKey: 1 })
    .sort({ timeTagAtSource: 1 })
    .toArray()
  const captured = await store
    .collection('inputs')
    .find()
    .sort({ sequence: 1 })
    .toArray()
  const expectedRaises = []
  for (const [i, sample] of samples.entries()) {
    const seq = i + 1
    const expected = sample.valueAtSource === 0 && !sample.invalidAtSource
    if (expected) expectedRaises.push(seq)
    const found = rows.some((r) => r.raised.sequence === seq)
    const legacyRow = legacy.find(
      (r) => +r.timeTagAtSource === +sample.timeTagAtSource,
    )
    const disposition =
      +captured[i]?.raw?.timeTagAtSource !== +sample.timeTagAtSource
        ? 'missing input'
        : found !== expected
          ? 'defect'
          : !legacyRow || legacyRow.value !== 1 - sample.valueAtSource
            ? 'legacy discrepancy'
            : !expected
              ? 'intentional'
              : 'match'
    step('sample ' + seq + ' ' + disposition)
    comparisons.push({ lang, seq, disposition })
    assert.ok(
      ['intentional', 'match'].includes(disposition),
      JSON.stringify(comparisons.at(-1)),
    )
  }
  assert.deepEqual(
    rows.map((r) => r.raised.sequence),
    expectedRaises,
  )
  assert.ok(
    rows.every(
      (r) => !r.active && !r.acknowledged && r.raised.rule.revision === 3,
    ),
  )
  assert.equal(await store.collection('inputs').countDocuments(), 16)
  assert.equal(await db.collection('alarmsData').countDocuments({ ack: 0 }), 16)
  assert.equal(
    (await db.collection('realtimeData').findOne({ _id: -1 })).beepType,
    2,
  )
  await shadow.stop()
  const before = await checkpoint()
  const live = diagnostics('OK')
  assert.equal(live.lastCommittedSequence, before.engine.serial)
  assert.equal(live.projectionChecked, rows.length)
  assert.equal(live.projectionDrift, 0)
  assert.equal(live.queueAgeMs, 0)
  assert.deepEqual(await checkpoint(), before)
  const key = { _id: rows[0]._id }
  await store
    .collection('occurrences')
    .updateOne(key, { $set: { active: true } })
  assert.equal(diagnostics('PROJECTION_DRIFT').projectionDrift, 1)
  await store.collection('occurrences').replaceOne(key, rows[0])
  // Restore the exact post-journal, pre-publication state, with one
  // projection already present. Recovery must not duplicate that occurrence.
  await store
    .collection('checkpoint')
    .updateOne({ _id: 'shadow' }, { $set: { delivered: 0 } })
  await store
    .collection('occurrences')
    .deleteMany({ _id: { $ne: rows[0]._id } })
  const backlog = diagnostics('PENDING_DELIVERY')
  assert.ok(backlog.queueAgeMs > 0)
  assert.equal(backlog.projectionLag, before.engine.serial)
  const journal = store.collection('decisions')
  const first = await journal.findOne({ _id: 1 })
  step('remove first decision')
  await journal.deleteOne({ _id: 1 })
  assert.equal(diagnostics('JOURNAL_GAP').queueAgeMs, null)
  const failed = launch('shadow-broken-' + lang, shadowBin, [manifest], cwd, {
    SHADOW_SOURCE_URI: uri(replica.p),
    SHADOW_STORE_URI: uri(sink.p),
  })
  await until('failed projection exit', async () => !children.has(failed))
  assert.notEqual(await failed.done, 0)
  assert.equal(diagnostics('JOURNAL_GAP').deliveryFailures, 1)
  step('restore first decision')
  await journal.insertOne(first)
  assert.equal(diagnostics('STOPPED').deliveryFailures, 1)
  const old = await start()
  const restored = await store
    .collection('occurrences')
    .find()
    .sort({ 'raised.sequence': 1 })
    .toArray()
  assert.deepEqual(restored, rows)
  shadow = await start()
  const probe = trace(2)
  step('supersede writer', probe)
  await feed(db, false, probe)
  expected += 2
  await caughtUp(shadow)
  await until('stale process exit', async () => !children.has(old))
  assert.match(old.read(), /superseded/)
  const successor = diagnostics('OK')
  assert.notEqual(successor.leader, live.leader)
  assert.equal(successor.deliveryFailures, 1)
  assert.equal(successor.projectionDrift, 0)
  await shadow.stop()
  let round = 0
  // probe(i) runs just before burst i and once more one slot after the last
  // burst. Equal burst phase gives equal in-flight work at both samples.
  async function send(n, probe) {
    const start = performance.now()
    for (let i = 0; i < n; i++) {
      if (probe) await probe(i)
      const now = new Date()
      const sample = ++round
      await db.collection('realtimeData').bulkWrite(
        Array.from({ length: count }, (_, k) => ({
          updateOne: {
            filter: { _id: k + 1 },
            update: {
              $set: {
                sourceDataUpdate: {
                  timeTag: now,
                  timeTagAtSource: new Date(1700000000000 + sample),
                  timeTagAtSourceOk: true,
                  valueAtSource: k ? sample : sample % 2,
                  invalidAtSource: false,
                },
              },
            },
          },
        })),
        { writeConcern: { w: 1, j: false } },
      )
      expected++
      await sleep(Math.max(0, start + (i + 1) * 50 - performance.now()))
    }
    if (probe) await probe(n)
  }
  // A window below 1,980 offered updates/s means the load generator fell
  // behind, so it measures nothing about the processor. Repeat the whole pair
  // in the same order and keep the rejected windows as evidence.
  let repeats = 0
  for (let pair = 0; pair < pairs; pair++) {
    const legs = []
    for (const on of pair % 2 ? [true, false] : [false, true]) {
      const reader = (on && !placebo) || managed
      if (reader) shadow = await start()
      const usage = () => ({
        processor: cpuMs(proc.pid),
        shadow: reader ? cpuMs(shadow.pid) : 0,
        primary: containerMs(primary.id),
        secondary: containerMs(replica.id),
        evidence: containerMs(sink.id),
        cpuStall: stallMs('cpu'),
        ioStall: stallMs('io'),
      })
      // A fixed pause can leave unfinished warm-up input in the timed window.
      // Reset on both sides and retain the original minimum settling delay.
      assert.equal((await stats('/reset'))?.reset, true)
      await send(20)
      await sleep(400)
      await until('warm-up drain', async () => {
        const { counters } = await stats()
        assert.equal(counters.errors, 0)
        assert.equal(counters.droppedOnBackpressure, 0)
        assert.ok(counters.changesReceived <= 20 * count)
        return (
          counters.changesReceived === 20 * count &&
          counters.changesProcessed === 20 * count
        )
      })
      assert.equal((await stats('/reset'))?.reset, true)
      const begin = performance.now()
      const used = usage()
      // Both Phase H legs run the same shadow reader. Only the separate
      // authenticated test ledger receives actions in the loaded leg.
      const pressure =
        managed && on
          ? managed(store, lang, pair, bursts * 50).then(
              (actions) => ({ actions }),
              (error) => ({ error }),
            )
          : null
      // Sustained rate over the steady part of the window. Counting from an
      // empty pipeline to the window end charges in-flight work as lost
      // throughput, about latency x offered rate / duration.
      const settle = 20
      const marks = {}
      await send(bursts, async (i) => {
        if (i === settle || i === bursts)
          marks[i] = {
            t: performance.now(),
            n: (await stats()).counters.changesProcessed,
          }
      })
      const duration = (performance.now() - begin) / 1000
      const m = await stats()
      await until(
        'processor drain',
        async () => (await stats()).counters.changesProcessed >= count * bursts,
      )
      await sleep(150)
      const final = await stats()
      const after = usage()
      const resources = Object.fromEntries(
        Object.keys(after).map((k) => [
          k,
          after[k] == null || used[k] == null
            ? null
            : Math.round(after[k] - used[k]),
        ]),
      )
      assert.equal(
        (await db.collection('realtimeData').findOne({ _id: 1 })).value,
        1 - (round % 2),
      )
      assert.ok(final.latencyMs.endToEnd.count > 0)
      assert.equal(final.counters.changesProcessed, count * bursts)
      assert.equal(final.counters.droppedOnBackpressure, 0)
      assert.equal(final.counters.errors, 0)
      assert.equal(
        await db
          .collection('realtimeData')
          .countDocuments({ _id: { $gt: 1 }, value: round }),
        count - 1,
      )
      const load = await pressure
      if (load?.error) throw load.error
      if (reader) {
        await caughtUp(shadow)
        await shadow.stop()
      }
      const row = {
        lang,
        pair,
        on,
        ...load?.actions,
        offered: Math.round((count * bursts) / duration),
        sent: count * bursts,
        processed: final.counters.changesProcessed,
        rate: Math.round(
          (marks[bursts].n - marks[settle].n) /
            ((marks[bursts].t - marks[settle].t) / 1000),
        ),
        windowRate: Math.round(m.counters.changesProcessed / duration),
        p50: final.latencyMs.endToEnd.p50Ms,
        p99: final.latencyMs.endToEnd.p99Ms,
        receiveP99: final.latencyMs.sourceToRecv.p99Ms,
        resources,
      }
      legs.push(row)
      console.log(row)
    }
    if (legs.every((r) => r.offered >= 1980)) results.push(...legs)
    else {
      assert.ok(++repeats <= 3, 'load generator fell behind repeatedly')
      rejected.push(...legs)
      pair--
    }
  }
  await proc.stop()
  step('partial input')
  shadow = await start()
  await db
    .collection('realtimeData')
    .updateOne({ _id: 1 }, { $set: { 'sourceDataUpdate.valueAtSource': 3 } })
  await until('gap exit', async () => !children.has(shadow))
  assert.notEqual(await shadow.done, 0)
  assert.match((await checkpoint()).gap, /partial/)
  assert.equal(diagnostics('EVIDENCE_GAP').gap, true)
  assert.equal((await checkpoint()).inputs, expected)
}
async function main(managed) {
  const bursts = managed ? 160 : 80
  console.log(work)
  for (const [bin, src] of [
    [binary, 'cs_data_processor-go'],
    [shadowBin, 'alarm-management-go'],
  ])
    // K3 runs the fault-injection build. Every other mode runs the release build.
    execFileSync(
      'go',
      [
        'build',
        ...(faults && bin === shadowBin ? ['-tags', 'shadowfault'] : []),
        '-o',
        bin,
        '.',
      ],
      { cwd: path.resolve(__dirname, '..', src) },
    )
  const primary = await server('telemetry'),
    replica = await server('telemetry'),
    sink = await server('evidence')
  await Promise.all([
    init(primary, 'telemetry', replica),
    init(sink, 'evidence'),
  ])
  if (ledger) {
    docker(
      'cp',
      path.resolve(__dirname, '../../mongo_seed/b_create-db.js'),
      primary.id + ':/tmp/schema.js',
    )
    const install = (name) =>
      docker(
        'exec',
        primary.id,
        'mongosh',
        '--quiet',
        '--port',
        String(primary.p),
        name,
        '/tmp/schema.js',
      )
    return require('./alarm-ledger').run({
      work,
      primary,
      replica,
      sink,
      uri,
      seed,
      install,
      processor,
      launch,
      shadowBin,
      definitionId: definitionId.toHexString(),
      trace,
      feed,
      until,
    })
  }
  if (faults)
    return require('./alarm-faults').run({
      work,
      primary,
      replica,
      sink,
      uri,
      seed,
      processor,
      launch,
      children,
      shadowBin,
      definitionId: definitionId.toHexString(),
      trace,
      feed,
    })
  const results = [],
    rejected = []
  for (const lang of ['go', 'node'])
    await test(primary, replica, sink, lang, results, managed, bursts, rejected)
  if (integrationOnly) {
    assert.equal(comparisons.length, 32)
    console.log('Shadow recovery passed for both processors')
    return
  }
  // Paired comparison per pair of adjacent windows. The estimate is the
  // Hodges-Lehmann median of the Walsh averages of on/off log ratios. The
  // bound is the one-sided exact Wilcoxon confidence bound on the favourable
  // side, Bonferroni-corrected over the eight gated metrics. A metric fails
  // only when the estimate is beyond its budget and the bound excludes no
  // change: material and statistically detectable.
  const gated = { rate: -2, p50: 20, p99: 20, receiveP99: 20 }
  const alpha = 0.05 / (Object.keys(gated).length * 2)
  const critical = (() => {
    let dist = [1]
    for (let k = 1; k <= pairs; k++) {
      const next = Array(dist.length + k).fill(0)
      dist.forEach((v, i) => {
        next[i] += v
        next[i + k] += v
      })
      dist = next
    }
    let acc = 0,
      c = 0
    for (const v of dist) {
      acc += v
      if (acc / 2 ** pairs > alpha) break
      c++
    }
    return c
  })()
  const percent = (x) => +(100 * (Math.exp(x) - 1)).toFixed(2)
  const summary = []
  for (const lang of ['go', 'node']) {
    const leg = (on) =>
      results
        .filter((r) => r.lang === lang && r.on === on)
        .sort((a, b) => a.pair - b.pair)
    const median = (rows, key) =>
      rows.map((r) => r[key]).sort((a, b) => a - b)[Math.floor(rows.length / 2)]
    for (const key of ['offered', 'rate', 'p50', 'p99', 'receiveP99']) {
      const off = leg(false),
        on = leg(true)
      const ratios = off.map((r, i) => Math.log(on[i][key] / r[key]))
      const walsh = []
      for (let i = 0; i < ratios.length; i++)
        for (let j = i; j < ratios.length; j++)
          walsh.push((ratios[i] + ratios[j]) / 2)
      walsh.sort((a, b) => a - b)
      const mid = walsh.length / 2
      const estimate =
        walsh.length % 2
          ? walsh[Math.floor(mid)]
          : (walsh[mid - 1] + walsh[mid]) / 2
      const row = {
        lang,
        key,
        off: median(off, key),
        on: median(on, key),
        estimate: percent(estimate),
      }
      if (key in gated) {
        const rate = key === 'rate'
        // critical 0 means too few pairs for any bound at this level.
        row.bound = critical
          ? percent(rate ? walsh[walsh.length - critical] : walsh[critical - 1])
          : null
        row.regression =
          row.bound != null &&
          (rate
            ? row.estimate < gated[key] && row.bound < 0
            : row.estimate > gated[key] && row.bound > 0)
      }
      summary.push(row)
    }
  }
  console.table(summary)
  fs.writeFileSync(
    path.join(work, 'results.json'),
    JSON.stringify(
      {
        comparison: results.some((r) => r.transfers)
          ? 'one private writer transfer plus the H5 action workload with shadow on in both legs'
          : results.some((r) => r.inspections)
            ? 'configuration inspection, shelving, unshelving, silence and acknowledgements with shadow on in both legs'
            : results.some((r) => r.controlActions)
              ? 'managed shelving, restoration, silence and acknowledgement load with shadow on in both legs'
              : results.some((r) => r.silences)
                ? 'managed overview, silence and acknowledgement load with shadow on in both legs'
                : managed
                  ? 'managed acknowledgement load with shadow on in both legs'
                  : placebo
                    ? 'A/A control without shadow'
                    : 'shadow off vs on',
        date: new Date(),
        node: process.version,
        mongo: (await primary.admin.command({ buildInfo: 1 })).version,
        points: count,
        enrolled: 1,
        bursts,
        pairs,
        alpha,
        results,
        rejected,
        summary,
        comparisons,
      },
      null,
      2,
    ) + '\n',
  )
  // Every window must offer the full load and drain it losslessly (checked
  // above). Sustained throughput is judged on each leg's median window: a
  // single host stall can pull one window below 1,960/s without shadow load.
  assert.ok(
    results.every((r) => r.offered >= 1980 && r.p99 > 0),
    'offered rate too low',
  )
  assert.ok(
    summary.every((m) => m.key !== 'rate' || Math.min(m.off, m.on) >= 1960),
    'median sustained rate too low',
  )
  assert.ok(
    summary.every((m) => !m.regression),
    'investigate latency or throughput regression',
  )
}
async function run(managed) {
  try {
    await main(managed)
  } finally {
    await Promise.allSettled([...children].map((c) => c.stop()))
    await Promise.allSettled(clients.map((c) => c.close()))
    for (const id of containers) docker('rm', '-f', id)
    for (const dir of evidenceDirs)
      fs.rmSync(dir, { recursive: true, force: true })
  }
}
if (require.main === module)
  run().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
module.exports = { run }
