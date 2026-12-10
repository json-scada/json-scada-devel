#!/usr/bin/env node
/*
 * {json:scada} realtime data path benchmark
 * {json:scada} - Copyright (c) 2020 - 2026 - Ricardo L. Olsen
 * This file is part of the JSON-SCADA distribution (https://github.com/riclolsen/json-scada).
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, version 3.
 *
 * This program is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU
 * General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <http://www.gnu.org/licenses/>.
 */

// Measures throughput and latency of driver -> MongoDB -> data processor on a
// throwaway MongoDB replica set in Docker. For every database size it seeds a
// fresh database, and for every mode (change stream, TTL source queue) it runs
// the IEC 104 load generator, the IEC 104 client driver and a data processor,
// steps through the rates and records the processor metrics, mongod CPU, the
// drain time and a final value check. See README.md.

'use strict'

const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { promisify } = require('node:util')
const { MongoClient } = require('mongodb')

const execFileP = promisify(execFile)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const SRC = path.resolve(__dirname, '..')
const SEED = path.resolve(SRC, '..', 'mongo_seed')
const CONN_NUMBER = 81
const DRIVER_INSTANCE = 1
const MODES = { changestream: 'change stream', queue: 'TTL source queue' }

// ---------- options ----------

const defaults = {
  sizes: '10000,50000,100000,200000',
  modes: 'changestream,queue',
  rates: '1000,3000,6000,10000',
  duration: 30,
  warmup: 10,
  digitalPct: 20,
  processor: 'go',
  mongoImage: 'mongo:9.0',
  mongoPort: 27117,
  cacheGb: 2,
  iecPort: 2406,
  controlPort: 2407,
  metricsPort: 8091,
  settleTimeout: 900,
  workdir: path.join(__dirname, 'work'),
  container: 'jsbench_mongo',
  keep: false,
  skipBuild: false,
}

function parseArgs(argv) {
  const o = { ...defaults }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '-h' || a === '--help') usage(0)
    if (!a.startsWith('--')) usage(1, 'unexpected argument ' + a)
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    if (!(key in defaults)) usage(1, 'unknown option ' + a)
    if (typeof defaults[key] === 'boolean') {
      o[key] = true
      continue
    }
    const v = argv[++i]
    if (v === undefined) usage(1, 'missing value for ' + a)
    o[key] = typeof defaults[key] === 'number' ? Number(v) : v
    if (typeof defaults[key] === 'number' && !Number.isFinite(o[key]))
      usage(1, 'not a number: ' + a + ' ' + v)
  }
  const list = (s) =>
    String(s)
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  o.sizes = list(o.sizes).map(Number)
  o.rates = list(o.rates).map(Number)
  o.modes = list(o.modes)
  for (const m of o.modes)
    if (!MODES[m]) usage(1, 'unknown mode ' + m + ' (changestream, queue)')
  if (!['go', 'node'].includes(o.processor))
    usage(1, '--processor must be go or node')
  if (o.sizes.some((n) => !(n > 0) || n >= 1000000))
    usage(1, '--sizes must be between 1 and 999999')
  if (o.rates.some((n) => !(n > 0))) usage(1, '--rates must be positive')
  o.workdir = path.resolve(o.workdir)
  return o
}

