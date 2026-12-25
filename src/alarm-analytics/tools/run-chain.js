/*
 * {json:scada} - Copyright (c) 2020-2026 - Ricardo L. Olsen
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

// Plays a simulated scenario through the real chain, in real time: IEC 104
// load generator -> iec104client -> MongoDB -> cs_data_processor (Go) ->
// process_pg_sql -> TimescaleDB. Then compares alarmsData and hist with the
// memory model (simrun check). Uses only its own disposable containers, on
// loopback ports; it takes no address of a server. See ../README.md.
//
//   node run-chain.js [--site demo] [--scenario trip-chatter] [--seed 1] [--keep]

'use strict'

const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { promisify, parseArgs } = require('node:util')

const { docker, remove, run, waitFor, sleep, startPostgres } = require('./containers')

const execFileP = promisify(execFile)

const HERE = path.resolve(__dirname, '..')
const SRC = path.resolve(HERE, '..')
const REPO = path.resolve(SRC, '..')
const { MongoClient } = require(path.join(SRC, 'benchmark', 'node_modules', 'mongodb'))

const { values: opts } = parseArgs({
  options: {
    site: { type: 'string', default: 'demo' },
    scenario: { type: 'string', default: 'trip-chatter' },
    seed: { type: 'string', default: '1' },
    keep: { type: 'boolean', default: false },
  },
})

const MONGO = { name: 'jsalarm_mongo', image: 'mongo:9.0', port: 27137 }
const PG = { name: 'jsalarm_pg', port: 5442 }
const IEC_PORT = 2416
const CONTROL_PORT = 2417
const METRICS_PORT = 8097
const CONNECTION = 81
const DB = 'json_scada'
const WORK = path.join(HERE, 'work')
const RUN = path.join(WORK, `${opts.scenario}-${opts.site}-${opts.seed}`)
const mongoUrl = `mongodb://127.0.0.1:${MONGO.port}/?replicaSet=rs1&directConnection=true`

const children = []

function start(name, cmd, args, env = {}) {
  const log = fs.openSync(path.join(RUN, name + '.log'), 'w')
  const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', log, log] })
  fs.closeSync(log)
  p.label = name
  p.done = new Promise((r) => p.on('exit', r))
  children.push(p)
  return p
}

async function stopAll() {
  for (const p of children.reverse()) {
    if (p.exitCode !== null || p.signalCode !== null) continue
    p.kill('SIGTERM')
    const t = setTimeout(() => p.kill('SIGKILL'), 15000)
    await p.done
    clearTimeout(t)
  }
  children.length = 0
}

async function http(port, p, body) {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, body === undefined ? {} : { method: 'POST', body })
  if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`)
  return r.json()
}

const mongosh = (script, db = DB) =>
  docker('exec', MONGO.name, 'mongosh', '--quiet', `mongodb://127.0.0.1:27017/${db}?directConnection=true`, '--eval', script)
const psql = (...args) => docker('exec', PG.name, 'psql', '-U', 'postgres', '-d', DB, '-At', ...args)

async function startDatabases() {
  await run(MONGO.name, MONGO.image,
    ['-p', `127.0.0.1:${MONGO.port}:27017`, '-v', `${path.join(REPO, 'mongo_seed')}:/seed:ro`],
    ['mongod', '--replSet', 'rs1', '--bind_ip_all'])
  await waitFor('MongoDB', async () => (await mongosh('db.adminCommand({ping:1}).ok', 'admin')) === '1', 60)
  await mongosh('rs.initiate({_id:"rs1",members:[{_id:0,host:"127.0.0.1:27017"}]}).ok', 'admin')
  await waitFor('the MongoDB primary', async () => (await mongosh('db.hello().isWritablePrimary', 'admin')) === 'true', 60)
  await mongosh('load("/seed/b_create-db.js")')
  await startPostgres({ name: PG.name, port: PG.port, ddl: path.join(REPO, 'sql') })
}

const lines = (f) => fs.readFileSync(path.join(RUN, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const big = Number.MAX_VALUE

function tagDoc(p) {
  const hi = p.hi || []
  const lo = p.lo || []
  return {
    _id: p.id, tag: p.tag, type: p.digital ? 'digital' : 'analog', origin: 'supervised',
    description: p.description || p.tag, ungroupedDescription: p.description || p.tag,
    group1: p.group1, group2: p.group2 || '', group3: p.group3 || '',
    protocolSourceConnectionNumber: CONNECTION, protocolSourceCommonAddress: 1,
    protocolSourceObjectAddress: p.ioa, protocolSourceASDU: p.digital ? 1 : 13,
    protocolSourceCommandDuration: 0, protocolSourceCommandUseSBO: false, commandOfSupervised: 0,
    supervisedOfCommand: 0, kconv1: 1, kconv2: 0, alarmState: p.alarmState,
    stateTextFalse: 'OFF', stateTextTrue: p.stateOn || 'ON', eventTextFalse: 'OFF', eventTextTrue: p.stateOn || 'ON',
    value: p.initial, valueString: String(p.initial), valueJson: null, invalid: true,
    invalidDetectTimeout: 60000, isEvent: !!p.isEvent, alarmDisabled: false, alarmRange: 0,
    alarmed: false, alerted: false, alertState: '', annotation: '', commandBlocked: false,
    commissioningRemarks: '', formula: 0, frozen: false, frozenDetectTimeout: 0,
    hiLimit: hi[0] ?? big, hihiLimit: hi[1] ?? big, hihihiLimit: hi[2] ?? big,
    loLimit: lo[0] ?? -big, loloLimit: lo[1] ?? -big, lololoLimit: lo[2] ?? -big,
    historianDeadBand: 0, historianPeriod: 0, historianLastValue: null, hysteresis: p.hysteresis || 0,
    location: null, notes: '', overflow: false, parcels: null, priority: p.priority, protocolDestinations: [],
    sourceDataUpdate: null, substituted: false, timeTag: null, timeTagAlarm: null, timeTagAlertState: null,
    timeTagAtSource: null, timeTagAtSourceOk: false, transient: false, unit: p.unit || '', updatesCnt: 0,
    valueDefault: 0, zeroDeadband: 0,
  }
}

async function build() {
  const bin = path.join(WORK, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  for (const [dir, pkg, out] of [
    ['iec60870-5', './cmd/iec104client', 'iec104client'],
    ['iec60870-5', './cmd/iec104loadgen', 'iec104loadgen'],
    ['cs_data_processor-go', '.', 'cs_data_processor'],
    ['alarm-analytics', './cmd/simrun', 'simrun'],
  ])
    await execFileP('go', ['build', '-o', path.join(bin, out), pkg], { cwd: path.join(SRC, dir), maxBuffer: 16 << 20 })
  return (name) => path.join(bin, name)
}

async function main() {
  const bin = await build()
  fs.rmSync(RUN, { recursive: true, force: true })
  fs.mkdirSync(path.join(RUN, 'sql'), { recursive: true })
  const simrun = async (...args) => (await execFileP(bin('simrun'), args, { cwd: HERE, maxBuffer: 64 << 20 })).stdout.trim()
  console.log(await simrun('export', '-site', opts.site, '-scenario', opts.scenario, '-seed', opts.seed, '-out', RUN))
  const points = lines('points.jsonl')
  const { lengthMs } = lines('answer.json')[0]

  console.log('starting MongoDB and PostgreSQL')
  await startDatabases()
  const client = await MongoClient.connect(mongoUrl)
  try {
    const db = client.db(DB)
    await db.collection('protocolDriverInstances').insertOne({
      protocolDriver: 'IEC60870-5-104', protocolDriverInstanceNumber: 1, enabled: true, logLevel: 1,
      nodeNames: ['mainNode'], activeNodeName: 'mainNode', activeNodeKeepAliveTimeTag: new Date(),
      keepProtocolRunningWhileInactive: false,
    })
    await db.collection('protocolConnections').insertOne({
      protocolDriver: 'IEC60870-5-104', protocolDriverInstanceNumber: 1, protocolConnectionNumber: CONNECTION,
      name: 'SIM', description: 'simulated scenario', enabled: true, commandsEnabled: false, autoCreateTags: false,
      ipAddressLocalBind: '', ipAddresses: [`127.0.0.1:${IEC_PORT}`], localLinkAddress: 1, remoteLinkAddress: 1,
      giInterval: 86400, testCommandInterval: 0, timeSyncInterval: 0, sizeOfCOT: 2, sizeOfCA: 2, sizeOfIOA: 3,
      k: 12, w: 8, t0: 10, t1: 15, t2: 10, t3: 20, stats: null,
    })
    await db.collection('realtimeData').insertMany(points.map(tagDoc))

    const cfg = path.join(RUN, 'json-scada.json')
    fs.writeFileSync(cfg, JSON.stringify({ nodeName: 'mainNode', mongoConnectionString: mongoUrl, mongoDatabaseName: DB }))
    const analog = points.filter((p) => !p.digital).length
    start('loadgen', bin('iec104loadgen'), ['-listen', `127.0.0.1:${IEC_PORT}`, '-control', `127.0.0.1:${CONTROL_PORT}`,
      '-analog', String(analog), '-digital', String(points.length - analog)])
    await waitFor('the load generator', async () => http(CONTROL_PORT, '/stats'), 20)
    await http(CONTROL_PORT, '/initial', JSON.stringify(Object.fromEntries(points.map((p) => [p.ioa, p.initial]))))
    start('processor', bin('cs_data_processor'), ['1', '1', cfg], {
      JS_CSDATAPROC_METRICS_PORT: String(METRICS_PORT), JS_CSDATAPROC_SQL_FILES_PATH: path.join(RUN, 'sql') + path.sep,
    })
    start('loader', process.execPath, [path.join(SRC, 'process_pg_sql', 'index.js'), 'all', '1'], {
      PGHOST: '127.0.0.1', PGPORT: String(PG.port), PGDATABASE: DB, PGUSER: 'json_scada', PGPASSWORD: '',
      JS_PGSQL_CONNECTION_STRING: '', JS_PGSQL_DIR: path.join(RUN, 'sql'), JS_PGSQL_KEEP_FAILED: '1',
    })
    await waitFor('the processor', async () => (await http(METRICS_PORT, '/metrics')).processActive, 120)
    await sleep(3000)
    start('driver', bin('iec104client'), ['1', '1', cfg])
    await waitFor('the interrogation', async () => (await http(CONTROL_PORT, '/stats')).giDone, 60)
    await waitFor('the initial values', async () => (await db.collection('realtimeData').countDocuments({
      protocolSourceConnectionNumber: CONNECTION, invalid: true })) === 0, 60)
    await sleep(5000)
    const early = await db.collection('alarmsData').countDocuments({})
    if (early) console.log(`${early} alarms from the interrogation, ignored`)

    const { start: t0text, events } = await http(CONTROL_PORT, '/play', fs.readFileSync(path.join(RUN, 'samples.jsonl')))
    const t0 = new Date(t0text)
    console.log(`playing ${events} samples in ${Math.round(lengthMs / 1000)} s of real time`)
    await waitFor('the end of the script', async () => {
      for (const p of children) if (p.exitCode !== null) throw new Error(p.label + ' ended')
      return !(await http(CONTROL_PORT, '/stats')).playing
    }, lengthMs / 1000 + 60)
    const { played } = await http(CONTROL_PORT, '/stats')
    if (played !== events) throw new Error(`only ${played} of ${events} samples were sent`)
    await sleep(5000)
    await waitFor('the SQL files', async () => !fs.readdirSync(path.join(RUN, 'sql')).some((f) => f.endsWith('.sql')), 60)
    await sleep(2000)

    const ms = (d) => (d ? d.getTime() - t0.getTime() : undefined)
    const alarms = await db.collection('alarmsData').find({ timeTag: { $gte: t0 } }).sort({ timeTag: 1, _id: 1 }).toArray()
    const write = (f, rows) => fs.writeFileSync(path.join(RUN, f), rows.map((r) => JSON.stringify(r) + '\n').join(''))
    write('real-alarms.jsonl', alarms.map((a) => ({
      point: Number(a.pointKey), value: Number(a.value), range: Number(a.alarmRange || 0), active: a.active,
      ms: ms(a.timeTag), src: ms(a.timeTagAtSource),
    })))
    const end = new Date().toISOString()
    write('real-hist.jsonl', (await psql('-c', `SELECT json_build_object('tag', tag,
      'us', round(extract(epoch FROM time_tag - '${t0text}'::timestamptz) * 1000000)::bigint, 'v', value,
      'src', round(extract(epoch FROM time_tag_at_source - '${t0text}'::timestamptz) * 1000)::bigint, 'flags', flags::int)
      FROM hist WHERE time_tag > '${t0text}' AND time_tag <= '${end}' ORDER BY time_tag, tag`)).split('\n').filter(Boolean).map((l) => JSON.parse(l)))
    const sql = fs.readFileSync(path.join(HERE, 'internal', 'chatter', 'batches.sql'), 'utf8')
    const out = await psql('-q', '-c', `PREPARE q(timestamptz, timestamptz) AS SELECT row_to_json(x) FROM (${sql}) x`,
      '-c', `EXECUTE q('${t0text}', '${end}')`)
    write('real-batches.jsonl', out.split('\n').filter(Boolean).map((l) => JSON.parse(l)))
    write('final-values.jsonl', (await db.collection('realtimeData').find({ protocolSourceConnectionNumber: CONNECTION })
      .project({ value: 1, alarmed: 1, alarmRange: 1 }).toArray()).map((d) => ({ point: d._id, value: Number(d.value) })))
  } finally {
    await client.close()
    await stopAll()
    if (!opts.keep) {
      await remove(MONGO.name)
      await remove(PG.name)
    }
  }
  const r = await execFileP(bin('simrun'), ['check', '-dir', RUN], { cwd: HERE }).catch((e) => e)
  console.log((r.stdout || '') + (r.stderr || ''))
  if (r.code) process.exitCode = 1
}

process.on('SIGINT', async () => {
  await stopAll()
  process.exit(130)
})
main().catch(async (e) => {
  console.error('failed: ' + e.message + `\nlogs in ${RUN}`)
  await stopAll()
  process.exitCode = 1
})