function usage(code, msg) {
  if (msg) console.error('error: ' + msg + '\n')
  console.log(`usage: node run-benchmark.js [options]

  --sizes LIST          tag counts, one fresh database each   (${defaults.sizes})
  --modes LIST          changestream, queue                   (${defaults.modes})
  --rates LIST          values/s sent by the load generator   (${defaults.rates})
  --duration SEC        measured window per rate              (${defaults.duration})
  --warmup SEC          time at the rate before measuring     (${defaults.warmup})
  --digital-pct N       share of digital points, in percent   (${defaults.digitalPct})
  --processor go|node   data processor to run                 (${defaults.processor})
  --mongo-image IMAGE   MongoDB Docker image                  (${defaults.mongoImage})
  --mongo-port PORT     mongod port on 127.0.0.1              (${defaults.mongoPort})
  --cache-gb N          WiredTiger cache size                 (${defaults.cacheGb})
  --iec-port PORT       load generator IEC 104 port           (${defaults.iecPort})
  --control-port PORT   load generator HTTP control port      (${defaults.controlPort})
  --metrics-port PORT   processor metrics port                (${defaults.metricsPort})
  --settle-timeout SEC  max wait for the processor to go idle (${defaults.settleTimeout})
  --workdir DIR         binaries, logs, results               (src/benchmark/work)
  --container NAME      MongoDB container name                (${defaults.container})
  --keep                leave the last MongoDB container running
  --skip-build          reuse the binaries already in the work folder

Environment variables JS_CSDATAPROC_* and JS_IEC104_* are passed through to
the processor and the driver (the runner sets SOURCE_QUEUE itself).`)
  process.exit(code)
}

// ---------- processes ----------

const children = new Set()
let opts

function start(name, cmd, args, { env = {}, cwd } = {}) {
  const log = fs.openSync(path.join(opts.workdir, 'logs', name + '.log'), 'a')
  const p = spawn(cmd, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', log, log],
  })
  fs.closeSync(log)
  p.label = name
  p.exited = new Promise((r) => p.on('exit', (code, sig) => r({ code, sig })))
  p.exited.then(() => children.delete(p))
  children.add(p)
  return p
}

async function stop(p, ms = 20000) {
  if (!p || p.exitCode !== null || p.signalCode !== null) return
  p.kill('SIGTERM')
  const t = setTimeout(() => p.kill('SIGKILL'), ms)
  await p.exited
  clearTimeout(t)
}

async function cleanupAndExit(code) {
  for (const p of [...children]) await stop(p, 3000)
  if (!opts.keep) await removeContainer()
  process.exit(code)
}

async function docker(args, { quiet = false } = {}) {
  try {
    const r = await execFileP('docker', args, { maxBuffer: 64 << 20 })
    return r.stdout.trim()
  } catch (e) {
    if (quiet) return ''
    throw new Error('docker ' + args.join(' ') + ': ' + (e.stderr || e.message))
  }
}

// ---------- build ----------

async function build() {
  const bin = path.join(opts.workdir, 'bin')
  const targets = [
    ['iec60870-5', './cmd/iec104client', 'iec104client'],
    ['iec60870-5', './cmd/iec104loadgen', 'iec104loadgen'],
  ]
  if (opts.processor === 'go')
    targets.push(['cs_data_processor-go', '.', 'cs_data_processor'])
  for (const [dir, pkg, out] of targets) {
    if (opts.skipBuild && fs.existsSync(path.join(bin, out))) continue
    console.log(`building ${out}`)
    await execFileP('go', ['build', '-o', path.join(bin, out), pkg], {
      cwd: path.join(SRC, dir),
      maxBuffer: 16 << 20,
    })
  }
  if (
    opts.processor === 'node' &&
    !fs.existsSync(path.join(SRC, 'cs_data_processor', 'node_modules'))
  )
    throw new Error('run npm install in src/cs_data_processor first')
}

// ---------- MongoDB ----------

const mongoUri = () =>
  `mongodb://127.0.0.1:${opts.mongoPort}/json_scada?replicaSet=rs1&directConnection=true`

async function removeContainer() {
  await docker(['rm', '-f', opts.container], { quiet: true })
}

async function mongosh(script, db = 'json_scada') {
  return docker([
    'exec',
    opts.container,
    'mongosh',
    '--quiet',
    `mongodb://127.0.0.1:${opts.mongoPort}/${db}?directConnection=true`,
    '--eval',
    script,
  ])
}

// startMongo runs a fresh single-member replica set with the mongod settings
// of the Docker image (supervisord.conf) and seeds the json-scada schema.
async function startMongo() {
  await removeContainer()
  await docker([
    'run', '-d', '--name', opts.container, '--network', 'host',
    '-v', `${SEED}:/seed:ro`,
    opts.mongoImage, 'mongod', '--bind_ip', '127.0.0.1',
    '--port', String(opts.mongoPort), '--replSet', 'rs1',
    '--wiredTigerCacheSizeGB', String(opts.cacheGb),
    '--setParameter', 'journalCommitInterval=10',
    '--setParameter', 'minSnapshotHistoryWindowInSeconds=10',
    '--setParameter', 'storageEngineConcurrencyAdjustmentAlgorithm=fixedConcurrentTransactions',
  ])
  for (let i = 0; ; i++) {
    if ((await mongoshQuiet('db.adminCommand({ping:1}).ok', 'admin')) === '1') break
    if (i > 60) throw new Error('mongod did not start')
    await sleep(1000)
  }
  await mongosh(
    `rs.initiate({_id:"rs1",members:[{_id:0,host:"127.0.0.1:${opts.mongoPort}"}]}).ok`,
    'admin'
  )
  for (let i = 0; ; i++) {
    if ((await mongoshQuiet('db.hello().isWritablePrimary', 'admin')) === 'true') break
    if (i > 60) throw new Error('replica set did not elect a primary')
    await sleep(1000)
  }
  await docker([
    'exec', '-w', '/seed', opts.container, 'sh', '-c',
    `mongosh --quiet "mongodb://127.0.0.1:${opts.mongoPort}/json_scada?directConnection=true" < b_create-db.js > /dev/null && ` +
      `mongoimport --quiet --uri "mongodb://127.0.0.1:${opts.mongoPort}/json_scada?directConnection=true" --collection realtimeData --type json --file realtime_data.json`,
  ])
}

async function mongoshQuiet(script, db) {
  try {
    return await mongosh(script, db)
  } catch {
    return ''
  }
}

// tagDoc mirrors NewRealtimeTagDoc in src/iec60870-5/internal/cliapp/autotag.go.
function tagDoc(id, ioa, digital) {
  const conn = 'BENCH'
  const desc = digital ? 'Single Point' : 'Measured Float'
  const big = Number.MAX_VALUE
  return {
    _id: id, tag: `${conn};1;${ioa}`, type: digital ? 'digital' : 'analog',
    origin: 'supervised', description: `${conn}~${desc}~${ioa}`,
    ungroupedDescription: `${desc} ${ioa}`, group1: conn, group2: 'CA 1', group3: '',
    protocolSourceConnectionNumber: CONN_NUMBER, protocolSourceCommonAddress: 1,
    protocolSourceObjectAddress: ioa, protocolSourceASDU: digital ? 1 : 13,
    protocolSourceCommandDuration: 0, protocolSourceCommandUseSBO: false,
    protocolSourcePublishingInterval: 0, protocolSourceSamplingInterval: 0,
    protocolSourceQueueSize: 0, protocolSourceDiscardOldest: false,
    protocolSourceAccessLevel: 0, commandOfSupervised: 0, supervisedOfCommand: 0,
    kconv1: 1, kconv2: 0, alarmState: digital ? 2 : -1,
    stateTextFalse: digital ? 'FALSE' : '', stateTextTrue: digital ? 'TRUE' : '',
    eventTextFalse: digital ? 'FALSE' : '', eventTextTrue: digital ? 'TRUE' : '',
    value: 0, valueString: '0', valueJson: null, invalid: true,
    invalidDetectTimeout: 60000, isEvent: false, alarmDisabled: false, alarmRange: 0,
    alarmed: false, alerted: false, alertState: '', annotation: '',
    commandBlocked: false, commissioningRemarks: '', formula: 0, frozen: false,
    frozenDetectTimeout: 0, hiLimit: big, hihiLimit: big, hihihiLimit: big,
    loLimit: -big, loloLimit: -big, lololoLimit: -big, historianDeadBand: 0,
    historianPeriod: 0, historianLastValue: null, hysteresis: 0, location: null,
    notes: '', overflow: false, parcels: null, priority: 0, protocolDestinations: [],
    sourceDataUpdate: null, substituted: false, timeTag: null, timeTagAlarm: null,
    timeTagAlertState: null, timeTagAtSource: null, timeTagAtSourceOk: false,
    transient: false, unit: '', updatesCnt: 0, valueDefault: 0, zeroDeadband: 0,
  }
}

function pointSplit(size) {
  const digital = Math.round((size * opts.digitalPct) / 100)
  return { analog: size - digital, digital }
}

async function seedTags(db, size) {
  const { analog } = pointSplit(size)
  await db.collection('protocolDriverInstances').insertOne({
    protocolDriver: 'IEC60870-5-104', protocolDriverInstanceNumber: DRIVER_INSTANCE,
    enabled: true, logLevel: 1, nodeNames: ['mainNode'], activeNodeName: 'mainNode',
    activeNodeKeepAliveTimeTag: new Date(), keepProtocolRunningWhileInactive: false,
  })
  await db.collection('protocolConnections').insertOne({
    protocolDriver: 'IEC60870-5-104', protocolDriverInstanceNumber: DRIVER_INSTANCE,
    protocolConnectionNumber: CONN_NUMBER, name: 'BENCH', description: 'benchmark load generator',
    enabled: true, commandsEnabled: true, autoCreateTags: false, ipAddressLocalBind: '',
    ipAddresses: [`127.0.0.1:${opts.iecPort}`], localLinkAddress: 1, remoteLinkAddress: 1,
    giInterval: 86400, testCommandInterval: 0, timeSyncInterval: 0,
    sizeOfCOT: 2, sizeOfCA: 2, sizeOfIOA: 3, k: 12, w: 8, t0: 10, t1: 15, t2: 10, t3: 20,
    stats: null,
  })
  const base = CONN_NUMBER * 1000000
  const batch = 5000
  for (let first = 1; first <= size; first += batch) {
    const docs = []
    for (let ioa = first; ioa < first + batch && ioa <= size; ioa++)
      docs.push(tagDoc(base + ioa, ioa, ioa > analog))
    await db.collection('realtimeData').insertMany(docs, { ordered: false })
  }
}

// ---------- measurement ----------

async function http(port, p) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { signal: AbortSignal.timeout(10000) })
  if (!r.ok) throw new Error(`GET ${p}: ${r.status}`)
  return r.json()
}

const loadgen = (p) => http(opts.controlPort, p)
const metrics = () => http(opts.metricsPort, '/metrics')

async function tryMetrics() {
  try {
    return await metrics()
  } catch {
    return null
  }
}

async function waitFor(what, fn, timeoutSec) {
  const end = Date.now() + timeoutSec * 1000
  for (;;) {
    if (await fn().catch(() => false)) return
    if (Date.now() > end) throw new Error('timeout waiting for ' + what)
    await sleep(1000)
  }
}

// settle waits until the processor has handled everything sent: no
// progress for 3 s in a row, and, with minCount, not before it has handled
// that many changes (unless progress stops for 30 s: values were lost).
// Progress is any of the processor's monotonic counters: in queue mode it
// reads changes far ahead of handling them, and it can sit idle before the
// first changes reach it (a queue it is still waiting for). Returns the
// seconds it took.
async function settle(timeoutSec, minCount = 0) {
  const t0 = Date.now()
  let last = -1
  let quiet = 0
  for (;;) {
    const m = await tryMetrics()
    const c = m ? m.counters : null
    const n = c ? c.changesReceived + c.changesProcessed + c.notChanged + c.mongoDocsWritten : -1
    const handled = c ? c.changesProcessed + c.notChanged : 0
    if (n >= 0 && n - last < 5) quiet++
    else quiet = 0
    last = n
    if (quiet >= 3 && (handled >= minCount || quiet >= 30)) return (Date.now() - t0) / 1000 - quiet
    if (Date.now() - t0 > timeoutSec * 1000)
      throw new Error('processor did not go idle within ' + timeoutSec + ' s')
    await sleep(1000)
  }
}

async function mongodCpuSampler() {
  const samples = []
  let running = true
  const loop = (async () => {
    while (running) {
      const s = await docker(
        ['stats', '--no-stream', '--format', '{{.CPUPerc}}', opts.container],
        { quiet: true }
      )
      const v = parseFloat(s)
      if (Number.isFinite(v)) samples.push(v)
      await sleep(1000)
    }
  })()
  return async () => {
    running = false
    await loop
    return samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : NaN
  }
}

// checkFinal compares realtimeData.value with the last value the load
// generator sent: for every point, or with since for the points it changed
// after that change sequence number.
async function checkFinal(db, tag, since) {
  const sent = await loadgen('/values' + (since === undefined ? '' : '?since=' + since))
  let checked = 0
  let wrong = 0
  const samples = []
  const cur = db
    .collection('realtimeData')
    .find(
      { protocolSourceConnectionNumber: CONN_NUMBER },
      {
        projection: {
          protocolSourceObjectAddress: 1, type: 1, value: 1, invalid: 1,
          'sourceDataUpdate.valueAtSource': 1, 'sourceDataUpdate.timeTag': 1, timeTag: 1,
        },
      }
    )
  for await (const d of cur) {
    const want = sent[String(d.protocolSourceObjectAddress)]
    if (want === undefined) continue
    checked++
    if (Math.abs(d.value - want) <= 1e-6 * Math.max(1, Math.abs(want))) continue
    wrong++
    if (samples.length < 50) samples.push({ ioa: d.protocolSourceObjectAddress, type: d.type, sent: want, value: d.value, invalid: d.invalid, sourceDataUpdate: d.sourceDataUpdate, timeTag: d.timeTag })
  }
  if (samples.length)
    fs.appendFileSync(
      path.join(opts.workdir, 'logs', `mismatches-${tag}.log`),
      samples.map((x) => JSON.stringify(x)).join('\n') + '\n'
    )
  return { checked, wrong }
}

const stat = (m, k, f) => {
  const s = m.latencyMs[k]
  return s && s.count ? Math.round(s[f]) : null
}

// ---------- one database size / mode ----------

async function runMode(db, size, mode, results, interrogations) {
  const { analog, digital } = pointSplit(size)
  const queue = mode === 'queue'
  await db.collection('sourceDataQueue').drop().catch(() => {})
  const bin = path.join(opts.workdir, 'bin')
  const cfg = path.join(opts.workdir, 'json-scada.json')
  const tag = `${size}-${mode}`
  const pGen = start(`loadgen-${tag}`, path.join(bin, 'iec104loadgen'), [
    '-listen', `127.0.0.1:${opts.iecPort}`, '-control', `127.0.0.1:${opts.controlPort}`,
    '-analog', String(analog), '-digital', String(digital),
  ])
  const procEnv = {
    JS_CSDATAPROC_SOURCE_QUEUE: queue ? 'true' : 'false',
    JS_CSDATAPROC_METRICS_PORT: String(opts.metricsPort),
    JS_CSDATAPROC_SQL_FILES_PATH: path.join(opts.workdir, 'sql') + path.sep,
  }
  const pProc =
    opts.processor === 'go'
      ? start(`processor-${tag}`, path.join(bin, 'cs_data_processor'), ['1', '0', cfg], { env: procEnv })
      : start(
          `processor-${tag}`,
          process.execPath,
          [path.join(SRC, 'cs_data_processor', 'cs_data_processor.js'), '1', '0', cfg],
          // writes SQL files to ../../sql relative to its working directory
          { env: procEnv, cwd: path.join(opts.workdir, 'run', 'node') }
        )
  // the processor reads changes only once active (after its redundancy check,
  // ~5 s): the driver's interrogation must not be written before that
  await waitFor('processor to become active', async () => (await metrics()).processActive, 120)
  await sleep(3000)
  const pDrv = start(`driver-${tag}`, path.join(bin, 'iec104client'), [String(DRIVER_INSTANCE), '1', cfg], {
    env: { JS_IEC104_SOURCE_DATA_QUEUE: queue ? '1' : '0' },
  })
  const procs = [pDrv, pProc, pGen]
  try {
    await waitFor('general interrogation', async () => (await loadgen('/stats')).giDone, 300)
    const giSec = await settle(opts.settleTimeout, size)
    const gi = await checkFinal(db, `${tag}-interrogation`)
    interrogations.push({
      size, mode, processor: opts.processor, points: gi.checked, wrong: gi.wrong,
      settleSec: Math.round(giSec * 10) / 10,
    })
    console.log(
      `  ${MODES[mode]}: interrogation of ${size} points processed ${giSec.toFixed(0)} s after it ended, ` +
        `${gi.wrong} points without their interrogated value`
    )
    for (const rate of opts.rates) {
      for (const p of procs)
        if (p.exitCode !== null) throw new Error(`${p.label} exited (code ${p.exitCode}), see logs`)
      const seq0 = (await loadgen('/stats')).seq
      await loadgen('/rate?v=' + rate)
      await sleep(opts.warmup * 1000)
      await http(opts.metricsPort, '/metrics/reset')
      const sent0 = (await loadgen('/stats')).sent
      const cpuDone = await mongodCpuSampler()
      await sleep(opts.duration * 1000)
      const m = await metrics()
      const sent1 = (await loadgen('/stats')).sent
      const cpu = await cpuDone()
      await loadgen('/rate?v=0')
      const drainSec = await settle(opts.settleTimeout)
      const fin = await checkFinal(db, `${tag}-${rate}`, seq0)
      const w = m.windowSec
      const r = {
        size, mode, processor: opts.processor, targetRate: rate,
        sentRate: Math.round((sent1 - sent0) / opts.duration),
        processedRate: Math.round(m.counters.changesProcessed / w),
        e2eP50: stat(m, 'endToEnd', 'p50Ms'), e2eP90: stat(m, 'endToEnd', 'p90Ms'),
        e2eP99: stat(m, 'endToEnd', 'p99Ms'), e2eMax: stat(m, 'endToEnd', 'maxMs'),
        recvP50: stat(m, 'sourceToRecv', 'p50Ms'), recvP99: stat(m, 'sourceToRecv', 'p99Ms'),
        rtWriteP50: stat(m, 'bulkWrite', 'p50Ms'), rtWriteP99: stat(m, 'bulkWrite', 'p99Ms'),
        dropped: m.counters.droppedOnBackpressure, errors: m.counters.errors,
        histQueue: m.gauges.queue_hist, mongodCpu: Math.round(cpu),
        drainSec: Math.round(drainSec * 10) / 10,
        finalChecked: fin.checked, finalWrong: fin.wrong,
      }
      results.push(r)
      console.log(
        `  ${String(rate).padStart(6)}/s target: sent ${r.sentRate}/s, processed ${r.processedRate}/s, ` +
          `end-to-end p50 ${r.e2eP50} ms p99 ${r.e2eP99} ms, mongod ${r.mongodCpu}% CPU, ` +
          `drain ${r.drainSec} s, dropped ${r.dropped}, wrong final values ${r.finalWrong}/${r.finalChecked}`
      )
      fs.writeFileSync(path.join(opts.workdir, 'results-partial.json'), JSON.stringify({ interrogations, results }, null, 1))
    }
  } finally {
    for (const p of procs) await stop(p)
    for (const f of fs.readdirSync(path.join(opts.workdir, 'sql')))
      if (/^pg_.*\.sql(\.tmp)?$/.test(f)) fs.rmSync(path.join(opts.workdir, 'sql', f), { force: true })
  }
}

// ---------- report ----------

function report(results, interrogations, meta) {
  const fmt = (v) => (v === null || v === undefined || Number.isNaN(v) ? '-' : String(v))
  const lines = [
    '# json-scada realtime benchmark',
    '',
    `- Date: ${meta.date}`,
    `- Processor: ${meta.processor}; MongoDB image: ${meta.mongoImage}, cache ${meta.cacheGb} GB`,
    `- Host: ${meta.host}`,
    `- Window: ${meta.duration} s measured after ${meta.warmup} s at each rate; ${meta.digitalPct}% digital points`,
    `- Pass-through settings: ${meta.env.length ? meta.env.join(', ') : 'none'}`,
    '',
    '## General interrogation',
    '',
    '| Tags | Mode | Processed s after it ended | Points without their interrogated value |',
    '|---:|---|---:|---|',
    ...interrogations.map(
      (g) => `| ${g.size} | ${MODES[g.mode]} | ${g.settleSec} | ${g.wrong} of ${g.points} |`
    ),
    '',
    '## Spontaneous changes',
    '',
    '| Tags | Mode | Target/s | Sent/s | Processed/s | End-to-end p50 / p90 / p99 ms | Driver to processor p50 / p99 ms | realtimeData write p50 / p99 ms | mongod CPU % | Drain s | Dropped | Wrong final values |',
    '|---:|---|---:|---:|---:|---|---|---|---:|---:|---:|---|',
  ]
  for (const r of results)
    lines.push(
      `| ${r.size} | ${MODES[r.mode]} | ${r.targetRate} | ${r.sentRate} | ${r.processedRate} | ` +
        `${fmt(r.e2eP50)} / ${fmt(r.e2eP90)} / ${fmt(r.e2eP99)} | ${fmt(r.recvP50)} / ${fmt(r.recvP99)} | ` +
        `${fmt(r.rtWriteP50)} / ${fmt(r.rtWriteP99)} | ${fmt(r.mongodCpu)} | ${fmt(r.drainSec)} | ` +
        `${fmt(r.dropped)} | ${r.finalWrong} of ${r.finalChecked} |`
    )
  return lines.join('\n') + '\n'
}

// ---------- main ----------

async function main() {
  opts = parseArgs(process.argv.slice(2))
  for (const d of ['bin', 'logs', 'sql', path.join('run', 'node')])
    fs.mkdirSync(path.join(opts.workdir, d), { recursive: true })
  process.on('SIGINT', () => cleanupAndExit(130))
  process.on('SIGTERM', () => cleanupAndExit(143))
  fs.writeFileSync(
    path.join(opts.workdir, 'json-scada.json'),
    JSON.stringify({ nodeName: 'mainNode', mongoConnectionString: mongoUri(), mongoDatabaseName: 'json_scada' }, null, 2)
  )
  await build()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const meta = {
    date: new Date().toISOString(), processor: opts.processor, mongoImage: opts.mongoImage,
    cacheGb: opts.cacheGb, duration: opts.duration, warmup: opts.warmup, digitalPct: opts.digitalPct,
    host: `${require('node:os').cpus().length} CPUs, ${Math.round(require('node:os').totalmem() / 2 ** 30)} GB RAM, ${process.platform}`,
    env: Object.keys(process.env).filter((k) => /^JS_(CSDATAPROC|IEC104)_/.test(k)).map((k) => `${k}=${process.env[k]}`),
  }
  const results = []
  const interrogations = []
  for (const size of opts.sizes) {
    console.log(`\n== ${size} tags: starting ${opts.mongoImage}`)
    await startMongo()
    const client = await MongoClient.connect(mongoUri())
    try {
      const db = client.db('json_scada')
      await seedTags(db, size)
      const st = await db.command({ collStats: 'realtimeData' }).catch(() => null)
      if (st) console.log(`  realtimeData: ${st.count} documents, ${(st.size / 2 ** 20).toFixed(0)} MB`)
      for (const mode of opts.modes) await runMode(db, size, mode, results, interrogations)
    } finally {
      await client.close()
    }
    if (!opts.keep || size !== opts.sizes[opts.sizes.length - 1]) await removeContainer()
  }
  const out = path.join(opts.workdir, `results-${stamp}`)
  fs.writeFileSync(out + '.json', JSON.stringify({ meta, interrogations, results }, null, 1))
  const md = report(results, interrogations, meta)
  fs.writeFileSync(out + '.md', md)
  fs.rmSync(path.join(opts.workdir, 'results-partial.json'), { force: true })
  console.log('\n' + md + `\nresults: ${out}.md and .json`)
}

main().catch(async (e) => {
  console.error('benchmark failed: ' + e.message)
  await cleanupAndExit(1)
})
