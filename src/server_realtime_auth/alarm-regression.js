// Explicit integration suite. Creates its own localhost-only MongoDB replica set.
// Run with node --test alarm-regression.js (Docker and mongo:8.0).
'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { createServer } = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { setTimeout: delay } = require('node:timers/promises')
const { MongoClient, ObjectId } = require('mongodb')
const bcrypt = require('bcryptjs')
const { listAlarms } = require('./app/services/alarm-list')
const { StatusCode, Acknowledge } = require('./opc_codes')

const host = '127.0.0.1'
const password = randomUUID()
const reference70821 = new ObjectId('000000000000000000070821')

// Optional K1 replay trace. The fixture owns all personas. Keep request
// bodies, connection strings, query values and authentication data out.
const traceFile = process.env.ALARM_TEST_TRACE
function recordStep(step) {
  if (traceFile) appendFileSync(traceFile, JSON.stringify(step) + '\n')
}
if (traceFile) test.beforeEach((t) => recordStep({ scenario: t.fullName }))
let requestSequence = 0

async function replica(t, initialize = true) {
  const docker = (...args) =>
    execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim()
  const id = docker(
    'run',
    '--rm',
    '-d',
    '-p',
    host + '::27017',
    'mongo:8.0',
    '--replSet',
    'alarms',
    '--setParameter',
    'enableTestCommands=1',
    '--bind_ip_all'
  )
  t.after(() => docker('rm', '-f', id))
  const uri =
    'mongodb://' +
    docker('port', id, '27017/tcp') +
    '/alarm_test?directConnection=true'
  const client = await MongoClient.connect(uri, {
    serverSelectionTimeoutMS: 15000,
    monitorCommands: true,
  })
  t.after(() => client.close())
  await client.db('admin').command({
    replSetInitiate: {
      _id: 'alarms',
      members: [{ _id: 0, host: 'localhost:27017' }],
    },
  })
  const db = client.db()
  for (let i = 0; !(await db.command({ hello: 1 })).isWritablePrimary; i++) {
    assert(i < 100, 'MongoDB election timed out')
    await delay(100)
  }
  if (initialize) {
    docker(
      'cp',
      path.resolve(__dirname, '../../mongo_seed/b_create-db.js'),
      id + ':/tmp/seed.js'
    )
    docker('exec', id, 'mongosh', '--quiet', 'alarm_test', '/tmp/seed.js')
  }
  return {
    db,
    uri,
    client,
    container: (...args) => docker('exec', id, ...args),
    copyIn: (src, dest) => docker('cp', src, id + ':' + dest),
    copyOut: (src, dest) => docker('cp', id + ':' + src, dest),
  }
}

async function seed(db) {
  const hash = await bcrypt.hash(password, 10)
  for (const name of ['north', 'all', 'reporter', 'reviewer']) {
    // The reporter and reviewer have no live acknowledgement right.
    const role = await db.collection('roles').insertOne({
      name,
      group1List: name === 'all' ? [] : ['N01'],
      ackAlarms: name === 'north' || name === 'all',
    })
    await db
      .collection('users')
      .insertOne({ username: name, password: hash, roles: [role.insertedId] })
  }
  const point = (_id, tag, group1 = 'N01') => ({
    _id,
    tag,
    group1,
    type: 'digital',
    origin: 'supervised',
    isEvent: true,
    alarmed: true,
    value: 1,
    stateTextFalse: 'OFF',
    valueString: 'ON',
  })
  const oil = point(1, 'OIL')
  const other = point(2, 'OTHER', 'S02')
  await db.collection('realtimeData').insertMany([oil, other, point(3, 'NEW')])
  const row = (p, n, active, ack) => ({
    tag: p.tag,
    pointKey: p._id,
    group1: p.group1,
    type: p.type,
    active,
    ack,
    timeTag: new Date(Date.UTC(2026, 11, 14, 14, n)),
    priority: 1,
  })
  await db
    .collection('alarmsData')
    .insertMany([
      row(oil, 1, false, 1),
      row(oil, 2, true, 1),
      row(oil, 3, false, 0),
      { ...row(oil, 4, true, 0), _id: reference70821 },
      row(point(3, 'OLD'), 5, true, 0),
      row(point(4, 'DELETED'), 6, true, 0),
      row(other, 7, true, 0),
    ])
}

async function seedComparison(db) {
  // AM-142: 37 in the original day, 142 in the baseline week, 8 after.
  const source = db.collection('alarmsData')
  await source.updateOne(
    { _id: reference70821 },
    { $set: { timeTag: new Date('2024-12-31T23:59Z') } }
  )
  const sample = {
    group1: 'N01',
    tag: 'OIL',
    pointKey: 1,
    active: false,
    ack: 1,
  }
  await source.insertMany(
    Array.from({ length: 149 }, (_, i) => ({
      ...sample,
      timeTag: new Date(
        Date.UTC(
          2024,
          11,
          i < 36 ? 31
          : i < 141 ? 28
          : 33,
          0,
          i
        )
      ),
    }))
  )
  return { source, sample }
}

const legacyRoot = process.env.ALARM_LEGACY_ROOT
const legacyServer =
  legacyRoot && path.resolve(legacyRoot, 'src/server_realtime_auth')
async function start(
  t,
  uri,
  issues = false,
  readOnly = false,
  cwd = __dirname,
  managed = false,
  performanceUri = '',
  env = {},
  lifecycle
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'alarm-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = path.join(dir, 'test.json')
  writeFileSync(
    config,
    JSON.stringify({
      mongoConnectionString: uri,
      mongoDatabaseName: 'alarm_test',
    })
  )
  const socket = createServer().listen(0, host)
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const server = spawn(process.execPath, ['index.js'], {
    cwd,
    env: {
      PATH: process.env.PATH,
      JS_CONFIG_FILE: config,
      ...(managed ? { NODE_ENV: 'test', JS_ALARM_MANAGED_TEST: 'true' } : {}),
      JS_IP_BIND: host,
      JS_HTTP_PORT: String(port),
      JS_ALARM_ISSUE_REPORTING: String(issues),
      JS_ALARM_ISSUE_MANAGEMENT: String(issues),
      JS_ALARM_REGISTER: String(issues),
      JS_ALARM_PERFORMANCE_URI: performanceUri,
      JS_ALARM_ISSUE_READ_ONLY: String(readOnly),
      ...env,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const stop = async () => {
    if (server.exitCode !== null || server.signalCode !== null) return
    const closed = once(server, 'close')
    server.kill()
    const force = setTimeout(() => server.kill('SIGKILL'), 5000)
    try {
      await closed
    } finally {
      clearTimeout(force)
    }
  }
  t.after(stop)
  if (lifecycle) lifecycle.stop = stop
  const base = 'http://' + host + ':' + port
  for (let i = 0; i < 100; i++) {
    assert.equal(server.exitCode, null, 'API exited before startup')
    if (await fetch(base + '/Invoke/test/user').catch(() => null)) return base
    await delay(100)
  }
  assert.fail('API startup timed out')
}

// Pass an existing session cookie to reuse one session on another server.
async function login(base, username, cookie) {
  const headers = { 'content-type': 'application/json' }
  async function post(route, body, expectedError) {
    const request = ++requestSequence
    if (traceFile)
      recordStep({
        request,
        username,
        route: route.split('?')[0],
        expectedError,
        source: new Error().stack.match(/alarm-regression\.js:\d+:\d+/g)?.slice(1),
      })
    const response = await fetch(base + route, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
    recordStep({ request, status: response.status })
    const data = await response.json()
    if (expectedError) {
      assert.equal(data.code, expectedError, JSON.stringify(data))
      assert(response.status >= 400)
      return data
    }
    assert.equal(
      response.status,
      200,
      JSON.stringify(data.errors || data.error)
    )
    assert(
      !data.errors && !data.error,
      JSON.stringify(data.errors || data.error)
    )
    if (route.endsWith('/signin')) {
      headers.cookie = response.headers
        .getSetCookie()
        .find((c) => c.startsWith('x-access-token='))
        .split(';')[0]
    }
    return data
  }
  if (cookie) headers.cookie = cookie
  else await post('/Invoke/auth/signin', { username, password })
  return {
    post,
    cookie: () => headers.cookie,
    managed: (op, body = {}, error) =>
      post('/Invoke/auth/managedAlarms/' + op, body, error),
    register: async (op, body, error) =>
      (await post('/Invoke/auth/alarmRegister/' + op, body, error)).result,
    issue: async (op, body, error) =>
      (await post('/Invoke/auth/alarmIssues/' + op, body, error)).result,
    list: (options = {}) => post('/Invoke/auth/listAlarms', options),
    graphql: async (query) => (await post('/apollo', { query })).data,
    // Older clients address the point. Only current clients add the occurrence.
    ack: async (id, action = Acknowledge.AckOneAlarm, point = 1) => {
      const response = await post('/Invoke/', {
        ServiceId: 671,
        Body: {
          RequestHeader: { RequestHandle: 1, Timestamp: new Date() },
          NodesToWrite: [
            {
              NodeId: { Id: point, IdType: 0, Namespace: 2 },
              AttributeId: 100000004,
              Value: { Type: 27, Body: action },
              ...(id ? { _Properties: { alarm_id: id } } : {}),
            },
          ],
        },
      })
      return response.Body.ResponseHeader.ServiceResult
    },
  }
}

// Sample the real HTTP routes, keeping fixture preparation outside the totals.
async function baseline(db, client, north, pressure) {
  const count = 100
  const rows = Array.from({ length: count }, (_, i) => ({
    _id: new ObjectId(),
    tag: 'OIL',
    pointKey: 1,
    group1: 'N01',
    type: 'digital',
    active: false,
    ack: 0,
    timeTag: new Date(Date.UTC(2026, 11, 15) + i),
  }))
  await db.collection('alarmsData').insertMany(rows)
  await db
    .collection('realtimeData')
    .updateOne({ _id: 1 }, { $set: { alarmed: true, value: 1 } })
  // Capture the actual lookup pipeline rather than maintaining a duplicate.
  let pipeline
  function capture({ command }) {
    if (command.aggregate === 'alarmsData') pipeline = command.pipeline
  }
  client.on('commandStarted', capture)
  await listAlarms(db, {}, ['N01'], { existingPointsOnly: true })
  client.off('commandStarted', capture)
  const plan = await db
    .collection('alarmsData')
    .aggregate(pipeline)
    .explain('executionStats')
  const status = () => db.admin().serverStatus()
  const before = await status()
  const reads = [],
    acks = []
  let n = 0
  for (const row of rows) {
    // Start bounded concurrent work at fixed positions in the shrinking
    // 100-occurrence burst. Keep it outside the live request latency timers.
    const background = pressure && n++ % 20 === 0 ? pressure() : null
    const start = performance.now()
    const list = await north.list()
    reads.push(performance.now() - start)
    assert(list.alarms.some((a) => a._id === row._id.toString()))
    const ackStart = performance.now()
    assert.equal(await north.ack(row._id), StatusCode.GoodNoData)
    acks.push(performance.now() - ackStart)
    await background
  }
  const after = await status()
  assert.equal(
    await db.collection('alarmsData').countDocuments({ group1: 'N01', ack: 0 }),
    0
  )
  const summary = (samples) => {
    samples.sort((a, b) => a - b)
    const percentile = (p) => samples[Math.ceil(samples.length * p) - 1]
    return {
      requests: samples.length,
      p95: percentile(0.95),
      p99: percentile(0.99),
      // Raw durations let paired comparisons pool requests across rounds.
      samples: samples.map((n) => Number(n.toFixed(3))),
    }
  }
  const cursor = plan.stages.find((s) => s.$cursor).$cursor
  return {
    node: process.version,
    mongo: after.version,
    cpu: os.cpus()[0].model,
    cores: os.cpus().length,
    memoryGiB: os.totalmem() / 2 ** 30,
    documents: await db.collection('alarmsData').countDocuments(),
    readMs: summary(reads),
    ackMs: summary(acks),
    scanned:
      after.metrics.queryExecutor.scanned -
      before.metrics.queryExecutor.scanned,
    docsExamined:
      after.metrics.queryExecutor.scannedObjects -
      before.metrics.queryExecutor.scannedObjects,
    winningPlan: cursor.queryPlanner.winningPlan,
    lookup: plan.stages.find((s) => s.$lookup)?.indexesUsed,
  }
}

test('legacy alarm contracts on an isolated replica set', async (t) => {
  const { db, uri, client } = await replica(t)
  await seed(db)
  const base = await start(t, uri)
  const north = await login(base, 'north')
  await north.issue('list', {}, 'DISABLED')
  const all = await login(base, 'all')
  const alarms = db.collection('alarmsData')
  const points = db.collection('realtimeData')
  const point = () => points.findOne({ _id: 1 })
  const tags = (result) => result.alarms.map((a) => a.tag)
  const period = {
    mode: 'historical',
    timeBegin: '2026-12-14',
    timeEnd: '2026-12-15',
  }

  await t.test(
    'viewer filters station and current identity before limiting',
    async () => {
      const first = await north.list({ limit: 1 })
      assert.equal(first.limited, true)
      assert.equal(first.alarms[0]._id, reference70821.toString())
      assert.deepEqual(tags(await all.list({ limit: 1 })), ['OTHER'])
      assert.deepEqual(
        (await north.list()).alarms.map((a) => [a.active, a.ack]),
        [
          [true, 0],
          [false, 0],
          [true, 1],
        ]
      )
      assert.deepEqual(tags(await north.list(period)), [
        'OIL',
        'OIL',
        'OIL',
        'OIL',
        'OLD',
        'DELETED',
      ])
      assert.deepEqual(tags(await north.list({ group1: ['S02'] })), [])
      // GraphQL uses the unpruned occurrence list, still station scoped.
      assert.deepEqual(
        tags(await north.graphql('{ alarms(limit: 2) { tag } }')),
        ['DELETED', 'OLD']
      )
    }
  )

  await t.test(
    'invalid occurrence never falls back to a broader acknowledgement',
    async () => {
      for (const id of [
        'broken',
        'abc/1/2',
        { id: 1 },
        new ObjectId().toString(),
      ]) {
        assert.equal(await north.ack(id), StatusCode.BadNodeIdInvalid)
      }
      assert.equal(
        await north.ack(reference70821, Acknowledge.AckAllAlarms),
        StatusCode.BadNodeIdInvalid
      )
      assert.equal((await point()).value, 1)
      assert.equal(await alarms.countDocuments({ pointKey: 1, ack: 0 }), 2)
      const schema = await north.graphql(
        '{ __type(name: "ManagedTarget") { name } }'
      )
      assert.equal(schema.__type, null)
    }
  )

  await t.test('read-only personas cannot acknowledge', async () => {
    for (const name of ['reporter', 'reviewer']) {
      const user = await login(base, name)
      assert.equal(
        await user.ack(reference70821),
        StatusCode.BadUserAccessDenied
      )
      assert.equal((await alarms.findOne({ _id: reference70821 })).ack, 0)
    }
  })

  await t.test(
    'one occurrence preserves other demands, point ack resets the event',
    async () => {
      assert.equal(
        await north.ack(
          reference70821,
          Acknowledge.AckOneAlarm | Acknowledge.SilenceBeep
        ),
        StatusCode.GoodNoData
      )
      const row = await alarms.findOne({ _id: reference70821 })
      assert.equal(row.ackUser, 'north')
      assert(row.timeTagAck instanceof Date)
      assert.equal(await alarms.countDocuments({ pointKey: 1, ack: 0 }), 1)
      assert.equal((await point()).alarmed, true)
      assert.equal((await point()).value, 1)
      const result = await north.graphql(
        'mutation { ackAlarms(action: ACK_ONE_ALARM, tagOrId: "OIL") { ok } }'
      )
      assert.equal(result.ackAlarms.ok, true)
      assert.equal(await alarms.countDocuments({ pointKey: 1, ack: 0 }), 0)
      assert.equal((await point()).valueString, 'OFF')
      assert.equal((await point()).value, 0)
      assert.equal((await point()).alarmed, false)
      assert.equal(
        await north.ack(null, Acknowledge.AckAllAlarms),
        StatusCode.GoodNoData
      )
      assert.equal(await alarms.countDocuments({ group1: 'N01', ack: 0 }), 0)
      assert.equal(await alarms.countDocuments({ group1: 'S02', ack: 0 }), 1)
    }
  )
  await t.test(
    'Invoke without an occurrence ID acknowledges only the selected point',
    async () => {
      await alarms.updateMany(
        { pointKey: 1 },
        { $set: { ack: 0, ackUser: null, timeTagAck: null } }
      )
      await points.updateOne({ _id: 1 }, { $set: { value: 1, alarmed: true } })
      assert.equal(await north.ack(), StatusCode.GoodNoData)
      assert.equal(
        await alarms.countDocuments({ pointKey: 1, ack: 1, ackUser: 'north' }),
        4
      )
      assert.equal((await point()).value, 0)
      assert.equal((await point()).alarmed, false)
      assert.equal(await alarms.countDocuments({ group1: 'S02', ack: 0 }), 1)
    }
  )
  await t.test(
    'point reuse never acknowledges a different station',
    async () => {
      const other = await alarms.findOne({ group1: 'S02', ack: 0 })
      const old = new ObjectId()
      await alarms.insertOne({ ...other, _id: old, pointKey: 1 })
      try {
        assert.equal(await north.ack(old), StatusCode.BadNodeIdInvalid)
        assert.equal(await north.ack(), StatusCode.GoodNoData)
        assert.equal((await alarms.findOne({ _id: old })).ack, 0)
        const result = await north.graphql(
          'mutation { ackAlarms(action: ACK_ONE_ALARM, tagOrId: "OIL") { ok } }'
        )
        assert.equal(result.ackAlarms.ok, true)
        assert.equal((await alarms.findOne({ _id: old })).ack, 0)
      } finally {
        await alarms.deleteOne({ _id: old })
      }
    }
  )
  if (process.env.ALARM_BASELINE === '1')
    console.log(JSON.stringify(await baseline(db, client, north)))
})

test('issue API stays independent of the live alarm path', async (t) => {
  const { db, uri, client, container } = await replica(t)
  await seed(db)
  const collections = [
    'alarmIssues',
    'alarmIssueReports',
    'alarmIssueEvidence',
    'alarmIssueHistory',
    'alarmIssueNotifications',
  ]
  async function indexes() {
    return Promise.all(
      collections.map(async (name) =>
        (await db.collection(name).indexes())
          .map((i) => [i.name, i.key, !!i.unique])
          .sort()
      )
    )
  }
  const expected = await indexes()
  for (const name of collections) await db.collection(name).drop()
  const { migrate } = require('./app/services/alarm-issue-repository')
  await migrate(db)
  await migrate(db)
  assert.deepEqual(await indexes(), expected)
  // The counter only needs MongoDB's built-in _id index.
  collections.push('alarmIssueCounters')
  const live = () =>
    Promise.all(
      ['realtimeData', 'alarmsData', 'commandsQueue', 'soeData'].map((name) =>
        db.collection(name).find().sort({ _id: 1 }).toArray()
      )
    )
  const { source, sample } = await seedComparison(db)
  await db.collection('realtimeData').insertOne({
    _id: -1,
    tag: 'BEEP',
    value: 1,
    beepType: 2,
    beepGroup1List: ['N01'],
  })
  // Detect transient live writes too, including transactions and writes later
  // undone. The isolated replica has no data processor or outside producers.
  const log = client.db('local').collection('oplog.rs')
  const liveNs = ['realtimeData', 'alarmsData', 'commandsQueue', 'soeData'].map(
    (name) => db.databaseName + '.' + name
  )
  const mark = async () =>
    (await log.findOne({}, { sort: { $natural: -1 } })).ts
  let checkpoint = await mark()
  const untouched = async () =>
    assert.equal(
      await log.findOne({
        ts: { $gt: checkpoint },
        $or: [{ ns: { $in: liveNs } }, { 'o.applyOps.ns': { $in: liveNs } }],
      }),
      null
    )
  const before = await live()
  const grant = (name, rights) =>
    db.collection('roles').updateOne({ name }, { $set: rights })
  await grant('reporter', { reportAlarmIssues: true })
  await grant('north', {
    triageAlarmIssues: true,
    investigateAlarmIssues: true,
    auditAlarmIssues: true,
    reportAlarmIssues: true,
  })
  await grant('reviewer', { reviewAlarmIssues: true })
  await grant('all', { reportAlarmIssues: true })
  const base = await start(t, uri, true)
  const { issue: report } = await login(base, 'reporter')
  const { issue: manage } = await login(base, 'north')
  const { issue: review } = await login(base, 'reviewer')
  const { issue: other } = await login(base, 'all')
  const request = {
    submissionKey: 'first',
    begin: '2024-12-31T00:00:00Z',
    end: '2025-01-01T00:00:00Z',
    occurrenceId: reference70821.toString(),
    category: 'repeat',
    note: 'test',
  }
  const receipts = await Promise.all([
    report('report', request),
    report('report', request),
  ])
  const { issueId } = receipts[0]
  assert.deepEqual(receipts[0], receipts[1])
  assert.equal(receipts[0].ref, 'AM-1')
  await migrate(db)
  assert.equal(await db.collection('alarmIssueReports').countDocuments(), 1)
  assert.equal(await db.collection('alarmIssueHistory').countDocuments(), 1)
  assert.deepEqual(
    await report('receipt', { submissionKey: 'first' }),
    receipts[0]
  )
  await report('report', { ...request, note: 'changed' }, 'KEY_REUSED')
  await report('get', { issueId }, 'FORBIDDEN')
  const south = await db.collection('alarmsData').findOne({ group1: 'S02' })
  const restricted = {
    ...request,
    submissionKey: 'south',
    begin: undefined,
    end: undefined,
    occurrenceId: south._id.toString(),
  }
  await report('report', restricted, 'NOT_FOUND')
  const hidden = await other('report', restricted)
  assert.equal(hidden.ref, 'AM-2')
  assert.equal((await manage('list', { ref: hidden.ref })).total, 0)
  await manage('get', hidden, 'NOT_FOUND')
  assert.equal((await manage('list', {})).total, 1)
  assert.equal((await manage('list', { group1: 'S02' })).total, 0)
  assert.equal((await manage('list', { view: 'unassigned' })).counts.open, 1)
  assert.equal((await manage('candidates', { issueId })).items.length, 2)
  await review('candidates', { issueId }, 'FORBIDDEN')
  await manage('list', { limit: 101 }, 'INVALID_INPUT')
  await manage(
    'evidence',
    { issueId, begin: '2020-01-01T00:00:00Z', end: '2025-01-01T00:00:00Z' },
    'INVALID_INPUT'
  )
  const userId = async (username) =>
    (await db.collection('users').findOne({ username }))._id.toString()
  const assignment = {
    issueId,
    version: 1,
    owner: await userId('north'),
    reviewer: await userId('reviewer'),
    reason: 'owner',
    urgency: 'routine',
    dueAt: '2027-01-01T12:00:00Z',
  }
  const race = await Promise.allSettled([
    manage('assign', assignment),
    manage('assign', assignment),
  ])
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(
    race.find((r) => r.status === 'rejected').reason.message,
    /CONFLICT/
  )
  async function historyIs(ref, actions) {
    const rows = await db
      .collection('alarmIssueHistory')
      .find({ issueId: new ObjectId(ref) })
      .sort({ version: 1 })
      .toArray()
    const current = await manage('get', { issueId: ref })
    assert.deepEqual(
      rows.map((row) => row.action),
      actions
    )
    assert.equal(current.version, actions.length)
    assert.equal(current.status, rows.at(-1).to)
    rows.forEach((row, i) => {
      assert.equal(row.version, i + 1)
      assert.equal(row.from, i ? rows[i - 1].to : null)
    })
  }
  const actions = ['report', 'assign']
  await historyIs(issueId, actions)
  const step = async (call, version, action, fields = {}, err) => {
    await call(
      'transition',
      { issueId, version, action, reason: 'review', ...fields },
      err
    )
    if (!err) actions.push(action)
    await historyIs(issueId, actions)
  }
  await step(manage, 2, 'start', { baseline: '37 in 24 h' })
  await step(manage, 3, 'close', {}, 'ACTION_NOT_ALLOWED')
  await manage('comment', { issueId, version: 3, reason: 'inspection' })
  actions.push('comment')
  await historyIs(issueId, actions)
  await step(manage, 4, 'submit', {
    finding: 'noise',
    criteria: 'no spurious repeats',
    route: 'maintenance',
  })
  await step(review, 5, 'approve', { workRef: 'WO-88' })
  await step(manage, 6, 'complete', {
    result: 'repaired',
    test: 'pass',
    begin: '2025-01-01T00:00:00Z',
    end: '2025-01-08T00:00:00Z',
    reviewAt: '2025-01-09T00:00:00Z',
  })
  const comparison = await review('get', { issueId })
  assert.deepEqual([comparison.before.total, comparison.after.total], [142, 8])
  const checks = {
    continuity: 'Complete records',
    delivery: 'All demands reached operator',
    impairments: 'No suppression',
  }
  await step(
    review,
    7,
    'close',
    { passed: true, coverageComplete: true, resolution: 'counts only' },
    'INCOMPLETE_EVIDENCE'
  )
  await step(review, 7, 'close', {}, 'INCOMPLETE_EVIDENCE')
  const originalEvidence = await db
    .collection('alarmIssueEvidence')
    .findOne({ issueId: new ObjectId(issueId) })
  assert.equal(originalEvidence.observation.total, 37)
  await db
    .collection('alarmIssueEvidence')
    .deleteOne({ _id: originalEvidence._id })
  assert.equal((await review('evidence', { issueId })).coverage, 'incomplete')
  await step(
    review,
    7,
    'close',
    { ...checks, passed: true, coverageComplete: true, resolution: 'verified' },
    'INCOMPLETE_EVIDENCE'
  )
  await db.collection('alarmIssueEvidence').insertOne(originalEvidence)
  await step(review, 7, 'close', {
    ...checks,
    passed: true,
    coverageComplete: true,
    resolution: 'verified',
  })
  await untouched()
  const next = await source.insertOne({
    ...sample,
    active: true,
    ack: 0,
    timeTag: new Date(),
  })
  const liveUser = await login(base, 'north')
  assert(
    (await liveUser.list()).alarms.some(
      (row) => row._id === String(next.insertedId)
    )
  )
  assert.equal((await manage('get', { issueId })).status, 'closed')
  await source.deleteOne({ _id: next.insertedId })
  checkpoint = await mark()
  await step(manage, 8, 'reopen', {
    ...assignment,
    version: 8,
    newEvidence: 'repeat',
  })
  assert.equal((await manage('history', { issueId })).total, 9)
  assert.equal(
    (await manage('evidence', { issueId })).items[0].snapshot.tag,
    'OIL'
  )
  const { items } = await review('notifications', {})
  assert(items.length > 0)
  const notification = { notificationId: items[0]._id }
  assert.equal((await manage('readNotification', notification)).changed, false)
  assert.equal((await review('readNotification', notification)).changed, true)
  assert.equal((await review('readNotification', notification)).changed, false)
  const duplicate = await report('report', {
    ...request,
    submissionKey: 'another',
  })
  assert.equal(duplicate.ref, 'AM-3')
  const firstPage = await manage('list', { view: 'open', limit: 1 })
  const secondPage = await manage('list', {
    view: 'open',
    limit: 1,
    cursor: firstPage.next,
  })
  assert.equal(firstPage.counts.open, 2)
  assert.notEqual(firstPage.items[0]._id, secondPage.items[0]._id)
  assert.equal(secondPage.next, null)
  await manage('link', {
    issueId: duplicate.issueId,
    parentId: issueId,
    version: 1,
    reason: 'duplicate',
  })
  await manage(
    'link',
    { issueId, parentId: duplicate.issueId, version: 10, reason: 'cycle' },
    'ACTION_NOT_ALLOWED'
  )
  actions.push('duplicateAdded')
  await historyIs(issueId, actions)
  await historyIs(duplicate.issueId, ['report', 'link'])
  const attached = { ...request, issueId, version: 10, submissionKey: 'attach' }
  await report('report', attached, 'FORBIDDEN')
  const attachment = await manage('report', attached)
  assert.equal(attachment.issueId, issueId)
  assert.equal(attachment.ref, 'AM-1')
  assert.equal((await manage('evidence', { issueId })).total, 2)
  await db
    .collection('alarmIssueEvidence')
    .deleteOne({ _id: originalEvidence._id })
  assert.equal((await manage('evidence', { issueId })).coverage, 'incomplete')
  await db.collection('alarmIssueEvidence').insertOne(originalEvidence)
  // Fail the last insert in the transaction. Neither the case update nor
  // the history event may survive the notification failure.
  await db.command({
    collMod: 'alarmIssueNotifications',
    validator: { state: 'rejected' },
  })
  await manage(
    'comment',
    { issueId, version: 11, reason: 'must roll back' },
    'UNAVAILABLE'
  )
  await db.command({ collMod: 'alarmIssueNotifications', validator: {} })
  assert.equal((await manage('get', { issueId })).version, 11)
  assert.equal((await manage('history', { issueId })).total, 11)
  await grant('reviewer', { reviewAlarmIssues: false })
  await review('history', { issueId }, 'FORBIDDEN')
  await review('notifications', {}, 'FORBIDDEN')
  assert((await manage('health', {})).pending > 0)
  actions.push('report')
  await historyIs(issueId, actions)
  // A revoked reviewer may not change a pending decision. Exercise the
  // return path, rework and administrative disposition through the API.
  const rework = {
    finding: 'Intermittent source',
    criteria: 'Validate delivery',
    route: 'procedure',
  }
  await step(manage, 11, 'submit', rework)
  await step(
    review,
    12,
    'return',
    { nextAction: 'Collect evidence' },
    'FORBIDDEN'
  )
  await grant('reviewer', { reviewAlarmIssues: true })
  await step(review, 12, 'return', { nextAction: 'Collect evidence' })
  await step(manage, 13, 'submit', rework)
  await step(review, 14, 'approve', { workRef: 'PR-12' })
  await step(manage, 15, 'complete', {
    result: 'Equipment retired',
    test: 'Final checks',
    begin: '2025-01-01T00:00:00Z',
    end: '2025-01-08T00:00:00Z',
    reviewAt: '2025-01-09T00:00:00Z',
  })
  await step(review, 16, 'close', {
    disposition: 'administrative',
    resolution: 'Retired',
  })
  assert.equal((await manage('get', { issueId })).passed, false)
  const disabled = await login(await start(t, uri), 'north')
  await disabled.issue('get', { issueId }, 'DISABLED')
  await disabled.issue('report', request, 'DISABLED')
  assert((await disabled.list()).alarms.length)
  await historyIs(issueId, actions)
  const readOnly = await start(t, uri, true, true)
  const { issue: read } = await login(readOnly, 'north')
  assert.deepEqual((await read('get', { issueId })).allowed, [])
  await read(
    'comment',
    { issueId, version: 10, reason: 'blocked' },
    'READ_ONLY'
  )
  // Archive only issue data and restore to a new, empty namespace.
  for (const name of collections) {
    container(
      'mongodump',
      '--quiet',
      '--db=alarm_test',
      '--collection=' + name,
      '--out=/tmp/issues'
    )
  }
  container(
    'mongorestore',
    '--quiet',
    '--nsFrom=alarm_test.*',
    '--nsTo=restored.*',
    '/tmp/issues'
  )
  const restored = client.db('restored')
  for (const name of collections) {
    const documents = (database) =>
      database.collection(name).find().sort({ _id: 1 }).toArray()
    assert.deepEqual(await documents(restored), await documents(db))
  }
  assert.equal(await restored.collection('alarmsData').countDocuments(), 0)
  await untouched()
  assert.deepEqual(await live(), before)
  // Unavailable issue storage must neither acknowledge the source nor
  // produce a partial receipt. Fault only this collection, never live reads.
  await client.db('admin').command({
    configureFailPoint: 'failCommand',
    mode: { times: 1 },
    data: {
      failCommands: ['insert'],
      namespace: 'alarm_test.alarmIssueReports',
      errorCode: 13,
    },
  })
  const unavailable = { ...request, submissionKey: 'storage-offline' }
  await report('report', unavailable, 'UNAVAILABLE')
  await report(
    'receipt',
    { submissionKey: unavailable.submissionKey },
    'NOT_FOUND'
  )
  await historyIs(issueId, actions)
  await untouched()
  // The failed insert and attachment must not consume a number. Cross the
  // decimal boundary under concurrent submissions and check numeric ordering.
  for (const first of [4, 8]) {
    const batch = Array.from({ length: 4 }, (_, i) => 'AM-' + (first + i))
    const results = await Promise.all(
      batch.map((submissionKey) => report('report', { ...request, submissionKey }))
    )
    assert.deepEqual(results.map((row) => row.ref).sort(), batch.sort())
  }
  const ordered = await manage('list', { sort: 'ref', ascending: true })
  assert.deepEqual(
    ordered.items.map((row) => row.ref),
    [1, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => 'AM-' + n)
  )
  assert.equal((await manage('list', { ref: 'AM-10' })).total, 1)
  await untouched()
  // Hold every issue slot in MongoDB. Live routes must still complete
  // before the blocked reads return, and excess issue traffic must back off.
  const operator = await login(base, 'north')
  const admin = client.db('admin')
  const { count } = await admin.command({
    configureFailPoint: 'failCommand',
    mode: { times: 4 },
    data: {
      failCommands: ['find'],
      namespace: 'alarm_test.alarmIssues',
      blockConnection: true,
      blockTimeMS: 1500,
    },
  })
  let completed = 0
  const blocked = Promise.all(
    Array.from({ length: 4 }, async () => {
      await manage('get', { issueId })
      completed++
    })
  )
  try {
    await admin.command({
      waitForFailPoint: 'failCommand',
      timesEntered: Number(count) + 4,
      maxTimeMS: 3000,
    })
    await manage('get', { issueId }, 'BUSY')
    const begin = performance.now()
    assert((await operator.list()).alarms.length)
    const ackStart = performance.now()
    assert.equal(await operator.ack(reference70821), StatusCode.GoodNoData)
    t.diagnostic(
      'Saturated issue slots, live list and ACK in ms: ' +
        [ackStart - begin, performance.now() - ackStart]
          .map((n) => n.toFixed(1))
          .join(', ')
    )
    assert.equal(completed, 0)
  } finally {
    await blocked
  }
  await historyIs(issueId, actions)
  // Independently simulate the producer's return to normal after the live ACK.
  const sourceKey = { _id: reference70821 }
  assert.equal((await source.findOne(sourceKey)).ack, 1)
  await source.updateOne(sourceKey, {
    $set: { active: false, timeTagNormal: new Date() },
  })
  assert(
    !(await operator.list()).alarms.some(
      (row) => row._id === String(reference70821)
    )
  )
  await historyIs(issueId, actions)
  await db.collection('alarmsData').deleteOne({ _id: reference70821 })
  assert.equal(
    (await manage('evidence', { issueId })).items[0].snapshot.tag,
    'OIL'
  )
})

// Optional production AdminUI against the same disposable authenticated service.
// Only static files are intercepted. Drop one committed response at the browser.
async function serveAdmin(
  context,
  origin,
  dist = path.resolve(__dirname, '../AdminUI/dist'),
  loseReceipt = () => false
) {
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname.endsWith('/alarmIssues/report') && loseReceipt()) {
      const response = await route.fetch()
      assert.equal(response.status(), 200)
      return route.abort()
    }
    if (url.pathname.startsWith('/Invoke/')) return route.continue()
    const file = path.resolve(
      dist,
      url.pathname === '/' ? 'index.html' : '.' + url.pathname
    )
    if (
      !file.startsWith(dist + path.sep) ||
      !require('node:fs').existsSync(file)
    )
      return route.fulfill({ status: 404, body: '' })
    return route.fulfill({ path: file })
  })
}

if (process.env.ISSUE_UI === '1')
  test('report and manage from separate pages', async (t) => {
    const { chromium } = require('playwright-core')
    const { db, uri } = await replica(t)
    await seed(db)
    await seedComparison(db)
    await db.collection('roles').updateOne(
      { name: 'north' },
      {
        $set: {
          reportAlarmIssues: true,
          triageAlarmIssues: true,
          editAlarmRegister: true,
          investigateAlarmIssues: true,
        },
      }
    )
    await db
      .collection('roles')
      .updateOne({ name: 'reviewer' }, { $set: { reviewAlarmIssues: true } })
    const base = await start(t, uri, true)
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
    })
    t.after(() => browser.close())
    const errors = []
    let submits = 0
    async function loginContext(
      username,
      origin = base,
      dist = path.resolve(__dirname, '../AdminUI/dist')
    ) {
      const context = await browser.newContext({ timezoneId: 'UTC' })
      context.on('page', (p) =>
        p.on('pageerror', (e) => errors.push(e.message))
      )
      await context.request.post(origin + '/Invoke/auth/signin', {
        data: { username, password },
      })
      await serveAdmin(context, origin, dist, () => ++submits === 1)
      context.setDefaultTimeout(6000)
      return context
    }
    await db
      .collection('roles')
      .updateOne({ name: 'reporter' }, { $set: { reportAlarmIssues: true } })
    await db
      .collection('realtimeData')
      .updateOne({ _id: 1 }, { $set: { alarmState: 1, priority: 1 } })
    const engineer = await (await loginContext('north')).newPage()
    await engineer.goto(base + '/#/alarm-register?station=N01')
    const clickButton = (locator, name) =>
      locator.getByRole('button', { name, exact: true }).click()
    await clickButton(
      engineer.locator('tbody tr').filter({ hasText: 'OIL' }),
      'Import draft'
    )
    const modal = engineer.getByRole('dialog')
    await modal
      .locator('textarea:not([readonly])')
      .first()
      .fill('Import source')
    await clickButton(modal, 'Confirm')
    await clickButton(engineer, 'Edit draft')
    await modal
      .locator('textarea:not([readonly])')
      .first()
      .fill('Thermal overload')
    await modal.locator('textarea:not([readonly])').last().fill('Draft policy')
    await clickButton(modal, 'Confirm')
    await engineer
      .locator('table')
      .getByText('Thermal overload')
      .first()
      .waitFor()
    await engineer.close()
    const context = await loginContext('reporter')
    const page = await context.newPage()
    const button = (p, name) => p.getByRole('button', { name, exact: true })
    await page.goto(base + '/#/alarms-viewer')
    const flags = page.locator('.report-issue')
    await flags.first().waitFor()
    const alarms = db.collection('alarmsData')
    await page.getByText('Aggregated', { exact: true }).first().click()
    await button(page, 'Report issue OIL').first().click()
    const dialog = page.getByRole('dialog')
    await dialog
      .getByText('Select occurrence', { exact: true })
      .first()
      .waitFor()
    assert.equal(await button(dialog, 'Report issue').count(), 0)
    await dialog.locator('.v-select').first().click()
    await page
      .locator('.v-overlay--active .v-list-item')
      .filter({ hasText: String(reference70821) })
      .first()
      .click()
    await dialog.locator('.v-select').nth(1).click()
    const categories = page.getByRole('option')
    await categories.getByText('Chattering alarm', { exact: true }).waitFor()
    // Vuetify virtualizes the menu. Include both ends of the list.
    const visibleCategories = () =>
      categories.evaluateAll((items) => items.map((item) => item.innerText.trim()))
    const first = await visibleCategories()
    const list = page.getByRole('listbox')
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight))
    await categories.getByText('Other', { exact: true }).waitFor()
    assert.equal(new Set([...first, ...(await visibleCategories())]).size, 15)
    await list.evaluate((el) => (el.scrollTop = 0))
    await categories.getByText('Chattering alarm', { exact: true }).click()
    await dialog
      .locator('textarea:not([readonly])')
      .first()
      .fill('Repeated demand')
    // Introduce a newer point after selection. Wait for a real viewer poll
    // and verify the new first row behind the dialog before submitting.
    const arrival = await alarms.insertOne({
      pointKey: 3,
      tag: 'NEW',
      group1: 'N01',
      type: 'digital',
      priority: 1,
      active: true,
      ack: 0,
      timeTag: new Date('2027-01-01T00:00:00Z'),
    })
    assert(!arrival.insertedId.equals(reference70821))
    await page.waitForFunction(
      () =>
        document
          .querySelector('.alarms-grid tbody .report-issue')
          ?.getAttribute('aria-label') === 'Report issue NEW',
      null,
      { timeout: 15000 }
    )
    const original = await alarms.find().toArray()
    await button(dialog, 'Report issue').click()
    await button(dialog, 'Refresh').waitFor()
    await button(dialog, 'Close').click()
    await page.getByRole('button', { name: /Report issue · OIL/ }).click()
    await button(dialog, 'Refresh').click()
    await dialog.getByText(/^AM-/).first().waitFor()
    assert.equal(submits, 1)
    const issue = await db.collection('alarmIssues').findOne()
    const submitted = await db.collection('alarmIssueReports').findOne()
    assert.equal(await db.collection('alarmIssueReports').countDocuments(), 1)
    assert.equal(
      await db
        .collection('alarmIssueHistory')
        .countDocuments({ action: 'report' }),
      1
    )
    assert.equal(issue.category, 'chattering')
    assert(submitted.occurrenceId.equals(reference70821))
    assert(submitted.receipt.issueId.equals(issue._id))
    assert.equal(submitted.receipt.ref, 'AM-1')
    assert.equal(submitted.receipt.ref, issue.ref)
    assert.equal(
      submitted.actor,
      String(
        (await db.collection('users').findOne({ username: 'reporter' }))._id
      )
    )
    assert.equal(await page.locator('a[href*="alarm-issues"]').count(), 0)
    const work = await (await loginContext('north')).newPage()
    await work.goto(base + '/#/alarm-issues')
    await work.getByText(/N01 · Chattering alarm/).first().waitFor()
    await work.getByText(issue.ref, { exact: true }).click()
    await work
      .getByText(new RegExp(String(reference70821)))
      .first()
      .waitFor()
    await button(work, 'Assign').click()
    const form = work.getByRole('dialog')
    for (const [index, name] of ['north', 'reviewer'].entries()) {
      await form.locator('.v-select').nth(index).click()
      await work
        .locator('.v-list-item')
        .getByText(name, { exact: true })
        .last()
        .click()
    }
    await form.locator('input[type=datetime-local]').fill('2027-01-01T09:00')
    for (const field of await form.locator('textarea:not([readonly])').all())
      await field.fill('routine')
    await button(form, 'Save').click()
    await button(work, 'Investigate').waitFor()
    assert.equal(
      (await db.collection('alarmIssues').findOne()).status,
      'assigned'
    )
    await work.getByText('37 alarms', { exact: true }).waitFor()
    const review = await (await loginContext('reviewer')).newPage()
    async function act(p, name, notes, dates = []) {
      await button(p, name).click()
      const sheet = p.getByRole('dialog')
      if (name === 'Submit for review') {
        await sheet.locator('.v-select').click()
        await p.getByText('Maintenance', { exact: true }).last().click()
      }
      for (const [i, value] of notes.entries())
        await sheet.locator('textarea:not([readonly])').nth(i).fill(value)
      for (const [i, value] of dates.entries())
        await sheet
          .locator('input[type=datetime-local]')
          .nth(i)
          .fill(value + 'T00:00')
      if (name === 'Close issue') {
        assert(await button(sheet, 'Save').isDisabled())
        for (const check of await sheet.locator('input[type=checkbox]').all())
          await check.check()
      }
      await button(sheet, 'Save').click()
      await sheet.waitFor({ state: 'hidden' })
    }
    await act(work, 'Investigate', ['37 demands', 'checked'])
    await act(work, 'Submit for review', ['fault', 'no false alarms', 'submit'])
    await review.goto(work.url())
    await act(review, 'Approve work', ['WO-88', 'approved'])
    await work.reload()
    await act(
      work,
      'Record work',
      ['repaired', 'pass', 'done'],
      ['2025-01-01', '2025-01-01', '2025-01-08', '2025-01-09']
    )
    await review.reload()
    await review.getByText('142 alarms', { exact: true }).waitFor()
    await review.getByText('8 alarms', { exact: true }).waitFor()
    await act(review, 'Close issue', [
      'verified',
      'continuous',
      'all delivered',
      'none',
      'sign off',
    ])
    assert.equal(
      (await db.collection('alarmIssues').findOne()).disposition,
      'verified'
    )
    assert.deepEqual(
      await db.collection('alarmsData').find().toArray(),
      original
    )
    await work.setViewportSize({ width: 390, height: 844 })
    await work.evaluate(() => {
      localStorage.setItem('user-locale@north', 'ar')
      localStorage.setItem('user-theme@north', 'light')
    })
    await work.reload()
    await work.locator('.issue-workspace[dir="rtl"] h1').waitFor()
    assert(
      await work
        .locator('.issue-workspace')
        .evaluate((el) => el.scrollWidth <= el.clientWidth)
    )
    // The interaction guard also applies to mixed-version installations.
    if (legacyRoot) {
      const old = await start(t, uri, false, false, legacyServer)
      for (const [server, dist] of [
        [old, undefined],
        [base, path.resolve(legacyRoot, 'src/AdminUI/dist')],
      ]) {
        const mixed = await loginContext('north', server, dist)
        let calls = 0
        mixed.on('request', (r) => {
          if (r.url().includes('/alarmIssues/')) calls++
        })
        const viewer = await mixed.newPage()
        const session = viewer.waitForResponse(server + '/Invoke/test/user')
        await viewer.goto(server + '/#/alarms-viewer')
        await session
        await viewer.locator('.alarms-grid tbody .qualif').first().waitFor()
        await viewer.waitForResponse(server + '/Invoke/auth/listAlarms', {
          timeout: 15000,
        })
        assert.equal(
          await viewer
            .locator('.report-issue, a[href*="alarm-issues"]')
            .count(),
          0
        )
        assert.equal(calls, 0)
        await mixed.close()
      }
    }
    // Inject a failing duplicate lookup. Reporting must never schedule retries
    // on the independent live alarm polling loop.
    const degraded = await loginContext('north')
    let attempts = 0
    await degraded.route('**/alarmIssues/list', (route) => {
      attempts++
      return route.fulfill({
        status: 503,
        json: { error: 'UNAVAILABLE', code: 'UNAVAILABLE' },
      })
    })
    const viewer = await degraded.newPage()
    await viewer.goto(base + '/#/alarms-viewer')
    await viewer.locator('.report-issue').first().click()
    await viewer
      .getByRole('dialog')
      .getByText(/Service unavailable/)
      .waitFor()
    for (let i = 0; i < 2; i++) {
      const live = await viewer.waitForResponse(
        base + '/Invoke/auth/listAlarms',
        { timeout: 15000 }
      )
      assert((await live.json()).alarms.length)
    }
    assert.equal(attempts, 1)
    assert.deepEqual(errors, [])
  })

test('reviewer can return failed checks or close administratively without claiming improvement', () => {
  const { change } = require('./app/services/alarm-issues')
  const actor = { id: 'reviewer', rights: { reviewAlarmIssues: true } }
  const issue = {
    status: 'verifying',
    reviewer: actor.id,
    owner: 'other',
    completedBy: 'other',
  }
  const returned = change(issue, actor, 'return', {
    reason: 'Missing shift',
    nextAction: 'Collect full week',
  })
  assert.equal(returned.fields.status, 'investigating')
  assert.equal(returned.reason, 'Missing shift')
  const closed = change(issue, actor, 'close', {
    reason: 'Retired',
    disposition: 'administrative',
    resolution: 'Equipment retired',
    passed: true,
    coverageComplete: true,
  })
  assert.equal(closed.fields.passed, false)
  assert.equal(closed.fields.coverageComplete, false)
  assert.equal(closed.fields.disposition, 'administrative')
})

// Phase D uses two actual server processes with identical seed, pool settings,
// credentials and warmed connections. Both see the same legacy alarm indexes.
if (process.env.ALARM_PAIR_FILE)
  test('paired alarm flood with concurrent case searches and evidence', async (t) => {
    assert(
      legacyServer,
      'Set ALARM_LEGACY_ROOT to the extracted reference source'
    )
    const { db, uri, client } = await replica(t)
    await seed(db)
    await db
      .collection('roles')
      .updateOne(
        { name: 'north' },
        { $set: { reportAlarmIssues: true, auditAlarmIssues: true } }
      )
    const old = await login(
      await start(t, uri, false, false, legacyServer),
      'north'
    )
    const current = await login(await start(t, uri, true), 'north')
    const { issueId } = await current.issue('report', {
      submissionKey: 'burst',
      occurrenceId: String(reference70821),
      category: 'repeat',
    })
    assert.equal(
      await old.ack(null, Acknowledge.AckAllAlarms),
      StatusCode.GoodNoData
    )
    const pressure = async () => {
      const [queue, records] = await Promise.all([
        current.issue('list', { view: 'open', tag: 'OIL' }),
        current.issue('evidence', { issueId }),
      ])
      assert.equal(queue.counts.open, 1)
      assert.equal(records.items[0].occurrenceId, String(reference70821))
    }
    await pressure()
    const alarms = db.collection('alarmsData')
    const original = await alarms.distinct('_id')
    const results = { legacy: [], candidate: [] }
    // Ten alternating rounds of 100 requests give each side 1,000 pooled
    // samples, so p99 rests on ten requests rather than one round's second
    // slowest.
    for (let round = 0; round < 10; round++) {
      const pair = round % 2 ? ['candidate', 'legacy'] : ['legacy', 'candidate']
      for (const key of pair) {
        const active = key === 'candidate'
        const user = active ? current : old
        await user.list()
        const metrics = await baseline(
          db,
          client,
          user,
          active ? pressure : null
        )
        assert.equal(metrics.documents, 107)
        results[key].push(metrics)
        await alarms.deleteMany({ _id: { $nin: original } })
      }
    }
    writeFileSync(
      process.env.ALARM_PAIR_FILE,
      JSON.stringify(results, null, 2) + '\n',
      { flag: 'wx' }
    )
  })

test('station register imports, reviews and stages without runtime writes', async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  const station = { group1: 'N01' }
  const points = db.collection('realtimeData')
  const source = {
    ...station,
    tag: 'TEMP',
    type: 'analog',
    origin: 'supervised',
    pointGeneration: 1,
    unit: 'C',
    priority: 2,
    hysteresis: 1,
    hiLimit: 90,
    hihiLimit: 95,
  }
  await points.insertMany([
    { ...source, _id: 41 },
    {
      ...source,
      _id: 42,
      tag: 'BAD',
      unit: '',
      alarmDisabled: true,
      hiLimit: 100,
      hihiLimit: 95,
      loLimit: 95,
    },
    { ...source, _id: 43, tag: 'CONTROL', origin: 'command' },
  ])
  await points.updateOne({ _id: 1 }, { $set: { alarmState: 1, priority: 2 } })
  const grant = (name, rights) =>
    db.collection('roles').updateOne({ name }, { $set: rights })
  await grant('north', {
    editAlarmRegister: true,
    approveAlarmRegister: true,
    reportAlarmIssues: true,
    auditAlarmIssues: true,
  })
  await grant('reviewer', {
    approveAlarmRegister: true,
    stageAlarmRegister: true,
  })
  await grant('reporter', { stageAlarmRegister: true })
  const base = await start(t, uri, true)
  const { register: author } = await login(base, 'north')
  const { register: review } = await login(base, 'reviewer')
  const { register: release } = await login(base, 'reporter')
  const { register: none } = await login(base, 'all')
  await none('preview', station, 'FORBIDDEN')
  await author('preview', { group1: 'S02' }, 'FORBIDDEN')
  const proposal = {
    ...station,
    action: 'submit',
    version: 0,
    policy: 'Policy A v1',
    reason: 'Initial rules',
  }
  await author('policy', proposal)
  await author('policy', proposal, 'CONFLICT')
  await author(
    'policy',
    { ...proposal, action: 'approve', version: 1 },
    'ACTION_NOT_ALLOWED'
  )
  await review('policy', {
    ...proposal,
    action: 'approve',
    version: 1,
    policy: 'Altered content',
  })
  assert.equal(
    (await author('policies', station)).approved.policy,
    proposal.policy
  )
  const inventory = async () => (await author('preview', station)).items
  const preview = await inventory()
  assert(!preview.some((x) => x.pointKey === 43))
  assert.equal(preview.filter((x) => x.pointKey === 41).length, 2)
  assert.deepEqual(preview.find((x) => x.pointKey === 42).diagnostics, [
    'disabled',
    'units',
    'thresholds',
    'duplicate',
  ])
  assert.equal(await db.collection('alarmDefinitions').countDocuments(), 0)
  const digital = preview.find((x) => x.pointKey === 1)
  const analog = preview.find((x) => x.pointKey === 41)
  const reason = 'walkthrough'
  await review('import', { ...analog, reason }, 'FORBIDDEN')
  const result = await author('import', { ...analog, reason })
  await author('import', { ...analog, reason }, 'CONFLICT')
  const analogId = result.definitionId
  await points.updateOne({ _id: 41 }, { $set: { tag: 'RENAMED' } })
  const rename = (await inventory()).find((x) => x.definitionId === analogId)
  assert.deepEqual(rename.changed, ['tag'])
  await points.updateOne({ _id: 41 }, { $set: { pointGeneration: 2 } })
  await author('import', { ...rename, reason }, 'CONFLICT')
  const reused = (await inventory()).find((x) => x.definitionId === analogId)
  assert(reused.diagnostics.includes('reused') && !reused.importable)
  await points.updateOne(
    { _id: 41 },
    { $set: { type: 'digital', alarmState: 1 } }
  )
  const replacement = (await inventory()).find(
    (row) => row.pointKey === 41 && row.condition === 'alarmState'
  )
  assert(replacement.diagnostics.includes('reused') && !replacement.importable)
  await author('import', { ...replacement, reason }, 'CONFLICT')
  await points.deleteOne({ _id: 41 })
  assert.equal(
    (await inventory()).find((x) => x.definitionId === analogId).status,
    'deleted'
  )
  const live = async () =>
    Promise.all(
      ['alarmsData', 'realtimeData', 'soeData', 'commandsQueue'].map((name) =>
        db.collection(name).find().sort({ _id: 1 }).toArray()
      )
    )
  const alarms = db.collection('alarmsData')
  await alarms.updateMany({ pointKey: 1 }, [
    { $set: { timeTag: { $subtract: ['$timeTag', 365 * 86400000] } } },
  ])
  await alarms.updateOne({ pointKey: 1, active: false }, [
    { $set: { timeTagNormal: { $add: ['$timeTag', 5000] } } },
  ])
  await alarms.insertOne({
    ...station,
    pointKey: 1,
    tag: 'OIL',
    type: 'digital',
    active: true,
    timeTag: new Date('2025-12-12T12:00:00Z'),
  })
  const before = await live()
  const { definitionId } = await author('import', { ...digital, reason })
  const args = { ...station, definitionId, reason }
  await author('submit', { ...args, version: 1 }, 'ACTION_NOT_ALLOWED')
  const interval = {
    ...args,
    version: 1,
    begin: '2025-12-14T14:00:00Z',
    end: '2025-12-14T14:05:00Z',
    briefSeconds: 10,
    repeatSeconds: 65,
  }
  const finding = await author('assess', interval)
  assert.equal(finding.count, 4)
  assert.equal(finding.recurring, 3)
  assert.equal(finding.standing, 3)
  assert.equal(finding.carry, 1)
  assert.equal(finding.fleeting, 1)
  assert.equal(finding.unknown, 1)
  assert.equal(finding.perHour, 48)
  await author('handoff', { ...interval, digest: 'changed' }, 'CONFLICT')
  const handoff = () =>
    author('handoff', { ...interval, digest: finding.digest })
  const [receipt, retry] = await Promise.all([handoff(), handoff()])
  assert.equal(receipt.ref, 'AM-1')
  assert.deepEqual(receipt, retry)
  const proof = await db
    .collection('alarmIssueEvidence')
    .findOne({ issueId: new ObjectId(receipt.issueId) })
  assert.equal(String(proof.assessment.definitionId), definitionId)
  assert.equal(proof.assessment.perHour, 48)
  assert.equal(await db.collection('alarmIssues').countDocuments(), 1)
  const content = {
    philosophyVersion: 2,
    cause: 'Thermal overload',
    consequence: 'Trip',
    response: 'Reduce load',
    seconds: 20,
    priority: 1,
    rationale: 'Trip risk',
    classification: 'Process',
    routing: 'Desk A',
    testDays: 30,
    suppression: false,
    issueRef: receipt.ref,
    impact: 'Operator workload',
    test: 'Bench test',
    restoration: 'Restore prior revision',
  }
  const step = async (call, op, version, fields = {}, err) =>
    call(op, { ...args, version, ...fields }, err)
  await step(
    author,
    'save',
    1,
    { content: { ...content, philosophyVersion: 1 } },
    'INVALID_INPUT'
  )
  await step(author, 'save', 1, { content })
  await step(author, 'save', 1, { content }, 'CONFLICT')
  await step(author, 'submit', 2)
  await step(author, 'approve', 3, {}, 'ACTION_NOT_ALLOWED')
  await step(review, 'reject', 3)
  await step(author, 'save', 4, { content })
  await step(author, 'submit', 5)
  await step(review, 'approve', 6)
  await step(review, 'stage', 7, {}, 'ACTION_NOT_ALLOWED')
  await step(release, 'stage', 7)
  const activationPreview = await release('activationPreview', args)
  assert.equal(activationPreview.canActivate, false)
  assert.equal(activationPreview.sourceStatus, 'unchanged')
  assert(activationPreview.blockers.includes('PRODUCTION_ACTIVATION_UNAVAILABLE'))
  assert(activationPreview.blockers.includes('INCOMPATIBLE_WRITERS'))
  assert.equal(activationPreview.writerCompatibility.compatible, false)
  assert.deepEqual(await live(), before)
  await points.updateOne({ _id: 1 }, { $set: { priority: 3 } })
  const stale = await release('activationPreview', args)
  assert(stale.blockers.includes('SOURCE_DRIFT'))
  await points.updateOne({ _id: 1 }, { $set: { priority: 2 } })
  assert((await author('activationPreview', args)).blockers.includes('INDEPENDENT_STAGER_REQUIRED'))
  await step(author, 'save', 8, {
    content: { ...content, response: 'Updated response' },
  })
  const detail = await author('get', args)
  const original = await author('get', {
    ...args,
    compare: proof.assessment.version,
  })
  assert.equal(original.compared.version, 1)
  assert.equal(detail.head.approvedVersion, null)
  assert.equal(detail.head.stagedVersion, 7)
  assert.equal(detail.staged.content.response, 'Reduce load')
  assert.equal(detail.head.responseVersion, 9)
  assert.equal(detail.head.philosophyVersion, 2)
  assert.equal(detail.staged.changeVersion, 6)
  assert.equal(detail.head.effectiveVersion, null)
  assert.equal(
    detail.history.find((x) => x.version === 7).content.response,
    'Reduce load'
  )
  await step(author, 'restore', 9, { restoreVersion: 7 })
  assert.equal((await author('get', args)).head.content.response, 'Reduce load')
  // Two simultaneous proposals against the same station version: one wins.
  const raced = await Promise.allSettled(
    ['Policy B', 'Policy C'].map((policy) =>
      author('policy', { ...proposal, version: 2, policy })
    )
  )
  assert.equal(raced.filter((x) => x.status === 'fulfilled').length, 1)
  await db
    .collection('alarmPhilosophies')
    .updateOne({ ...station, version: 3 }, { $set: { policy: 'Policy B' } })
  assert.equal(
    await db.collection('alarmPhilosophies').countDocuments(station),
    3
  )
  await review('policy', { ...proposal, action: 'approve', version: 3 })
  await step(author, 'submit', 10, {}, 'CONFLICT')
  assert.equal(
    (await author('get', args)).staged.content.philosophy,
    proposal.policy
  )
  await step(author, 'save', 10, {
    content: {
      ...content,
      exceptions: 'Awaiting calibration',
      expiresAt: '2020-01-01T00:00:00Z',
    },
  })
  assert.deepEqual((await author('get', args)).missing, [
    'exceptions',
    'expiresAt',
  ])
  await step(author, 'submit', 11, {}, 'ACTION_NOT_ALLOWED')
  const readOnly = await login(await start(t, uri, true, true), 'north')
  assert.deepEqual((await readOnly.register('get', args)).allowed, [])
  await step(readOnly.register, 'save', 11, { content }, 'READ_ONLY')
  await grant('north', { editAlarmRegister: false })
  await step(author, 'save', 11, { content }, 'ACTION_NOT_ALLOWED')
  assert.deepEqual(await live(), before)
})

async function labAdminClient(base) {
  const { AdminApiClient } =
    await import('../mcp-json-scada-db/dist/jsonscada/admin-api.js')
  const saved = process.env
  let api
  try {
    process.env = {
      ...saved,
      JS_MCPJSDB_ADMIN_URL: base,
      JS_MCPJSDB_ADMIN_USERNAME: 'all',
      JS_MCPJSDB_ADMIN_PASSWORD: password,
    }
    api = new AdminApiClient()
  } finally {
    process.env = saved
  }
  return api
}

test('managed configuration protects edits and releases only an approved stage', async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  const grant = (name, rights) =>
    db.collection('roles').updateOne({ name }, { $set: rights })
  const user = async (username) =>
    (await db.collection('users').findOne({ username }))._id.toString()
  await grant('north', {
    editAlarmRegister: true,
    reportAlarmIssues: true,
    triageAlarmIssues: true,
    investigateAlarmIssues: true,
  })
  await grant('reviewer', {
    approveAlarmRegister: true,
    reviewAlarmIssues: true,
  })
  await grant('reporter', { stageAlarmRegister: true })
  await grant('all', { isAdmin: true, disableAlarms: true, enterNotes: true })
  const points = db.collection('realtimeData')
  await points.updateOne(
    { _id: 1 },
    { $set: { pointGeneration: 1, priority: 2, alarmState: 1 } }
  )
  const original = await points.findOne({ _id: 1 })
  const owners = db.collection('managedAlarmOwners')
  const {
    baseline,
    readiness,
  } = require('./app/services/managed-configuration')
  await owners.insertOne({
    _id: 1,
    group1: 'N01',
    mode: 'managed',
    generation: 1,
    epoch: 7,
    sequence: 0,
    baseline: baseline(original),
    deployers: [await user('reporter')],
  })
  const base = await start(t, uri, true, false, __dirname, true)
  const author = await login(base, 'north'),
    reviewer = await login(base, 'reviewer'),
    release = await login(base, 'reporter'),
    admin = await login(base, 'all')
  const status = () => release.managed('configuration', { point: 1 })
  const empty = {
    point: 1,
    epoch: 7,
    drift: [],
    quarantined: false,
    effective: [],
  }
  assert.deepEqual(await status(), empty)
  await admin.managed('configuration', { point: 1 }, 'FORBIDDEN')
  for (const [op, body] of [
    ['createTag', { _id: 1, tag: 'REUSE' }],
    ['updateTag', { _id: '1', priority: 7 }],
    ['deleteTag', { _id: 1 }],
    ['importProject', {}],
    ['pruneConfiguration', { confirm: true }],
    ['deleteProtocolConnection', { _id: 1, deleteTags: true }],
  ]) {
    await admin.post('/Invoke/auth/' + op, body, 'MANAGED_CONFIGURATION')
  }
  await assert.rejects(
    admin.graphql(
      'mutation {updateTagProperties(tagOrId:"OIL",properties:{alarmDisabled:true}){ok}}'
    ),
    /Managed alarm configuration is protected/
  )
  const write = await admin.post('/Invoke/', {
    ServiceId: 671,
    Body: {
      RequestHeader: { RequestHandle: 1, Timestamp: new Date() },
      NodesToWrite: [
        {
          NodeId: { Id: 1, IdType: 0, Namespace: 2 },
          AttributeId: 5,
          Value: { Type: 22, _Properties: { alarmDisabled: true } },
        },
      ],
    },
  })
  assert.deepEqual(write.Body.Results, [StatusCode.BadUserAccessDenied])
  if (process.env.MANAGED_MCP === '1') {
    const { registerTagTools } =
      await import('../mcp-json-scada-db/dist/tools/tags.js')
    const api = await labAdminClient(base)
    let edit
    registerTagTools(
      {
        registerTool(name, definition, fn) {
          if (name === 'update_tag')
            edit = (args) => fn(definition.inputSchema.parse(args))
        },
      },
      api
    )
    const denied = await edit({ tag: 'OIL', fields: { priority: 7 } })
    assert.ok(denied.isError)
    assert.match(
      denied.content[0].text,
      /Managed alarm configuration is protected/
    )
  }
  if (process.env.MANAGED_CLI === '1') {
    // Generate the CLI's actual mutation and variables. Keep its HTTPS-only
    // transport intact by using the fixture's authenticated loopback client.
    const operation = execFileSync(
      'python3',
      [
        '-B',
        '-c',
        `
import json
from argparse import Namespace
from jscli.shortcuts import prepare
class Capture:
    def graphql(self, endpoint, document, variables, operation):
        print(json.dumps(dict(query=document, variables=variables)))
        return dict(updateTagProperties=dict(ok=True))
op, rows, _ = prepare(Namespace(command="set-tag",shortcut_operation=None,input="sheet"),[dict(point="1",alarmDisabled=True)])
op.execute(Capture(),"/apollo",rows[0])
`,
      ],
      { cwd: path.resolve(__dirname, '../jscli'), encoding: 'utf8' }
    )
    await assert.rejects(
      admin.post('/apollo', JSON.parse(operation)),
      /Managed alarm configuration is protected/
    )
  }
  await checkExcel(t, uri)
  assert.deepEqual(await points.findOne({ _id: 1 }), original)
  assert.equal(await points.countDocuments({ _id: 96 }), 0)
  assert.equal(
    (
      await admin.graphql(
        'mutation {updateTagProperties(tagOrId:"NEW",properties:{alarmDisabled:true}){ok}}'
      )
    ).updateTagProperties.ok,
    true
  )
  const reason = 'Test release'
  const { issueId, ref } = await author.issue('report', {
    submissionKey: 'release',
    begin: '2026-12-14T00:00:00Z',
    end: '2026-12-15T00:00:00Z',
    occurrenceId: reference70821.toString(),
    category: 'repeat',
    note: reason,
  })
  const station = { group1: 'N01', reason }
  await author.register('policy', {
    ...station,
    action: 'submit',
    version: 0,
    policy: 'Policy A',
  })
  await reviewer.register('policy', {
    ...station,
    action: 'approve',
    version: 1,
  })
  const item = (await author.register('preview', station)).items.find(
    (row) => row.pointKey === 1
  )
  const { definitionId } = await author.register('import', { ...item, reason })
  const args = { ...station, definitionId }
  await author.register('save', {
    ...args,
    version: 1,
    content: {
      philosophyVersion: 2,
      cause: 'Heat',
      consequence: 'Trip',
      response: 'Inspect',
      seconds: 20,
      priority: 1,
      rationale: 'Risk',
      classification: 'Process',
      routing: 'A',
      testDays: 30,
      suppression: false,
      issueRef: ref,
      impact: 'Workload',
      test: 'Test',
      restoration: 'Restore',
    },
  })
  await author.register('submit', { ...args, version: 2 })
  await reviewer.register('approve', { ...args, version: 3 })
  const request = {
    point: 1,
    epoch: 7,
    definitionId,
    version: 4,
    previous: null,
    reason,
  }
  const activate = (extra = {}, err) =>
    release.managed('activate', { ...request, ...extra }, err)
  await activate({}, 'NOT_STAGED')
  await release.register('stage', { ...args, version: 4 })
  await activate({}, 'NOT_READY')
  const revisions = db.collection('alarmDefinitionRevisions')
  const binding = { definitionId: new ObjectId(definitionId), version: 4 }
  const approved = await revisions.findOne(binding)
  const digest = readiness(await owners.findOne({ _id: 1 }), approved)
  await owners.updateOne(
    { _id: 1 },
    { $set: { ready: { [definitionId]: digest } } }
  )
  // Even a coordinated rewrite of the approval and stage cannot reuse readiness.
  const heads = db.collection('alarmDefinitions')
  const both = { definitionId: binding.definitionId, version: { $in: [4, 5] } }
  for (const response of ['Unexpected edit', approved.content.response]) {
    await heads.updateOne(
      { _id: binding.definitionId },
      { $set: { 'content.response': response } }
    )
    await revisions.updateMany(both, { $set: { 'content.response': response } })
    if (response !== approved.content.response) await activate({}, 'NOT_READY')
  }
  await grant('reviewer', { stageAlarmRegister: true })
  await owners.updateOne(
    { _id: 1 },
    { $push: { deployers: await user('reviewer') } }
  )
  await reviewer.managed('activate', request, 'NOT_APPROVED')
  await grant('reporter', { stageAlarmRegister: false })
  await activate({}, 'FORBIDDEN')
  await grant('reporter', { stageAlarmRegister: true })
  await admin.managed('activate', request, 'FORBIDDEN')
  await activate({ priority: 0 }, 'INVALID_INPUT')
  await activate({ epoch: 8 }, 'STALE_OWNER')
  await activate({ previous: 1 }, 'STALE')
  let version = 1
  const transition = (actor, action, fields) =>
    actor.issue('transition', {
      issueId,
      version: version++,
      reason,
      action,
      ...fields,
    })
  await author.issue('assign', {
    issueId,
    version: version++,
    reason,
    owner: await user('north'),
    reviewer: await user('reviewer'),
    urgency: 'routine',
    dueAt: '2027-01-01T00:00:00Z',
  })
  await transition(author, 'start', { baseline: 'Inspection' })
  await transition(author, 'submit', {
    route: 'change',
    finding: 'Fault',
    criteria: 'Check',
  })
  await transition(reviewer, 'approve', { workRef: 'WO1' })
  await transition(author, 'complete', {
    result: 'Done',
    test: 'Bench',
    begin: '2025-01-01T00:00:00Z',
    end: '2025-01-08T00:00:00Z',
    reviewAt: '2025-01-09T00:00:00Z',
  })
  await transition(reviewer, 'close', {
    disposition: 'administrative',
    resolution: 'Retired',
  })
  assert.equal((await author.issue('get', { issueId })).status, 'closed')
  assert.deepEqual(await status(), empty)
  const actions = db.collection('managedAlarmActions')
  assert.equal(await actions.countDocuments({ action: 'activate' }), 0)
  await points.updateOne({ _id: 1 }, { $set: { priority: 7 } })
  await activate({}, 'CONFIG_DRIFT')
  assert.deepEqual((await status()).drift, ['priority'])
  assert.equal((await status()).quarantined, true)
  assert.equal(await actions.countDocuments({ action: 'drift' }), 1)
  await points.replaceOne({ _id: 1 }, original)
  await activate({}, 'CONFIG_DRIFT')
  assert.deepEqual(await status(), empty)
  const policies = db.collection('alarmPhilosophies')
  const superseded = await policies.insertOne({
    group1: 'N01',
    state: 'approved',
    version: 3,
    policy: 'Replacement',
  })
  await activate({}, 'STALE')
  await policies.deleteOne({ _id: superseded.insertedId })
  const [result, retry] = await Promise.all([activate(), activate()])
  assert.deepEqual(result, retry)
  assert.equal(await actions.countDocuments({ action: 'activate' }), 1)
  assert.equal(result.version, 4)
  assert.equal((await author.register('get', args)).head.effectiveVersion, null)
  await revisions.updateOne(binding, {
    $set: { 'content.response': 'Changed after approval' },
  })
  assert.deepEqual((await status()).drift, ['revision'])
  await revisions.replaceOne(binding, approved)
  assert.equal((await status()).quarantined, false)
  // A pinned release keeps its original evidence across the writer epoch.
  const plan = transferPlan(1)
  const transfer = require('./app/services/managed-transfer').fixture(db)
  await owners.updateOne({ _id: 1 }, { $set: plan.state })
  await transfer(plan.token, 'begin')
  await activate({}, 'STALE_OWNER')
  await transfer(plan.token, 'finish')
  assert.equal((await status()).epoch, 8)
  assert.deepEqual((await status()).drift, [])
  const notes = await admin.graphql(
    'mutation {updateTagProperties(tagOrId:"OIL",properties:{notes:"Inspection"}){ok matchedCount}}'
  )
  assert.equal(notes.updateTagProperties.matchedCount, 1)
  await points.updateOne({ _id: 1 }, { $set: { value: 0, alarmed: false } })
  assert.deepEqual((await status()).drift, [])
  await points.deleteOne({ _id: 1 })
  assert.deepEqual((await status()).drift, ['missing'])
  await points.insertOne({ ...original, pointGeneration: 2, tag: 'NEW_AUTO' })
  const changed = await status()
  assert.deepEqual(changed.drift, ['tag', 'pointGeneration'])
  assert.deepEqual(changed.effective, [
    { definitionId, version: 4, sequence: result.sequence },
  ])
  await activate({ epoch: 8 }, 'CONFIG_DRIFT')
  await grant('reporter', { group1List: ['S02'] })
  await release.managed('configuration', { point: 1 }, 'STALE_OWNER')
})

async function checkExcel(t, uri) {
  const cwd = path.resolve(__dirname, '../config_server_for_excel')
  const dir = mkdtempSync(path.join(os.tmpdir(), 'alarm-excel-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = path.join(dir, 'test.json')
  writeFileSync(
    config,
    JSON.stringify({
      mongoConnectionString: uri,
      mongoDatabaseName: 'alarm_test',
    })
  )
  const socket = createServer().listen(0, host)
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const server = spawn(process.execPath, ['index.js'], {
    cwd,
    env: {
      PATH: process.env.PATH,
      JS_CONFIG_FILE: config,
      NODE_ENV: 'test',
      JS_ALARM_MANAGED_TEST: 'true',
      JS_CSEXCEL_IP_BIND: host,
      JS_CSEXCEL_HTTP_PORT: String(port),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  t.after(() => server.kill())
  const url = 'http://' + host + ':' + port + '/excel/realtimeData'
  for (let i = 0; i < 100; i++) {
    if ((await fetch(url + '.json').catch(() => null))?.ok) break
    assert.equal(server.exitCode, null)
    await delay(100)
  }
  for (const tag of ['RENAME', '']) {
    const response = await fetch(url + 'Update', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify([
        { _id: 96, tag: 'UNRELATED' },
        { _id: '1', tag },
      ]),
    })
    assert.equal(response.status, 409)
  }
}

// A copy of Phase G's private occurrence shape with a separate ownership
// manifest. Nothing here designates a live point for transfer.
function managedRow(n, point = 41) {
  const group1 = point === 42 ? 'S02' : 'N01'
  const id = '0000000000000000000000' + point
  const occurrence = id + '/1/' + n
  return {
    _id: occurrence,
    epoch: 7,
    version: 1,
    group1,
    tag: 'TEST-' + point,
    position: group1 + '-desk',
    response: 'Inspect the test contact.',
    active: n % 2 === 0,
    acknowledged: false,
    raised: {
      point,
      generation: 1,
      qualifier: n,
      sequence: n,
      at: Date.now(),
      occurrence,
      rule: { id, revision: 3, priority: 1, policy: 2 },
    },
  }
}
async function managedSeed(db) {
  await db.collection('managedAlarmOwners').insertMany(
    [41, 42, 43].map((_id) => ({
      _id,
      group1: _id === 42 ? 'S02' : 'N01',
      generation: 1,
      epoch: 7,
      sequence: 0,
      mode: 'managed',
    }))
  )
  await db
    .collection('managedAlarmOccurrences')
    .insertMany([
      managedRow(1),
      managedRow(2),
      managedRow(3, 42),
      managedRow(4, 43),
    ])
}
const target = (r) => ({ id: r._id, version: r.version, epoch: r.epoch })
test('managed acknowledgement laboratory', async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  await managedSeed(db)
  const base = await start(t, uri, false, false, __dirname, true)
  const north = await login(base, 'north')
  const all = await login(base, 'all')
  const observer = await login(base, 'reporter')
  const rows = db.collection('managedAlarmOccurrences')
  const owners = db.collection('managedAlarmOwners')
  const snapshots = db.collection('managedAlarmSnapshots')
  const audit = db.collection('managedAlarmActions')
  const live = () =>
    Promise.all(
      [
        'realtimeData',
        'alarmsData',
        'soeData',
        'commandsQueue',
        'alarmIssues',
      ].map((n) => db.collection(n).find().sort({ _id: 1 }).toArray())
    )
  const before = await live()
  const one = target(managedRow(1)),
    two = target(managedRow(2)),
    south = target(managedRow(3, 42)),
    four = target(managedRow(4, 43))
  const freeze = async (...targets) => ({
    snapshot: (await north.managed('prepare', { targets })).snapshot,
  })
  // A limited page must not hide the total, mix stations, or count
  // returned and acknowledged rows as an outstanding demand.
  const extra = Array.from({length:103},(_,i) => {
    const row = managedRow(100+i)
    row.raised.rule.priority = 2
    row.position = 'Second desk'
    row.acknowledged = i < 2
    return row
  })
  await rows.insertMany(extra)
  const overview = await observer.managed('overview')
  assert.equal(overview.items.length,100)
  assert.equal(overview.limited,true)
  assert.equal(overview.items[0].priority,1)
  assert.deepEqual(overview.summary,[
    {position:'N01-desk',priority:1,active:2,returned:1,acknowledged:0},
    {position:'Second desk',priority:2,active:51,returned:50,acknowledged:1}
  ])
  assert.ok(overview.items.every(row=>row.group1==='N01'))
  await rows.deleteMany({position:'Second desk'})
  const list = await north.managed('list')
  assert.equal(list.items.length, 3)
  assert.ok(list.items.every((r) => r.group1 === 'N01' && r.response))
  const gql = await north.graphql(
    '{managedAlarms{items{id group1 version epoch response priority position} limited}}'
  )
  assert.deepEqual(
    gql.managedAlarms.items.map((r) => r.id),
    list.items.map((r) => r.id)
  )
  await observer.managed('prepare', { targets: [one] }, 'FORBIDDEN')
  await north.managed(
    'prepare',
    { targets: [one, south] },
    'UNAVAILABLE_TARGET'
  )
  for (const bad of [
    null,
    '',
    one.id + 'x',
    one.id + '/1',
    one.id.replace('/1/', '/0/'),
    { id: 1 },
  ]) {
    await north.managed(
      'prepare',
      { targets: [{ ...one, id: bad }] },
      'INVALID_INPUT'
    )
  }
  await north.managed('prepare', { targets: [one, one] }, 'INVALID_INPUT')
  await north.managed('prepare', { targets: [] }, 'INVALID_INPUT')
  await north.managed(
    'prepare',
    {
      targets: Array.from({ length: 101 }, (_, i) => target(managedRow(i + 1))),
    },
    'INVALID_INPUT'
  )
  await north.managed('ack', { snapshot: one.id }, 'INVALID_INPUT')
  await north.managed('prepare', { targets: [{ ...one, version: 2 }] }, 'STALE')
  const expiring = await freeze(one)
  await snapshots.updateOne(
    { _id: expiring.snapshot },
    { $set: { expiresAt: new Date(Date.now() - 100) } }
  )
  await north.managed('ack', expiring, 'EXPIRED')
  const transfer = await freeze(one, four)
  await owners.updateOne({ _id: 43 }, { $inc: { epoch: 1 } })
  await north.managed('ack', transfer, 'STALE_OWNER')
  assert.equal((await owners.findOne({ _id: 41 })).sequence, 0)
  assert.equal((await rows.findOne({ _id: one.id })).acknowledged, false)
  const stale = await freeze(one, two)
  await rows.updateOne({ _id: two.id }, { $inc: { version: 1 } })
  await north.managed('ack', stale, 'STALE')
  two.version++
  const frozen = await freeze(one, two)
  await north.managed('ack', { ...frozen, targets: [four] }, 'INVALID_INPUT')
  await all.managed('ack', frozen, 'UNKNOWN_SNAPSHOT')
  const nextLogin = await login(base, 'north')
  await nextLogin.managed('ack', frozen, 'UNKNOWN_SNAPSHOT')
  await rows.insertOne(managedRow(5))
  const replies = await Promise.all([
    north.managed('ack', frozen),
    north
      .graphql(
        'mutation { ackManagedAlarms(snapshot:"' +
          frozen.snapshot +
          '"){ count snapshot at }}'
      )
      .then((r) => r.ackManagedAlarms),
  ])
  assert.deepEqual(replies[0], replies[1])
  assert.equal(replies[0].count, 2)
  assert.equal(await audit.countDocuments(), 1)
  assert.equal((await owners.findOne({ _id: 41 })).sequence, 1)
  assert.equal((await rows.findOne({ _id: one.id })).active, false)
  assert.equal((await rows.findOne({ _id: two.id })).active, true)
  assert.equal(
    (await rows.findOne({ _id: managedRow(5)._id })).acknowledged,
    false
  )
  assert.equal((await rows.findOne({ _id: south.id })).acknowledged, false)
  const prepared = await north.graphql(
    'mutation {prepareManagedAck(targets:[{id:"' +
      managedRow(5)._id +
      '",epoch:7,version:1}]){snapshot count expiresAt}}'
  )
  const last = { snapshot: prepared.prepareManagedAck.snapshot }
  await db
    .collection('roles')
    .updateOne({ name: 'north' }, { $set: { ackAlarms: false } })
  await north.managed('ack', last, 'FORBIDDEN')
  await db
    .collection('roles')
    .updateOne(
      { name: 'north' },
      { $set: { ackAlarms: true, group1List: ['S02'] } }
    )
  await north.managed('ack', last, 'UNAVAILABLE_TARGET')
  await north.managed('ack', frozen, 'FORBIDDEN')
  if (process.env.MANAGED_MCP === '1') {
    const { registerManagedAlarmTools } =
      await import('../mcp-json-scada-db/dist/tools/operator.js')
    const { isConfidentialCollection } =
      await import('../mcp-json-scada-db/dist/tools/util.js')
    for (const coll of [rows, owners, snapshots, audit, db.collection('managedAlarmAudio'), db.collection('managedAlarmControls')])
      assert.ok(isConfidentialCollection(coll.collectionName))
    const api = await labAdminClient(base)
    let invoke
    registerManagedAlarmTools(
      {
        registerTool(name, definition, fn) {
          assert.equal(name, 'managed_alarm_test')
          invoke = (args) => fn(definition.inputSchema.parse(args))
        },
      },
      api
    )
    const call = async (args) => {
      const result = await invoke(args)
      assert.ok(!result.isError, result.content[0].text)
      return JSON.parse(result.content[0].text)
    }
    assert.ok((await invoke({ action: 'ack', targets: [south] })).isError)
    assert.ok(
      (await call({ action: 'list' })).items.some((r) => r.id === south.id)
    )
    const { snapshot } = await call({ action: 'prepare', targets: [south] })
    const result = await call({ action: 'ack', snapshot })
    assert.equal(result.count, 1)
    assert.deepEqual(await call({ action: 'ack', snapshot }), result)
    assert.equal(await audit.countDocuments(), 2)
  }
  assert.deepEqual(await live(), before)
})

if (process.env.ALARM_MANAGED_BENCH === '1')
  test('managed processor isolation benchmark', async (t) => {
    const { db, uri } = await replica(t)
    await seed(db)
    const base = await start(t, uri, false, false, __dirname, true)
    const actor = await login(base, 'all')
    const rows = db.collection('managedAlarmOccurrences')
    const owners = db.collection('managedAlarmOwners')
    const transferLoad = process.env.ALARM_TRANSFER_BENCH === '1'
    const configLoad = transferLoad || process.env.ALARM_CONFIG_BENCH === '1'
    const controlLoad = configLoad || process.env.ALARM_CONTROL_BENCH === '1'
    if (configLoad) {
      const { baseline } = require('./app/services/managed-configuration')
      const source = {
        _id: 41,
        tag: 'LAB-CONTROL',
        type: 'digital',
        group1: 'N01',
        pointGeneration: 1,
        priority: 1,
      }
      await db
        .collection('roles')
        .updateOne({ name: 'all' }, { $set: { editAlarmRegister: true } })
      await db.collection('realtimeData').insertOne(source)
      await owners.insertOne({
        _id: 41,
        group1: 'N01',
        epoch: 7,
        generation: 1,
        mode: 'managed',
        sequence: 0,
        baseline: baseline(source),
      })
    }
    const audioLoad = controlLoad || process.env.ALARM_AUDIO_BENCH === '1'
    if (controlLoad) {
      // Exercise control traffic on an independent private definition.
      if (!configLoad)
        await db.collection('managedAlarmOwners').insertOne({
          _id: 41,
          group1: 'N01',
          epoch: 7,
          generation: 1,
          mode: 'managed',
          sequence: 0,
        })
      const id = await controlFixture(db)
      await db
        .collection('managedAlarmControls')
        .updateOne({ _id: id }, { $set: { 'policy.budgetMinutes': 100 } })
    }
    if (audioLoad) {
      await db.collection('managedAlarmAudio').insertOne({
        _id: 'lab',
        group1: 'LAB',
        position: 'LAB-1',
        output: 'browser',
        revision: 1,
      })
      await db.collection('realtimeData').replaceOne(
        { _id: -1 },
        {
          _id: -1,
          tag: 'BEEP',
          value: 1,
          beepType: 1,
          beepGroup1List: ['LAB'],
          audioGenerations: [{ group1: 'LAB', generation: 1, beepType: 1 }],
        },
        { upsert: true }
      )
    }
    const { run } = require('../benchmark/alarm-shadow')
    let watermark
    await run(async (store, lang, pair, durationMs) => {
      // Import only completed private projections from the real Phase G
      // engine. Sequences restart in a fresh store for each implementation.
      if (pair === 0) {
        watermark = 0
        await rows.deleteMany({})
        await owners.replaceOne(
          { _id: 1 },
          {
            _id: 1,
            mode: 'managed',
            generation: 1,
            group1: 'LAB',
            epoch: 1,
            sequence: 0,
          },
          { upsert: true }
        )
      }
      const since = performance.now()
      if (transferLoad) {
        const handoff = require('./app/services/managed-transfer').fixture(db)
        const point = (lang === 'go' ? 50 : 60) + pair
        const { token, state, capture } = transferPlan(point)
        await owners.insertOne({
          _id: point,
          group1: 'N01',
          generation: 1,
          mode: 'managed',
          epoch: 7,
          sequence: 0,
          ...state,
        })
        const row = managedRow(2, point)
        row.acknowledged = true
        await rows.insertOne(row)
        const at = new Date()
        await handoff(token, 'enqueue', {
          kind: 'schedule',
          id: row._id,
          offset: 1,
          at,
        })
        await handoff(token, 'begin')
        await handoff(capture, 'buffer', {
          kind: 'expire',
          id: row._id,
          offset: 2,
          at,
          timer: 1,
        })
        const result = await handoff(token, 'finish')
        assert.equal(result.applied, 2)
        assert.equal(result.replayed, 1)
        assert.equal((await rows.findOne({ _id: row._id })).active, false)
      }
      let count = 0,
        changes = 0,
        inspections = 0,
        silences = 0
      do {
        const completed = await store
          .collection('occurrences')
          .find({ active: false, 'raised.sequence': { $gt: watermark } })
          .sort({ 'raised.sequence': -1 })
          .limit(20)
          .toArray()
        if (completed.length) {
          await rows.bulkWrite(
            completed.map((r) => ({
              updateOne: {
                filter: { _id: r._id },
                upsert: true,
                update: {
                  $setOnInsert: {
                    ...r,
                    tag: 'CONTACT',
                    group1: 'LAB',
                    position: 'LAB-1',
                    response: 'Inspect contact',
                    epoch: 1,
                    version: 1,
                  },
                },
              },
            }))
          )
          watermark = completed[0].raised.sequence
          const { items, audio, controls } = await actor.managed(
            audioLoad ? 'overview' : 'list'
          )
          if (configLoad) {
            const inspection = await actor.managed('configuration', {
              point: 41,
            })
            assert.equal(inspection.quarantined, false)
            inspections++
          }
          if (controlLoad) {
            const [{ id, epoch, version }] = controls
            const target = { id, epoch, version, reason: 'Lab check' }
            const held = await actor.managed('control', {
              ...target,
              action: 'shelve',
              minutes: 1,
            })
            assert.ok(held.shelf)
            const released = await actor.managed('control', {
              ...target,
              version: held.version,
              action: 'unshelve',
            })
            assert.equal(released.shelf, null)
            changes += 2
          }
          if (audioLoad) {
            const [{ route, generation, point }] = audio
            assert.equal(point.value, 1)
            const receipt = await actor.managed('silence', {
              route,
              generation,
            })
            assert.equal(receipt.generation, generation)
            silences++
          }
          const targets = items
            .filter((r) => !r.acknowledged)
            .map(({ id, version, epoch }) => ({ id, version, epoch }))
          if (targets.length) {
            const { snapshot } = await actor.managed('prepare', { targets })
            const receipt = await actor.managed('ack', { snapshot })
            assert.equal(receipt.count, targets.length)
            count += receipt.count
          }
        }
        await delay(1000)
      } while (performance.now() - since < durationMs - 250)
      assert.ok(count > 0, lang + ' did not exercise the managed action path')
      if (audioLoad) assert.ok(silences > 0)
      if (controlLoad) assert.ok(changes > 0)
      if (configLoad) assert.ok(inspections > 0)
      return {
        managedAcks: count,
        ...(transferLoad ? { transfers: 1 } : {}),
        ...(configLoad ? { inspections } : {}),
        ...(audioLoad ? { silences } : {}),
        ...(controlLoad ? { controlActions: changes } : {}),
      }
    })
  })

async function audioFixture(db) {
  await db.collection('managedAlarmAudio').insertMany([
    {
      _id: 'north',
      group1: 'N01',
      position: 'N01-desk',
      output: 'browser',
      revision: 1,
    },
    {
      _id: 'backup',
      group1: 'N01',
      position: 'Backup',
      output: 'speaker',
      revision: 1,
    },
    {
      _id: 'south',
      group1: 'S02',
      position: 'S02-desk',
      output: 'browser',
      revision: 1,
    },
  ])
  await db.collection('realtimeData').replaceOne(
    { _id: -1 },
    {
      _id: -1,
      tag: 'BEEP',
      value: 1,
      beepType: 2,
      beepGroup1List: ['N01', 'S02'],
      audioGenerations: [
        { group1: 'N01', generation: 1, beepType: 1 },
        { group1: 'S02', generation: 1, beepType: 2 },
      ],
    },
    { upsert: true }
  )
  await db
    .collection('managedAlarmOccurrences')
    .updateOne(
      { _id: managedRow(2)._id },
      { $set: { 'raised.rule.priority': 0 } }
    )
}

test('position audio workstation recovers without changing operator state', {
  skip: process.platform !== 'linux' || !require('node:fs').existsSync('/usr/bin/aplay'),
}, async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  await managedSeed(db)
  await audioFixture(db)
  const origin = await start(t, uri, false, false, __dirname, true)
  const user = await login(origin, 'north')
  const snapshot = () => Promise.all(
    ['managedAlarmActions', 'managedAlarmOccurrences', 'managedAlarmControls', 'realtimeData']
      .map(name => db.collection(name).find().sort({ _id: 1 }).toArray())
  )
  const before = await snapshot()
  const { audio } = await user.managed('audio')
  assert.deepEqual(audio.map(d => d.route).sort(), ['backup', 'north'])
  const dir = mkdtempSync(path.join(os.tmpdir(), 'position-audio-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'desk.json')
  const launch = async (device) => {
    if (device) writeFileSync(file, JSON.stringify({
      origin, route: 'backup', position: 'Backup', group1: 'N01', device,
    }))
    const child = spawn(process.execPath, [require.resolve('../alarm_beep/position-speaker'), file], {
      env: { JS_POSITION_TOKEN: user.cookie().split('=')[1] },
    })
    t.after(() => child.kill('SIGKILL'))
    const statuses = []
    child.stdout.on('data', chunk => statuses.push(...chunk.toString().trim().split('\n').map(line => JSON.parse(line).status)))
    return {
      async expect(status) {
        for (let i = 0; i < 70; i++) {
          if (statuses.at(-1) === status) return
          await delay(100)
        }
        assert.fail('Expected ' + status + ', got ' + statuses.join(','))
      },
      async stop() {
        const exit = once(child, 'exit')
        child.kill('SIGTERM')
        assert.equal((await exit)[0], 0)
      },
    }
  }
  const broken = await launch('nonexistent-l4-device')
  await broken.expect('PLAYER_FAILED')
  await broken.stop()
  const first = await launch('null')
  await first.expect('PLAYED')
  const routes = db.collection('managedAlarmAudio')
  await routes.updateOne({ _id: 'backup' }, { $set: { position: 'Moved' } })
  await first.expect('ROUTE_UNAVAILABLE')
  await routes.updateOne({ _id: 'backup' }, { $set: { position: 'Backup' } })
  await first.expect('PLAYED')
  await first.stop()
  const next = await launch()
  await next.expect('PLAYED')
  assert.deepEqual(await snapshot(), before)
  const { route, generation } = audio.find(d => d.route === 'backup')
  await user.managed('silence', { route, generation })
  await next.expect('QUIET')
  await db.collection('realtimeData').updateOne({ _id: -1 }, {
    $inc: { 'audioGenerations.0.generation': 1 },
  })
  await next.expect('PLAYED')
  await next.stop()
})

test('position audio fences legacy and managed generations', async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  await managedSeed(db)
  await audioFixture(db)
  const base = await start(t, uri, false, false, __dirname, true)
  const { managed } = await login(base, 'north')
  const observer = await login(base, 'reporter')
  const all = await login(base, 'all')
  const state = async () =>
    Object.fromEntries(
      (await managed('overview')).audio.map((d) => [d.route, d])
    )
  const select = ({ route, generation }) => ({ route, generation })
  const beep = db.collection('realtimeData')
  const rows = db.collection('managedAlarmOccurrences')
  const snapshot = async () =>
    Promise.all(
      [
        beep,
        rows,
        db.collection('alarmsData'),
        db.collection('managedAlarmOwners'),
      ].map((c) => c.find().sort({ _id: 1 }).toArray())
    )
  const before = await snapshot()
  const { north, backup } = await state()
  assert.deepEqual(Object.keys(await state()).sort(), ['backup', 'north'])
  assert.equal(north.point.beepType, 2)
  assert.equal(backup.point.beepType, 1)
  const south = (await all.managed('overview')).audio.find(
    (d) => d.route === 'south'
  )
  await managed('silence', select(south), 'STALE')
  await observer.managed('silence', select(north), 'FORBIDDEN')
  const { positionSpeaker } = require('../alarm_beep/position-speaker')
  const calls = []
  const speaker = positionSpeaker('backup', 'null', async (...args) =>
    calls.push(args)
  )
  assert.equal(await speaker(north), false)
  assert.equal(await positionSpeaker('north')(north), false)
  assert.equal(await speaker(backup), true)
  assert.match(calls[0][1].at(-1), /noncritical.wav$/)
  if (
    process.platform === 'linux' &&
    require('node:fs').existsSync('/usr/bin/aplay')
  )
    assert.equal(await positionSpeaker('backup')(backup), true)
  const replies = await Promise.all(
    [1, 2].map(() => managed('silence', select(north)))
  )
  assert.deepEqual(replies[0], replies[1])
  assert.equal(
    await db
      .collection('managedAlarmActions')
      .countDocuments({ action: 'silence' }),
    1
  )
  assert.deepEqual(await snapshot(), before)
  assert.equal((await state()).north.point.value, 0)
  assert.deepEqual((await state()).backup, backup)
  assert.deepEqual(
    (await all.managed('overview')).audio.find((d) => d.route === 'south'),
    south
  )
  // Removing one muted member must not replay the rest.
  await rows.updateOne(
    { _id: managedRow(2)._id },
    { $set: { acknowledged: true } }
  )
  assert.equal((await state()).north.point.value, 0)
  await rows.insertOne(managedRow(5))
  const arrival = (await state()).north
  assert.equal(arrival.point.beepType, 1)
  await managed('silence', select(north))
  assert.deepEqual((await state()).north, arrival)
  await rows.updateOne(
    { _id: managedRow(5)._id },
    { $set: { audioGeneration: 2, 'raised.rule.priority': 0 } }
  )
  await managed('silence', select(arrival), 'STALE')
  assert.equal((await state()).north.point.beepType, 2)
  await managed('silence', select((await state()).north))
  await managed('silence', select(backup))
  assert.equal(await speaker((await state()).backup), false)
  await beep.updateOne(
    { _id: -1 },
    { $inc: { 'audioGenerations.0.generation': 1 } }
  )
  assert.equal((await state()).north.point.beepType, 1)
  assert.equal((await state()).backup.point.beepType, 1)
  const pending = select((await state()).north)
  await db
    .collection('roles')
    .updateOne({ name: 'north' }, { $set: { group1List: ['S02'] } })
  await managed('silence', pending, 'STALE')
  await managed('silence', select(north), 'STALE')
  await db
    .collection('roles')
    .updateOne({ name: 'north' }, { $set: { group1List: ['N01'] } })
  await beep.updateOne({ _id: -1 }, { $unset: { audioGenerations: '' } })
  assert.equal((await managed('overview')).audioUnavailable, true)
  await managed('silence', pending, 'AUDIO_UNAVAILABLE')
})

async function controlFixture(db) {
  const row = managedRow(1)
  const user = async (username) =>
    String((await db.collection('users').findOne({ username }))._id)
  const control = {
    _id: row.raised.rule.id,
    group1: row.group1,
    tag: row.tag,
    position: row.position,
    point: 41,
    generation: 1,
    revision: 3,
    version: 1,
    epoch: 7,
    mode: 'off',
    policy: {
      approved: true,
      revision: 3,
      shelvable: true,
      maxMinutes: 15,
      budgetMinutes: 20,
      maintainable: true,
      reviewMinutes: 60,
      sampleAgeMs: 60000,
      operators: [await user('north'), await user('all')],
      maintainers: [await user('reviewer')],
    },
  }
  await db.collection('managedAlarmControls').insertOne(control)
  return control._id
}

function transferPlan(point) {
  const id = new ObjectId().toString()
  const token = {
    point,
    id,
    group1: 'N01',
    epoch: 7,
    generation: 1,
    writer: 'legacy',
  }
  const state = {
    writer: token.writer,
    writerInventory: ['legacy', 'engine', 'capture'].map((name) => ({
      name,
      build: 'h6-fixture-v1',
      capability: 'alarm-ownership-v1',
    })),
    applied: 0,
    accepted: 0,
    cutover: {
      id,
      from: token.writer,
      to: 'engine',
      capture: 'capture',
      epoch: 7,
      approved: true,
    },
  }
  return {
    token,
    state,
    capture: { ...token, writer: 'capture' },
    next: { ...token, writer: 'engine', epoch: 8 },
  }
}

test('managed transfer drains, fences, recovers and preserves operator obligations', async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  await managedSeed(db)
  await audioFixture(db)
  const id = await controlFixture(db)
  const { fixture } = require('./app/services/managed-transfer')
  assert.throws(() => fixture(db.client.db('other')), /LAB_ONLY/)
  const run = fixture(db)
  const { token, state, next, capture } = transferPlan(41)
  const owners = db.collection('managedAlarmOwners')
  const rows = db.collection('managedAlarmOccurrences')
  const controls = db.collection('managedAlarmControls')
  const actions = db.collection('managedAlarmActions')
  const live = () =>
    Promise.all(
      [
        'realtimeData',
        'alarmsData',
        'soeData',
        'commandsQueue',
        'alarmIssues',
      ].map((name) => db.collection(name).find().sort({ _id: 1 }).toArray())
    )
  const before = await live()
  const other = await owners.findOne({ _id: 42 })
  await owners.updateOne({ _id: 41 }, { $set: state })
  await assert.rejects(run({ ...token, group1: 'S02' }, 'begin'), /STALE_OWNER/)
  await assert.rejects(run({ ...token, generation: 2 }, 'begin'), /STALE_OWNER/)
  await assert.rejects(
    run({ ...token, id: new ObjectId().toString() }, 'begin'),
    /NOT_APPROVED/
  )
  await owners.updateOne({ _id: 41 }, { $unset: { writerInventory: 1 } })
  await assert.rejects(run(token, 'begin'), /INCOMPATIBLE_WRITER/)
  await owners.updateOne({ _id: 41 }, { $set: { writerInventory: state.writerInventory } })
  await assert.rejects(run(token, 'finish'), /NO_BARRIER/)
  const closed = { ...managedRow(15), acknowledged: true }
  await rows.insertOne(closed)
  const base = await start(t, uri, false, false, __dirname, true)
  const { managed } = await login(base, 'north')
  const view = () => managed('overview')
  const ack = async (row) => ({
    snapshot: (await managed('prepare', { targets: [target(row)] })).snapshot,
  })
  const active = managedRow(8)
  const returning = managedRow(10)
  await rows.insertMany([active, returning])
  const pre = await ack(active)
  const stale = await ack(managedRow(1))
  const control = {
    id,
    epoch: 7,
    version: 1,
    action: 'shelve',
    reason: 'Field work',
    minutes: 10,
  }
  const shelf = await managed('control', control)
  const pending = managedRow(12)
  await controls.updateOne(
    { _id: id },
    {
      $set: {
        pending,
        sample: {
          occurrence: pending._id,
          active: true,
          at: new Date(),
          quality: 'good',
        },
      },
    }
  )
  const snapshot = await view()
  const desk = (overview) => overview.audio.find((r) => r.route === 'north')
  const silence = { route: 'north', generation: desk(snapshot).generation }
  await managed('silence', silence)
  assert.equal(desk(await view()).point.value, 0)
  const due = new Date(Date.now() + 60000)
  const schedule = {
    kind: 'schedule',
    offset: 1,
    id: managedRow(2)._id,
    at: due,
  }
  const accepted = await run(token, 'enqueue', schedule)
  assert.deepEqual(await run(token, 'enqueue', schedule), accepted)
  await assert.rejects(
    run(token, 'enqueue', { ...schedule, id: active._id }),
    /INPUT_CONFLICT/
  )
  await assert.rejects(
    run(token, 'enqueue', { ...schedule, offset: 3 }),
    /INPUT_GAP/
  )
  await run(token, 'enqueue', {
    kind: 'return',
    offset: 2,
    id: returning._id,
    at: new Date(),
  })
  await assert.rejects(run(next, 'flush'), /STALE_OWNER/)
  const barrier = await run(token, 'begin')
  assert.equal(barrier.boundary, 2)
  assert.equal(barrier.timers, 1)
  assert.equal((await rows.findOne({ _id: returning._id })).active, false)
  await assert.rejects(run(token, 'flush'), /FENCED/)
  await assert.rejects(
    run(token, 'enqueue', { ...schedule, offset: 3 }),
    /FENCED/
  )
  const ackResult = await managed('ack', pre)
  const current = await rows.findOne({ _id: active._id })
  assert.equal(current.acknowledged, true)
  const unshelve = {
    ...control,
    action: 'unshelve',
    version: (await view()).controls[0].version,
  }
  delete unshelve.minutes
  const during = await ack(await rows.findOne({ _id: returning._id }))
  const late = managedRow(14)
  late.epoch = 8
  late.raised.rule.id = new ObjectId().toString()
  late._id = late.raised.occurrence = late.raised.rule.id + '/1/14'
  await assert.rejects(
    run(token, 'buffer', { kind: 'raise', offset: 3, row: late }),
    /FENCED/
  )
  await run(capture, 'buffer', { kind: 'raise', offset: 3, row: late })
  // A fresh connection only has the durable checkpoint. Abort a partial
  // migration after updating rows, then prove those changes rolled back.
  const client = await MongoClient.connect(uri)
  t.after(() => client.close())
  const resume = fixture(client.db())
  assert.deepEqual(await resume(token, 'begin'), barrier)
  const checkpoint = await owners.findOne({ _id: 41 })
  for (const index of [0, 1, 2]) {
    await owners.updateOne({ _id: 41 }, {
      $set: { ['writerInventory.' + index + '.capability']: 'legacy' },
    })
    await assert.rejects(resume(token, 'finish'), /INCOMPATIBLE_WRITER/)
    assert.equal((await owners.findOne({ _id: 41 })).epoch, 7)
    await owners.updateOne({ _id: 41 }, { $set: { writerInventory: state.writerInventory } })
  }
  await owners.updateOne({ _id: 41 }, { $set: { 'cutover.to': 'other' } })
  await assert.rejects(resume(token, 'finish'), /STALE_OWNER/)
  await owners.updateOne({ _id: 41 }, { $set: { cutover: checkpoint.cutover } })
  await owners.updateOne({ _id: 41 }, { $set: { queue: [] } })
  await assert.rejects(resume(token, 'finish'), /INPUT_GAP/)
  await owners.updateOne({ _id: 41 }, { $set: { queue: checkpoint.queue } })
  await controls.updateOne({ _id: id }, { $set: { epoch: 6 } })
  await assert.rejects(resume(token, 'finish'), /STALE_OWNER/)
  assert.equal((await rows.findOne({ _id: active._id })).epoch, 7)
  assert.equal(await rows.countDocuments({ _id: late._id }), 0)
  assert.equal((await owners.findOne({ _id: 41 })).queue.length, 1)
  await controls.updateOne({ _id: id }, { $set: { epoch: 7 } })
  const [receipt, retry] = await Promise.all([
    resume(token, 'finish'),
    run(token, 'finish'),
  ])
  assert.deepEqual(receipt, retry)
  assert.equal(receipt.boundary, 2)
  assert.equal(receipt.applied, 3)
  assert.equal(receipt.currentEpoch, 8)
  assert.equal(receipt.replayed, 1)
  assert.equal(await actions.countDocuments({ action: 'finish' }), 1)
  assert.equal((await owners.findOne({ _id: 41 })).queue.length, 0)
  assert.equal(await rows.countDocuments({ _id: late._id }), 1)
  assert.deepEqual(await managed('ack', pre), ackResult)
  await managed('ack', stale, 'STALE')
  await managed('ack', during, 'STALE')
  await managed('control', unshelve, 'STALE')
  await assert.rejects(run(token, 'flush'), /STALE_OWNER/)
  await assert.rejects(
    run(capture, 'buffer', { ...schedule, offset: 4 }),
    /STALE_OWNER/
  )
  const after = await view()
  assert.equal(desk(after).point.value, 1)
  assert.equal(desk(after).point.beepType, 1)
  assert.deepEqual(after.controls[0].shelf, shelf.shelf)
  assert.equal(after.controls[0].pending, true)
  assert.equal(after.controls[0].epoch, 8)
  assert.equal((await controls.findOne({ _id: id })).pending.epoch, 8)
  for (const r of [managedRow(1), managedRow(2), active, returning, late]) {
    const item = after.items.find((row) => row.id === r._id)
    assert.equal(item.epoch, 8)
    assert.equal(item.acknowledged, r === active)
    assert.equal(item.active, r !== returning && r.active)
  }
  assert.equal(
    (await rows.findOne({ _id: active._id })).ackUser,
    current.ackUser
  )
  assert.deepEqual((await owners.findOne({ _id: 41 })).timers, [
    { id: schedule.id, due, offset: 1 },
  ])
  await run(next, 'enqueue', {
    kind: 'expire',
    offset: 4,
    timer: 1,
    id: schedule.id,
    at: due,
  })
  await run(next, 'flush')
  const timed = await rows.findOne({ _id: schedule.id })
  assert.equal(timed.active, false)
  assert.equal(timed.acknowledged, false)
  assert.deepEqual(timed.returnedAt, due)
  assert.equal((await owners.findOne({ _id: 41 })).timers.length, 0)
  await managed('ack', await ack(late))
  assert.equal(desk(await view()).point.value, 0)
  await managed('control', {
    ...unshelve,
    epoch: 8,
    version: after.controls[0].version,
  })
  assert.equal((await rows.findOne({ _id: pending._id })).epoch, 8)
  assert.deepEqual(await rows.findOne({ _id: closed._id }), closed)
  assert.deepEqual(await owners.findOne({ _id: 42 }), other)
  assert.deepEqual(await live(), before)
})

test('managed transfer serializes racing admission and rejects stale timer expiry', async (t) => {
  const { db } = await replica(t)
  const run = require('./app/services/managed-transfer').fixture(db)
  const { state, token, capture, next } = transferPlan(41)
  const owners = db.collection('managedAlarmOwners')
  const rows = db.collection('managedAlarmOccurrences')
  const row = managedRow(2)
  await rows.insertOne(row)
  await owners.insertOne({
    _id: 41,
    mode: 'managed',
    epoch: 7,
    group1: 'N01',
    generation: 1,
    sequence: 0,
    ...state,
  })
  const at = new Date()
  const event = { kind: 'schedule', id: row._id, offset: 1, at }
  const [admission, barrier] = await Promise.allSettled([
    run(token, 'enqueue', event),
    run(token, 'begin'),
  ])
  assert.equal(barrier.status, 'fulfilled')
  if (admission.status === 'rejected') {
    assert.match(admission.reason.message, /FENCED/)
    assert.equal(barrier.value.boundary, 0)
    await run(capture, 'buffer', event)
  } else assert.equal(barrier.value.boundary, 1)
  const receipt = await run(token, 'finish')
  assert.equal(receipt.applied, 1)
  assert.equal(receipt.timers, 1)
  await run(next, 'enqueue', {
    kind: 'expire',
    id: row._id,
    at,
    offset: 2,
    timer: 7,
  })
  await assert.rejects(run(next, 'flush'), /STALE_TIMER/)
  const owner = await owners.findOne({ _id: 41 })
  assert.equal(owner.applied, 1)
  assert.equal(owner.queue.length, 1)
  assert.equal((await rows.findOne({ _id: row._id })).active, true)
})

test('versioned alarm metrics preserve coverage, transitions and late corrections', async (t) => {
  const { client, uri } = await replica(t)
  const db = client.db('alarm_reporting')
  const { drain } = require('./alarm-report')
  const { calculate } = require('./alarm-metrics')
  const stream = 'metric-source'
  const base = Date.parse('2026-11-01T00:00:00Z')
  const at = (minutes, ms = 0) => new Date(base + minutes * 60000 + ms)
  const position = 'N01-desk',
    group1 = 'N01'
  const policy = {
    highAbove: 2,
    enterAbove: 2,
    enterWindows: 2,
    exitAtMost: 1,
    exitWindows: 2,
    staleMs: 3600000,
    repeatMs: 60000,
    fleetingMs: 10000,
  }
  const input = {
    position,
    group1,
    begin: at(0).toISOString(),
    end: at(60).toISOString(),
    policy,
  }
  const journal = []
  function add(kind, time, fields = {}) {
    journal.push({
      _id: journal.length + 1,
      stream,
      group1,
      position,
      kind,
      at: time,
      ...fields,
    })
  }
  const feed = db.collection('reportEvents')
  const source = db.collection('reportSource')
  let through = 0
  async function publish() {
    await feed.insertMany(journal.slice(through))
    through = journal.length
    await source.updateOne(
      { _id: 'committed' },
      { $set: { stream, through } },
      { upsert: true }
    )
    await drain(db, { batch: 7 })
  }
  await assert.rejects(calculate(db, input), /NO_CHECKPOINT/)
  await assert.rejects(
    calculate(db, { ...input, policy: { enterAbove: 1, exitAtMost: 2 } }),
    /INVALID_CALCULATION/
  )
  await assert.rejects(
    calculate(db, { ...input, begin: '2026-11-01T00:00:00' }),
    /INVALID_CALCULATION/
  )
  add('coverage', at(-30), { end: at(1440), staffed: true })
  add('coverage', at(0), { end: at(60), staffed: false, position: 'relief' })
  add('coverage', at(0), { end: at(60), staffed: true, group1: 'S02' })
  add('presentation', at(2), {
    occurrence: 'other',
    generation: 1,
    group1: 'S02',
  })
  // Ten-minute loads 3, 4, 2, 1, 1, 0. Entry requires two windows above
  // two and exit requires two at or below one. Flood includes exit confirmation.
  const arrivals = [0, 1, 5, 10, 11, 12, 13, 20, 21, 31, 41]
  for (const [i, m] of arrivals.entries()) {
    const occurrence = 'o' + i
    add('occurrence', at(m), {
      occurrence,
      definition: i <= 1 ? 'A' : 'rule' + i,
      momentary: i === 8,
    })
    add('presentation', at(m), { occurrence, generation: 1 })
    if (i !== 2 && i !== 8)
      add('return', at(m, i === 0 ? 9999 : 10000), { occurrence })
  }
  add('occurrence', at(-5), { occurrence: 'earlier', definition: 'carry' })
  add('presentation', at(-5), { occurrence: 'earlier', generation: 1 })
  // Earliest receipt wins even when the export arrives in reverse order.
  add('ack', at(0, 8000), { occurrence: 'o0', generation: 1 })
  add('ack', at(0, 2000), { occurrence: 'o0', generation: 1 })
  add('ack', at(1, 4000), { occurrence: 'o1', generation: 1 })
  add('ack', at(60), { occurrence: 'o2', generation: 1 })
  const restrict = (reason, time, definition = 'A') =>
    add('suppression', at(time), { definition, reason, change: reason + time })
  restrict('shelve', -5)
  restrict('service', 5)
  restrict('expired', 10)
  restrict('mode/suppressed', 15, 'B')
  restrict('restore', 20)
  restrict('mode/off', 25, 'B')
  restrict('shelve', 50)
  await publish()
  const [result, retry] = await Promise.all([
    calculate(db, input),
    calculate(db, input),
  ])
  assert.deepEqual(retry, result)
  assert.deepEqual(result.watermark, {
    stream,
    offset: through,
    projection: 'presentation-v1',
  })
  assert.equal(result.version, 'performance-v1')
  assert.deepEqual(result.policy, policy)
  assert.deepEqual(
    result.workload.windows.map((w) => w.demands),
    [3, 4, 2, 1, 1, 0]
  )
  assert.deepEqual(result.workload.hour, {
    count: 1,
    mean: 11,
    p95: 11,
    max: 11,
  })
  assert.equal(result.workload.day.count, 0)
  assert.equal(result.workload.highPercent, 200 / 6)
  assert.equal(result.workload.floodPercent, 500 / 6)
  assert.deepEqual(result.workload.floods, [
    {
      begin: at(0),
      end: at(50),
      status: 'ended',
      carryIn: false,
      demands: 11,
      peak: 4,
      durationMs: 3000000,
    },
  ])
  assert.deepEqual(result.cycles, {
    raised: 11,
    repeats: 1,
    fleeting: 1,
    standing: 2,
    stale: 1,
    unknown: 0,
    missingDefinition: 0,
  })
  assert.deepEqual(result.acknowledgement.delayMs, {
    count: 2,
    mean: 3000,
    p95: 4000,
    max: 4000,
  })
  assert.equal(result.acknowledgement.openAgeMs.count, 9)
  assert.deepEqual(
    result.byDefinition.find((row) => row.definition === 'A'),
    {
      definition: 'A',
      qualifications: 2,
      repeats: 1,
      perCoveredHour: 2,
      repeatsPerCoveredHour: 1,
    }
  )
  assert.equal(result.unmatchedOccurrences, 0)
  assert.equal(result.impairments.exposureMs, 35 * 60000)
  const sliced = await calculate(db, {
    ...input,
    begin: at(20).toISOString(),
    end: at(40).toISOString(),
  })
  assert.deepEqual(sliced.workload.floods, [
    {
      begin: at(20),
      end: at(40),
      carryIn: true,
      status: 'open',
      demands: 3,
      peak: 2,
      durationMs: 1200000,
    },
  ])
  const partial = await calculate(db, {
    ...input,
    begin: at(1).toISOString(),
    end: at(59).toISOString(),
  })
  assert.deepEqual(
    partial.workload.windows.map((w) => w.demands),
    [null, 4, 2, 1, 1, null]
  )
  assert.equal(partial.workload.hour.mean, null)
  const unstaffed = await calculate(db, { ...input, position: 'relief' })
  assert.equal(unstaffed.workload.highPercent, null)
  assert.equal(unstaffed.workload.windows[0].status, 'unstaffed')
  const missing = await calculate(db, { ...input, position: 'missing' })
  assert.equal(missing.coverage.unknownMs, 3600000)
  assert.equal(missing.impairments.percent, null)
  assert.equal(missing.workload.floodMs, null)
  await assert.rejects(
    calculate(db, { ...input, begin: '2026-02-30T00:00Z' }),
    /INVALID_CALCULATION/
  )
  assert.equal(missing.workload.windows[0].status, 'unknown')
  const alternate = await calculate(db, {
    ...input,
    policy: { ...policy, enterWindows: 3 },
  })
  assert.notEqual(alternate._id, result._id)
  assert.equal(alternate.workload.floods.length, 0)
  const full = await calculate(db, { ...input, end: at(1440).toISOString() })
  assert.equal(full.workload.day.mean, 11)
  assert.equal(full.workload.hour.count, 24)
  // The CLI must reuse the saved result without needing the source writer.
  const dir = mkdtempSync(path.join(os.tmpdir(), 'alarm-metrics-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'request.json')
  writeFileSync(file, JSON.stringify(input))
  const cli = execFileSync(
    process.execPath,
    [path.resolve(__dirname, 'alarm-report.js'), '--calculate', file],
    {
      encoding: 'utf8',
      env: {
        JS_ALARM_REPORT_URI: uri.replace('/alarm_test?', '/alarm_reporting?'),
      },
    }
  )
  assert.equal(JSON.parse(cli).id, result._id)
  add('gap', at(22), { end: at(27) })
  add('ack', at(5, 5000), { occurrence: 'o2', generation: 1 })
  await publish()
  const corrected = await calculate(db, input)
  assert.notEqual(corrected._id, result._id)
  assert.equal(corrected.coverage.knownMs, 55 * 60000)
  assert.equal(corrected.workload.windows[2].demands, null)
  assert.equal(corrected.workload.highPercent, 40)
  assert.equal(corrected.workload.floods[0].status, 'interrupted')
  assert.equal(corrected.workload.floodMs, 1200000)
  assert.equal(corrected.impairments.exposureMs, 32 * 60000)
  assert.equal(corrected.acknowledgement.delayMs.count, 3)
  assert.equal(corrected.cycles.stale, 0)
  assert.equal(corrected.cycles.unknown, 2)
  assert.equal(
    corrected.byDefinition.find((row) => row.definition === 'A').perCoveredHour,
    120 / 55
  )
  // Two different offsets can name the same wall-clock hour. Both UTC
  // windows must survive, with no phantom demand from a second session.
  add('presentation', new Date('2026-11-01T01:05:00-04:00'), {
    occurrence: 'first',
    generation: 1,
  })
  add('presentation', new Date('2026-11-01T01:05:00-05:00'), {
    occurrence: 'second',
    generation: 1,
  })
  await publish()
  const fallback = await calculate(db, {
    ...input,
    begin: at(300).toISOString(),
    end: at(420).toISOString(),
  })
  assert.deepEqual(fallback.workload.hour, {
    count: 2,
    mean: 1,
    p95: 1,
    max: 1,
  })
  assert.equal(fallback.unmatchedOccurrences, 2)
  // Conflicting staffing must exclude an interval even without a gap.
  add('coverage', at(10), { end: at(15), staffed: false })
  await publish()
  const conflict = await calculate(db, input)
  assert.equal(conflict.workload.windows[1].status, 'unknown')
  assert.equal(conflict.workload.floods.length, 0)
  await source.updateOne({ _id: 'committed' }, { $set: { through: 0 } })
  await assert.rejects(calculate(db, input), /SOURCE_REWOUND/)
  assert.deepEqual(
    await db.collection('reportCalculations').findOne({ _id: result._id }),
    result
  )
})

test('reporting replays committed evidence without double counting or hiding gaps', async (t) => {
  const { db: live, client, uri } = await replica(t)
  const { drain } = require('./alarm-report')
  await assert.rejects(drain(live), /WRONG_DATABASE/)
  const db = client.db('alarm_reporting')
  const events = db.collection('reportEvents')
  const source = db.collection('reportSource')
  const buckets = db.collection('reportBuckets')
  const facts = db.collection('reportFacts')
  const cp = db.collection('reportCheckpoints')
  const stream = 'fixture-v1'
  const head = { _id: 'committed', stream, through: 0 }
  await source.insertOne(head)
  const publish = (through) =>
    source.updateOne({ _id: 'committed' }, { $set: { through } })
  const snapshot = () =>
    Promise.all(
      [buckets, facts, cp].map((c) => c.find().sort({ _id: 1 }).toArray())
    )
  // The two local 01:05 times on the fall-back day are an hour apart.
  const first = new Date('2026-11-01T01:05:00-04:00')
  const second = new Date('2026-11-01T01:05:00-05:00')
  const occurrence = {
    kind: 'occurrence',
    group1: 'N01',
    occurrence: 'a',
    at: first,
  }
  const demand = {
    ...occurrence,
    kind: 'presentation',
    position: 'Desk A',
    generation: 1,
  }
  const delivery = {
    ...demand,
    kind: 'delivery',
    session: 'browser 1',
    attempt: '1',
    success: true,
    at: second,
  }
  const held = {
    ...occurrence,
    kind: 'suppression',
    position: 'Desk A',
    change: 's1',
    definition: 'rule-1',
    reason: 'held',
  }
  const list = [
    occurrence,
    demand,
    { ...delivery, success: false, attempt: '0' },
    delivery,
    { ...delivery, session: 'browser 2' },
    delivery,
    occurrence,
    demand,
    { ...demand, position: 'Desk B' },
    { ...demand, generation: 2, at: second },
    held,
    held,
    { ...delivery, occurrence: 'b' },
    { ...demand, occurrence: 'b' },
    { ...occurrence, occurrence: 'b' },
    { ...demand, group1: 'S02', occurrence: 'c' },
    { kind: 'gap', group1: 'N01', position: 'Desk A', at: first, end: second },
  ]
  const rows = list.map((e, i) => ({ ...e, _id: i + 1, stream }))
  await events.insertMany(rows)
  await publish(3)
  assert.equal((await drain(db, { batch: 2, maxBatches: 1 })).remaining, 1)
  // Resume in a separate Node process and ignore the unpublished tail.
  const executable = path.resolve(__dirname, 'alarm-report.js')
  const resume = execFileSync(process.execPath, [executable], {
    encoding: 'utf8',
    env: {
      JS_ALARM_REPORT_URI: uri.replace('/alarm_test?', '/alarm_reporting?'),
    },
  })
  assert.equal(JSON.parse(resume).offset, 3)
  assert.equal(await facts.countDocuments(), 3)
  const initial = await snapshot()
  await publish(list.length)
  await events.deleteOne({ _id: 6 })
  await assert.rejects(drain(db), /INPUT_GAP/)
  assert.deepEqual(await snapshot(), initial)
  await events.insertOne(rows[5])
  await Promise.all([drain(db, { batch: 3 }), drain(db, { batch: 4 })])
  const completed = await snapshot()
  assert.equal(completed[2][0].offset, list.length)
  // Independently enumerated expectations, including three distinct browser
  // successes, one failure and only two delivered logical demands.
  const bucket = async (group1, position, time) => {
    const doc = await buckets.findOne({
      group1,
      position,
      begin: new Date(time),
    })
    assert.ok(doc)
    const {
      _id,
      version,
      offset,
      begin,
      group1: station,
      position: desk,
      ...counts
    } = doc
    return counts
  }
  const early = '2026-11-01T05:00Z',
    late = '2026-11-01T06:00Z'
  assert.equal(await buckets.countDocuments(), 5)
  assert.deepEqual(await bucket('N01', null, early), { occurrences: 2 })
  assert.deepEqual(await bucket('N01', 'Desk A', early), {
    demands: 2,
    deliveredDemands: 2,
    suppressionEvents: 1,
  })
  assert.deepEqual(await bucket('N01', 'Desk A', late), {
    demands: 1,
    deliveredDemands: 0,
    successfulAttempts: 3,
    failedAttempts: 1,
  })
  for (const [station, desk] of [
    ['N01', 'Desk B'],
    ['S02', 'Desk A'],
  ]) {
    assert.deepEqual(await bucket(station, desk, early), {
      demands: 1,
      deliveredDemands: 0,
    })
  }
  assert.equal(
    await facts.countDocuments({ 'fact.kind': 'gap', 'fact.end': second }),
    1
  )
  await drain(db)
  assert.deepEqual(await snapshot(), completed)
  for (const c of [buckets, facts, cp]) await c.deleteMany({})
  await drain(db, { batch: 1 })
  assert.deepEqual(await snapshot(), completed)
  await events.insertOne({ ...rows[3], _id: list.length + 1, success: false })
  await publish(list.length + 1)
  await assert.rejects(drain(db), /CONFLICTING_EVENT/)
  assert.deepEqual(await snapshot(), completed)
  await publish(1)
  await assert.rejects(drain(db), /SOURCE_REWOUND/)
  await source.updateOne(
    { _id: 'committed' },
    { $set: { stream: 'replacement' } }
  )
  await assert.rejects(drain(db), /STREAM_CHANGED/)
  assert.deepEqual(await snapshot(), completed)
})

test('managed impairment overlap, release, handover and restart', async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  await managedSeed(db)
  await audioFixture(db)
  const id = await controlFixture(db)
  const store = db.collection('managedAlarmControls')
  const rows = db.collection('managedAlarmOccurrences')
  const audit = db.collection('managedAlarmActions')
  const live = async () =>
    Promise.all(
      ['realtimeData', 'alarmsData', 'soeData', 'commandsQueue'].map((name) =>
        db.collection(name).find().sort({ _id: 1 }).toArray()
      )
    )
  const before = await live()
  const base = await start(t, uri, false, false, __dirname, true)
  const north = (await login(base, 'north')).managed
  const incoming = (await login(base, 'all')).managed
  const tech = (await login(base, 'reviewer')).managed
  const reader = (await login(base, 'reporter')).managed
  const get = async () => (await north('overview')).controls[0]
  const patch = async (fields) => store.updateOne({ _id: id }, { $set: fields })
  const action = async (who, action, fields = {}, error) => {
    const { version, epoch } = await get()
    return who('control', { id, version, epoch, action, ...fields }, error)
  }
  const shelf = { minutes: 15, reason: 'sensor check' }
  await action(reader, 'shelve', shelf, 'FORBIDDEN')
  await action(north, 'shelve', { ...shelf, minutes: 16 }, 'INVALID_INPUT')
  await action(north, 'shelve', { ...shelf, reason: '' }, 'INVALID_INPUT')
  await action(north, 'shelve', { ...shelf, mode: 'off' }, 'INVALID_INPUT')
  await action(north, 'shelve', { ...shelf, epoch: 8 }, 'STALE')
  await patch({ 'policy.shelvable': false })
  await action(north, 'shelve', shelf, 'FORBIDDEN')
  await patch({ 'policy.shelvable': true })
  const racing = { id, version: 1, epoch: 7, action: 'shelve', ...shelf }
  const results = await Promise.allSettled([
    north('control', racing),
    incoming('control', racing),
  ])
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  await north('control', racing, 'STALE')
  const pending = managedRow(6)
  const sample = {
    at: new Date(),
    occurrence: pending._id,
    quality: 'good',
    active: true,
  }
  await patch({ pending, sample })
  const first = await north('overview')
  assert.equal(first.controls[0].pending, true)
  assert.ok(
    first.items.some((r) => r.id === managedRow(1)._id && !r.acknowledged)
  )
  assert.ok(!first.items.some((r) => r.id === pending._id))
  await north('prepare', { targets: [target(pending)] }, 'UNAVAILABLE_TARGET')
  // A different definition on this point remains eligible.
  const high = managedRow(8)
  high.raised.rule.id = new ObjectId().toString()
  high._id = high.raised.occurrence = high.raised.rule.id + '/1/8'
  await rows.insertOne(high)
  assert.ok((await north('overview')).items.some((r) => r.id === high._id))
  const service = {
    minutes: 30,
    workRef: 'WO-4',
    reason: 'inspection',
    risk: 'reviewed',
    coordination: 'Desk A agreed',
    alternative: 'independent indication',
  }
  await action(north, 'service', service, 'FORBIDDEN')
  await action(
    tech,
    'service',
    { ...service, alternative: '' },
    'INVALID_INPUT'
  )
  await action(tech, 'service', service)
  await action(north, 'handover', { reason: 'Shift 2' })
  await action(north, 'accept', {}, 'FORBIDDEN')
  assert.equal((await action(incoming, 'accept')).shift.accepted.name, 'all')
  await action(north, 'unshelve', { reason: 'manual' })
  assert.equal((await get()).service.workRef, 'WO-4')
  await action(north, 'shelve', { ...shelf, minutes: 6 }, 'INVALID_INPUT')
  await action(north, 'shelve', { ...shelf, minutes: 5 })
  await patch({ 'shelf.until': new Date(0), 'service.until': new Date(0) })
  const restart = await start(t, uri, false, false, __dirname, true)
  const restored = (await (await login(restart, 'north')).managed('overview'))
    .controls[0]
  assert.equal(restored.shelf, null)
  assert.equal(restored.remaining, 0)
  assert.equal(restored.overdue, true)
  assert.equal(restored.pending, true)
  await action(north, 'restore', { reason: 'early' }, 'FORBIDDEN')
  await action(tech, 'test', { passed: false, evidence: 'failed stroke' })
  await action(north, 'restore', { reason: 'failed' }, 'FORBIDDEN')
  await action(tech, 'test', { passed: true, evidence: 'verified indication' })
  const rule = {
    approved: true,
    version: 2,
    source: 'UNIT',
    equals: 'STOP',
    maxAgeMs: 60000,
    stableMs: 500,
  }
  const signal = {
    source: 'UNIT',
    quality: 'good',
    at: new Date(),
    stableSince: new Date(Date.now() - 2000),
    value: 'STOP',
    oscillating: false,
    conflict: false,
  }
  await patch({ 'policy.mode': rule, signal })
  assert.equal((await get()).mode, 'suppressed')
  await action(north, 'restore', { reason: 'return to service' })
  assert.equal(await rows.findOne({ _id: pending._id }), null)
  await patch({ 'sample.quality': 'bad', 'signal.conflict': true })
  assert.equal((await get()).uncertain, true)
  assert.equal((await get()).mode, 'uncertain')
  assert.equal(await rows.findOne({ _id: pending._id }), null)
  for (const bad of [
    null,
    { ...signal, at: new Date(0) },
    { ...signal, oscillating: true },
    { ...signal, quality: 'bad' },
  ]) {
    await patch({ signal: bad })
    assert.equal((await get()).mode, 'uncertain')
  }
  await patch({ sample: { ...sample, at: new Date() } })
  await Promise.all([north('overview'), incoming('overview')])
  assert.equal(
    await rows.countDocuments({ _id: pending._id, acknowledged: false }),
    1
  )
  assert.equal(await audit.countDocuments({ 'events.action': 'presented' }), 1)
  // Project real H4 evidence in the isolated report store. Keep delivery
  // unknown because no browser receipt exists in these control actions.
  const { controlEvents, drain } = require('./alarm-report')
  const report = db.client.db('alarm_reporting')
  const route = {
    group1: 'N01',
    position: pending.position,
    point: 41,
    generation: 1,
    definition: id,
    revision: 3,
  }
  const journal = (
    await audit.find({ action: 'control' }).sort({ sequence: 1 }).toArray()
  )
    .flatMap((action) => controlEvents(action, route))
    .map((e, index) => ({ ...e, stream: 'handoff', _id: index + 1 }))
  await report.collection('reportEvents').insertMany(journal)
  await report
    .collection('reportSource')
    .insertOne({ _id: 'committed', stream: 'handoff', through: journal.length })
  await drain(report)
  const totals = await report.collection('reportBuckets').find().toArray()
  const total = (key) => totals.reduce((sum, b) => sum + (b[key] || 0), 0)
  assert.equal(total('occurrences'), 1)
  assert.equal(total('demands'), 1)
  assert.equal(total('deliveredDemands'), 0)
  for (const reason of [
    'shelve',
    'unshelve',
    'expired',
    'held',
    'service',
    'restore',
    'mode/suppressed',
  ]) {
    assert.ok(
      journal.some((e) => e.kind === 'suppression' && e.reason === reason),
      reason
    )
  }
  assert.equal(
    total('suppressionEvents'),
    journal.filter((e) => e.kind === 'suppression').length
  )
  // Breaking the report feed must leave the next operator request available.
  await report
    .collection('reportSource')
    .updateOne({ _id: 'committed' }, { $inc: { through: 1 } })
  await assert.rejects(drain(report), /INPUT_GAP/)
  // Replayed input cannot reopen the acknowledged row.
  await rows.updateOne({ _id: pending._id }, { $set: { acknowledged: true } })
  await patch({ pending })
  assert.equal((await get()).pending, false)
  assert.equal((await rows.findOne({ _id: pending._id })).acknowledged, true)
  assert.equal(await audit.countDocuments({ 'events.action': 'covered' }), 1)
  const cleared = managedRow(10)
  await patch({
    pending: cleared,
    signal,
    sample: { ...sample, occurrence: cleared._id },
  })
  assert.equal((await get()).mode, 'suppressed')
  await patch({ 'sample.active': false })
  assert.equal((await get()).pending, false)
  await patch({ 'signal.value': 'RUN' })
  assert.equal((await get()).mode, 'off')
  assert.equal(await rows.findOne({ _id: cleared._id }), null)
  for (const event of [
    'expired',
    'overdue',
    'cleared',
    'accept',
    'uncertain',
    'restore',
  ]) {
    assert.equal(
      await audit.countDocuments({ 'events.action': event }),
      1,
      event
    )
  }
  await patch({ 'policy.mode.approved': false, signal })
  assert.equal((await get()).mode, 'uncertain')
  const current = await get()
  const request = {
    id,
    version: current.version,
    epoch: 7,
    action: 'service',
    ...service,
  }
  await db
    .collection('managedAlarmOwners')
    .updateOne({ _id: 41 }, { $inc: { epoch: 1 } })
  await tech('control', request, 'STALE_OWNER')
  assert.equal((await get()).version, current.version)
  await db
    .collection('roles')
    .updateOne({ name: 'reviewer' }, { $set: { group1List: ['S02'] } })
  await tech('control', request, 'STALE')
  assert.equal((await tech('overview')).controls.length, 0)
  assert.deepEqual(await live(), before)
})

if (process.env.MANAGED_UI === '1')
  test('managed viewer has an isolated manual snapshot and legacy displays stay live', async (t) => {
    const { chromium } = require('playwright-core')
    const { db, uri } = await replica(t)
    await seed(db)
    await managedSeed(db)
    await audioFixture(db)
    await controlFixture(db)
    await db.collection('realtimeData').updateOne({_id:1},{$set:{
      invalid:false,alarmDisabled:false,description:'Oil contact', ungroupedDescription:'Oil contact', group2:'Bay', priority:1, alarmState:1, timeTag:new Date()
    }})
    const base = await start(t, uri, false, false, __dirname, true)
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium' })
    t.after(() => browser.close())
    const dist = path.resolve(__dirname,'../AdminUI/dist')
    const context = await browser.newContext({viewport:{width:1536,height:900}})
    await context.request.post(base+'/Invoke/auth/signin',{data:{username:'north',password}})
    const calls = [], errors = []
    let liveReads = 0
    await context.route('**/*', async route => {
      const req = route.request()
      const {origin,pathname} = new URL(req.url())
      if(origin!==base) return route.abort()
      if(pathname.includes('/managedAlarms/')) calls.push(pathname.split('/').pop())
      if(pathname.endsWith('/listAlarms')) liveReads++
      if(pathname.endsWith('/listDisplays')) return route.fulfill({json:['lab.svg']})
      if(pathname === '/svg/lab.svg') return route.fulfill({contentType:'image/svg+xml',body:
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="600" height="400" viewBox="0 0 600 400">
          <rect id="filter" width="10" height="10" inkscape:label='{"attr":"set","tag":"#set_filter","src":"N01"}'/>
          <text id="live" x="10" y="40" inkscape:label='{"attr":"get","tag":"OIL"}'>value</text></svg>`})
      if(pathname.startsWith('/Invoke/')) return route.continue()
      const file = path.resolve(dist,pathname==='/'?'index.html':'.'+pathname)
      if(!file.startsWith(dist+path.sep)||!require('node:fs').existsSync(file))
        return route.fulfill({status:404, body:''})
      return route.fulfill({path:file})
    })
    const page = await context.newPage()
    page.setDefaultTimeout(9000)
    page.on('pageerror',e=>errors.push(e.message))
    const go = route => page.goto(base+'/#/'+route)
    const button = name => page.getByRole('button',{name,exact:true})
    await go('alarms-viewer')
    await page.locator('.alarms-grid tbody .qualif').first().waitFor()
    assert.deepEqual(calls,[])
    await button('Managed alarms · Test').click()
    const panel = page.locator('.managed-panel')
    await panel.getByText('3 / 3').waitFor()
    assert.equal(await panel.locator('article').count(),3)
    assert.doesNotMatch(await panel.innerText(),/S02|TEST-42/)
    assert.match(await panel.innerText(),/Inspect the test contact/)
    const play = panel.getByRole('button',{name:'Play test tone',exact:true})
    assert.equal(await play.count(),1)
    // Observe actual Chromium playback on the detached Audio element.
    await page.evaluate(() => {
      const NativeAudio = window.Audio
      window.Audio = function (src) {
        const player = new NativeAudio(src)
        player.addEventListener('playing', () => { window.played = player.currentSrc; window.plays = (window.plays || 0) + 1 })
        if (window.blockAudio) player.play = () => Promise.reject(new DOMException('blocked', 'NotAllowedError'))
        return player
      }
    })
    const wav = page.waitForResponse(r=>r.url().endsWith('/sounds/critical.wav'))
    await play.click()
    assert.ok((await wav).ok())
    await page.waitForFunction(() => window.played?.endsWith('/sounds/critical.wav'))
    await page.evaluate(() => {
      window.blockAudio = true
    })
    await play.click()
    await panel.getByText(/Audio unavailable/).waitFor()
    await page.evaluate(() => { window.blockAudio = false })
    await play.click()
    await panel.getByText(/Audio unavailable/).waitFor({state:'hidden'})
    const before = liveReads
    await page.keyboard.press('F8')
    await page.waitForResponse(base+'/Invoke/auth/listAlarms')
    assert.ok(liveReads>before)
    assert.deepEqual(calls,['overview'])
    const count = await page.evaluate(() => window.plays)
    await button('Monitor audio').click()
    await page.waitForFunction(n => window.plays >= n + 2, count)
    assert.ok(calls.slice(1).every(op => op === 'audio'))
    await button('Stop monitoring').click()
    await button('Monitor audio ★').waitFor()
    await page.evaluate(() => { window.blockAudio = true })
    await button('Monitor audio ★').click()
    await panel.getByText(/Audio unavailable/).waitFor()
    await page.evaluate(() => { window.blockAudio = false })
    assert.equal(await panel.locator('article').count(), 3)
    calls.splice(1)
    await panel.getByRole('checkbox',{name:'TEST-41 '+managedRow(1)._id,exact:true}).check()
    await button('Review selection (1)').click()
    await button('Acknowledge (1)').waitFor()
    assert.equal(await panel.locator('article').count(),1)
    const rows=db.collection('managedAlarmOccurrences')
    await rows.insertOne(managedRow(5))
    await button('Acknowledge (1)').click()
    await panel.getByText('3 / 3').waitFor()
    await panel.locator('article').filter({hasText:managedRow(5)._id}).waitFor()
    assert.equal((await rows.findOne({_id:managedRow(1)._id})).acknowledged,true)
    assert.equal((await rows.findOne({_id:managedRow(5)._id})).acknowledged,false)
    assert.equal(await db.collection('alarmsData').countDocuments({pointKey:1,ack:0}),2)
    assert.deepEqual(calls,['overview','prepare','ack','overview'])
    // The server commits but the browser loses the response. The panel keeps
    // the frozen snapshot, and a retry returns the stored receipt only.
    let drop = true
    await page.route('**/managedAlarms/ack', async route => {
      if (!drop) return route.fallback()
      drop = false
      await route.fetch()
      await route.abort('connectionreset')
    })
    await panel.getByRole('checkbox',{name:'TEST-41 '+managedRow(2)._id,exact:true}).check()
    await button('Review selection (1)').click()
    await button('Acknowledge (1)').click()
    await panel.getByRole('alert').waitFor()
    assert.equal((await rows.findOne({_id:managedRow(2)._id})).acknowledged,true)
    await button('Acknowledge (1)').click()
    await panel.getByRole('status').filter({hasText:'✓ · 1'}).waitFor()
    const actions = db.collection('managedAlarmActions')
    assert.equal(await actions.countDocuments({targets:{$elemMatch:{id:managedRow(2)._id}}}),1)
    assert.equal((await rows.findOne({_id:managedRow(2)._id})).version,managedRow(2).version+1)
    await page.unroute('**/managedAlarms/ack')
    await panel.getByRole('button',{name:'Silence',exact:true}).first().click()
    await panel.getByText('3 / 3').waitFor()
    await page.waitForFunction(()=>document.querySelectorAll('.managed-panel .mdi-volume-off').length===1)
    assert.equal(await actions.countDocuments({action:'silence'}),1)
    const binding = panel.locator('.binding')
    await binding.locator('summary').click()
    await binding.getByRole('button',{name:'Shelve',exact:true}).click()
    await binding.getByRole('spinbutton').fill('10')
    await binding.getByRole('textbox').fill('Instrument inspection')
    await binding.getByRole('button',{name:'Confirm'}).click()
    await binding.locator('summary').filter({hasText:/Shelve · (10:00|9:5[0-9])/}).waitFor()
    await binding.locator('summary').click()
    await binding.getByText(/Instrument inspection/).waitFor()
    await binding.getByRole('button',{name:'Unshelve',exact:true}).click()
    await binding.getByRole('textbox').fill('Done')
    await binding.getByRole('button',{name:'Confirm'}).click()
    await binding.locator('form').waitFor({state:'detached'})
    await panel.getByText('3 / 3').waitFor()
    assert.deepEqual(calls.slice(-4),['control','overview','control','overview'])
    calls.length = 0
    await panel.getByRole('button',{name:'Close'}).click()
    // A station reader without the live acknowledgement right sees the same
    // counts and guidance with no selection or action controls.
    const readerContext = await browser.newContext({viewport:{width:1280,height:800}})
    t.after(() => readerContext.close())
    await readerContext.request.post(base+'/Invoke/auth/signin',{data:{username:'reviewer',password}})
    await readerContext.route('**/*', route => {
      const {origin,pathname} = new URL(route.request().url())
      if(origin!==base) return route.abort()
      if(pathname.includes('/managedAlarms/')) calls.push('reader:'+pathname.split('/').pop())
      if(pathname.startsWith('/Invoke/')) return route.continue()
      const file = path.resolve(dist,pathname==='/'?'index.html':'.'+pathname)
      if(!file.startsWith(dist+path.sep)||!require('node:fs').existsSync(file))
        return route.fulfill({status:404, body:''})
      return route.fulfill({path:file})
    })
    const reader = await readerContext.newPage()
    reader.setDefaultTimeout(9000)
    reader.on('pageerror',e=>errors.push(e.message))
    await reader.goto(base+'/#/alarms-viewer')
    await reader.getByRole('button',{name:'Managed alarms · Test',exact:true}).click()
    const readerPanel = reader.locator('.managed-panel')
    await readerPanel.getByText('3 / 3').waitFor()
    assert.equal(await readerPanel.getByRole('checkbox').count(),0)
    assert.equal(await readerPanel.getByRole('button',{name:'Silence',exact:true}).count(),0)
    assert.equal(await readerPanel.getByRole('button',{name:/Review selection|Acknowledge/}).count(),0)
    const denied = await readerContext.request.post(base+'/Invoke/auth/managedAlarms/prepare',
      {data:{targets:[target(await rows.findOne({_id:managedRow(5)._id}))]}})
    assert.equal(denied.status(),403)
    assert.equal((await rows.findOne({_id:managedRow(5)._id})).acknowledged,false)
    assert.deepEqual(calls,['reader:overview'])
    calls.length = 0
    await button('Historical').click()
    await page.locator('.viewer-query').waitFor()
    assert.equal(await button('Managed alarms · Test').count(),0)
    await go('dashboard')
    await page.locator('.alarm.row').filter({hasText:'OIL'}).first().waitFor()
    await go('tabular-viewer?subst=N01')
    await page.locator('tbody .descr-cell').filter({hasText:'Oil contact'}).first().click()
    await page.getByRole('dialog').getByText('1 : OIL').waitFor()
    await page.keyboard.press('Escape')
    await go('display-viewer?screen=lab')
    await page.locator('.sage-alm-row[data-key="1"]').click()
    await page.getByRole('dialog').getByText('1 : OIL').waitFor()
    // Legacy displays never call the managed service.
    assert.deepEqual(calls,[])
    assert.deepEqual(errors,[])
  })

test('performance API scopes saved windows, CSV, audit bundles and case handoff', async (t) => {
  const { db, client, uri } = await replica(t)
  await seed(db)
  await db
    .collection('roles')
    .updateOne(
      { name: 'north' },
      { $set: { auditAlarmIssues: true, reportAlarmIssues: true } }
    )
  const store = client.db('alarm_reporting')
  const { drain } = require('./alarm-report')
  const { calculate } = require('./alarm-metrics')
  const begin = '2026-01-01T00:00:00.000Z',
    end = '2026-01-01T00:10:00.000Z'
  const scope = { group1: 'N01', position: '=1+"2"', begin, end }
  const stream = 'fixtures'
  const event = {
    stream,
    group1: scope.group1,
    position: scope.position,
    kind: 'presentation',
    at: new Date(begin),
    generation: 1,
    occurrence: 'cycle-a',
  }
  async function publish(...rows) {
    await store.collection('reportEvents').insertMany(rows)
    await store
      .collection('reportSource')
      .updateOne(
        { _id: 'committed' },
        { $set: { stream, through: rows.at(-1)._id } },
        { upsert: true }
      )
    await drain(store)
  }
  await publish(
    { ...event, _id: 1 },
    { ...event, _id: 2, group1: 'S02', occurrence: 'secret' },
    { ...event, _id: 3, position: 'other' },
    { ...event, _id: 4, occurrence: 'boundary', at: new Date(end) },
    { ...event, _id: 5, occurrence: 'cycle-b' }
  )
  const { _id: calculationId } = await calculate(store, scope)
  const other = await calculate(store, { ...scope, group1: 'S02' })
  const reportingUri = uri.replace('/alarm_test?', '/alarm_reporting?')
  const base = await start(t, uri, true, false, __dirname, false, reportingUri)
  const user = await login(base, 'north')
  const path = '/Invoke/auth/alarmPerformance/'
  const call = async (op, body = {}, err) =>
    (await user.post(path + op, body, err)).result
  const denied = await login(base, 'all')
  await denied.post(path + 'summary', {}, 'FORBIDDEN')
  await denied.post(path + 'audit', { calculationId }, 'FORBIDDEN')
  assert.deepEqual(
    (await call('summary')).items.map((c) => c._id),
    [calculationId]
  )
  await call('summary', { group1: 'S02' }, 'NOT_FOUND')
  for (const op of ['detail', 'export', 'audit', 'handoff'])
    await call(op, { calculationId: other._id, offset: 2 }, 'NOT_FOUND')
  const ref = { calculationId }
  const page = await call('detail', { ...ref, limit: 1 })
  assert(page.more)
  assert.equal(page.items[0].offset, 1)
  assert.equal((await call('detail', { ...ref, skip: 1 })).items[0].offset, 5)
  const { csv } = await call('export', ref)
  assert(csv.includes("'=1+"))
  assert(csv.includes('"unknown",""'))
  assert(csv.includes(calculationId))
  for (const offset of [2, 3, 4])
    await call('handoff', { ...ref, offset }, 'NOT_FOUND')
  const request = {
    ...ref,
    offset: 1,
    note: 'Investigate',
    version: 'spoof',
    group1: 'S02',
  }
  await user.issue(
    'report',
    {
      occurrenceId: String(reference70821),
      submissionKey: 'forged',
      category: 'performance',
      performance: request,
    },
    'INVALID_INPUT'
  )
  const receipt = await call('handoff', request)
  assert.equal(receipt.ref, 'AM-1')
  await publish({ ...event, _id: 6, occurrence: 'late' })
  await calculate(store, scope)
  assert.deepEqual(await call('handoff', request), receipt)
  assert.equal((await call('detail', ref)).items.length, 2)
  const evidence = await user.issue('evidence', { issueId: receipt.issueId })
  const saved = evidence.items[0]
  assert.equal(saved.source, 'reportFacts')
  assert.equal(saved.performance.version, 'performance-v1')
  assert.equal(saved.performance.watermark.offset, 5)
  assert.equal(saved.performance._id, calculationId)
  assert.equal(saved.performance.presentation.fact.occurrence, 'cycle-a')
  assert.deepEqual(saved.window, { begin, end })
  if (process.env.ISSUE_UI === '1') {
    const browser = await require('playwright-core').chromium.launch({
      executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
    })
    t.after(() => browser.close())
    const context = await browser.newContext({ timezoneId: 'UTC' })
    await context.request.post(base + '/Invoke/auth/signin', {
      data: { username: 'north', password },
    })
    await serveAdmin(context, base)
    const ui = await context.newPage()
    ui.setDefaultTimeout(8000)
    const errors = []
    ui.on('pageerror', (e) => errors.push(e.message))
    await ui.goto(base + '/#/alarm-performance')
    const button = (name) =>
      ui.getByRole('button', { name, exact: true }).first()
    await button('Open').click()
    await ui.getByText('late · 1').waitFor()
    const file = ui.waitForEvent('download')
    await button('Export CSV').click()
    assert.match((await file).suggestedFilename(), /^performance-.*[.]csv$/)
    const download = ui.waitForEvent('download')
    await button('Audit bundle').click()
    const audit = await download
    assert.match(audit.suggestedFilename(), /^audit-[a-f0-9]{64}[.]json$/)
    const data = JSON.parse(
      require('node:fs').readFileSync(await audit.path(), 'utf8')
    )
    const checksum = execFileSync(process.execPath, [
      require.resolve('./verify-alarm-audit'), await audit.path(),
    ], { encoding: 'utf8' })
    assert.equal(checksum.trim(), data.manifest.sha256)
    assert.equal(data.payload.calculation.watermark.offset, 6)
    assert.equal(data.manifest.counts.timeline, 3)
    assert.equal(
      data.manifest.sha256,
      require('node:crypto')
        .createHash('sha256')
        .update(JSON.stringify(data.payload))
        .digest('hex')
    )
    await button('Report issue').click()
    await button('Confirm').click()
    await ui.getByText('/ AM-2').waitFor()
    await ui.getByText(/fixtures #6/).waitFor()
    assert.deepEqual(errors, [])
  }
  const definitionId = new ObjectId()
  const issueId = new ObjectId(receipt.issueId)
  const group1 = 'N01'
  await db.collection('alarmPhilosophies').insertMany([
    { group1, version: 2, state: 'approved', policy: 'as-reviewed' },
    { group1, version: 4, state: 'approved', policy: 'current' },
    { group1: 'S02', version: 4, state: 'approved', policy: 'secret' },
  ])
  await db.collection('alarmDefinitions').insertOne({
    _id: definitionId,
    group1,
    version: 2,
    approvedVersion: 2,
    effectiveVersion: 1,
  })
  await db.collection('alarmDefinitionRevisions').insertMany(
    [1, 2].map((version) => ({
      group1,
      definitionId,
      version,
      issueId,
      philosophyVersion: 2,
      action: 'approve',
      reason: 'reason-' + version,
      source: { threshold: version * 10 },
    }))
  )
  const verify = ({ manifest, payload }) => {
    assert.equal(
      manifest.sha256,
      require('node:crypto')
        .createHash('sha256')
        .update(JSON.stringify(payload))
        .digest('hex')
    )
    assert(
      !/secret|private-session|private-attempt|boundary/.test(
        JSON.stringify(payload)
      )
    )
    assert.deepEqual(
      payload.policies.map((p) => p.version),
      [2, 4]
    )
    assert.equal(payload.currentApprovedPolicy, 4)
    assert.equal(payload.decisions[1].changes[0].before, 10)
    assert.equal(payload.configurations[0].effectiveToApproved[0].after, 20)
    assert.equal(payload.issues[0].ref, 'AM-1')
    assert.equal(payload.history[0].reason, 'Investigate')
    assert(payload.registerSnapshot)
  }
  const original = await call('audit', ref)
  verify(original)
  const verifier = require('./verify-alarm-audit')
  const changed = structuredClone(original)
  changed.payload.history[0].reason = 'changed'
  assert.throws(() => verifier.verify(changed), /checksum mismatch/)
  const wrongCount = structuredClone(original)
  wrongCount.manifest.counts.timeline++
  assert.throws(() => verifier.verify(wrongCount), /section count/)
  assert.deepEqual(
    original.payload.timeline.map((r) => r.offset),
    [1, 5]
  )
  assert.equal(original.payload.timeline[0].delivery.status, 'unknown')
  await publish(
    { ...event, _id: 7, kind: 'occurrence', definition: String(definitionId) },
    {
      ...event,
      _id: 8,
      kind: 'delivery',
      session: 'private-session',
      attempt: 'private-attempt',
      success: false,
    },
    {
      ...event,
      _id: 9,
      kind: 'delivery',
      session: 'private-session',
      attempt: 'second',
      success: true,
    },
    { ...event, _id: 10, kind: 'return' }
  )
  const revised = await calculate(store, scope)
  const next = await call('audit', { calculationId: revised._id })
  verify(next)
  assert.deepEqual(next.payload.timeline[0].delivery, {
    successes: 1,
    failures: 1,
    status: 'delivered',
  })
  assert.equal(next.payload.timeline.at(-1).fact.kind, 'return')
  assert.equal((await call('audit', ref)).payload.timeline.length, 2)
  const ro = await start(t, uri, true, true, __dirname, false, reportingUri)
  const readonly = await login(ro, 'north')
  verify((await readonly.post(path + 'audit', ref)).result)
  await readonly.post(path + 'handoff', request, 'READ_ONLY')
  await db.collection('alarmIssueHistory').insertMany(
    Array.from({ length: 1100 }, (_, i) => ({
      issueId,
      group1,
      version: i + 2,
      reason: 'x'.repeat(2000),
    }))
  )
  await call('audit', ref, 'AUDIT_LIMIT')
  await store
    .collection('reportSource')
    .updateOne({ _id: 'committed' }, { $set: { stream: 'replacement' } })
  await call('audit', ref, 'INCOMPLETE_EVIDENCE')
  await call('detail', ref, 'INCOMPLETE_EVIDENCE')
  await call('handoff', { ...ref, offset: 5 }, 'INCOMPLETE_EVIDENCE')
  assert.equal((await call('export', ref)).csv, csv)
  const disabled = await login(await start(t, uri, true), 'north')
  await disabled.post(path + 'summary', {}, 'DISABLED')
  const isolated = await login(
    await start(t, uri, false, false, __dirname, false, reportingUri),
    'north'
  )
  await isolated.post(path + 'audit', ref, 'DISABLED')
  await db
    .collection('roles')
    .updateOne({ name: 'north' }, { $set: { group1List: ['S02'] } })
  await call('audit', ref, 'NOT_FOUND')
  await call('detail', ref, 'NOT_FOUND')
})
test('alarm schema dry run, interrupted upgrade, repair and writer refusal', async (t) => {
  const { db, client, uri } = await replica(t)
  const { discover, migrate } = require('./alarm-schema')
  const cli = (action, name = db.databaseName, expected = 0, dbUri = uri) => {
    const result = require('node:child_process').spawnSync(
      process.execPath,
      ['alarm-schema.js', action, name],
      {
        cwd: __dirname,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, JS_ALARM_SCHEMA_URI: dbUri },
        timeout: 20000,
      }
    )
    assert.equal(result.status, expected, result.stderr + result.stdout)
    return result.stdout ? JSON.parse(result.stdout) : result.stderr
  }
  const processRow = {
    processName: 'CS_DATA_PROCESSOR',
    processInstanceNumber: 1,
    enabled: true,
    logLevel: 1,
    nodeNames: ['n1', 'n2'],
    activeNodeName: 'n1',
    softwareVersion: 'h6-fixture-v1',
  }
  await db
    .collection('processInstances')
    .replaceOne(
      { processName: 'CS_DATA_PROCESSOR', processInstanceNumber: 1 },
      processRow,
      { upsert: true }
    )
  const names = async () =>
    (await db.listCollections().toArray()).map((c) => c.name).sort()
  const original = await names()
  const dry = cli('--dry-run')
  assert.equal(dry.version, 0)
  assert.equal(dry.ready, false)
  assert.equal(dry.managedAllowed, false)
  assert.equal(dry.missing.length, 2)
  const rows = dry.compatibility.writers.filter(
    (w) =>
      w.processName === 'CS_DATA_PROCESSOR' && w.processInstanceNumber === 1
  )
  assert.deepEqual(
    rows.map((w) => [w.node, w.role, w.version, w.supported]),
    [
      ['n1', 'active', 'h6-fixture-v1', false],
      ['n2', 'standby', null, false],
    ]
  )
  assert.deepEqual(await names(), original)
  assert.match(cli('--apply', 'other', 1), /DATABASE_MISMATCH/)
  assert.deepEqual(await names(), original)
  const applied = cli('--apply')
  assert.equal(applied.ready, true)
  assert.equal(applied.managedAllowed, false)
  assert.equal(cli('--check-managed', db.databaseName, 2).managedAllowed, false)
  const markers = db.collection('alarmSchemaVersions')
  const stamp = await markers.findOne({ _id: 'schema' })
  assert.equal(stamp.version, 1)
  assert.deepEqual(cli('--apply'), applied)
  assert.deepEqual(await markers.findOne({ _id: 'schema' }), stamp)
  await db
    .collection('alarmIssueEvidence')
    .dropIndex('group1_1_source_1_performance._id_1')
  assert.equal((await discover(db)).ready, false)
  assert.equal((await migrate(db, true)).ready, true)
  await markers.updateOne({ _id: 'schema' }, { $set: { version: 20 } })
  await db.collection('alarmIssueEvidence').dropIndex('occurrenceId_1')
  assert.deepEqual(cli('--apply', db.databaseName, 2).conflicts, [
    'UNSUPPORTED_SCHEMA',
  ])
  assert.equal((await discover(db)).missing.length, 1)

  // Preflight duplicate keys before any DDL, then interrupt between
  // majority-committed builds and resume from the actual catalog.
  const legacy = client.db('legacy')
  const cases = legacy.collection('alarmIssues')
  await cases.insertOne({ ref: 'AM-142', number: 142 })
  const reports = legacy.collection('alarmIssueReports')
  const duplicate = { actor: 'a', submissionKey: 's' }
  await reports.insertMany([{ ...duplicate }, { ...duplicate }])
  const start = await migrate(legacy)
  assert.equal(start.missing.length, 19)
  assert.equal(start.initializeCounter, 142)
  assert.equal((await legacy.listCollections().toArray()).length, 2)
  assert.deepEqual(start.conflicts, [
    'alarmIssueReports.actor_1_submissionKey_1:DUPLICATE_KEY',
  ])
  assert.deepEqual(await migrate(legacy, true), start)
  assert.equal((await cases.indexes()).length, 1)
  await reports.deleteOne(duplicate)
  await assert.rejects(migrate(legacy, true, () => {
    throw new Error('INTERRUPTED')
  }), /INTERRUPTED/)
  const interrupted = await discover(legacy)
  assert.equal(interrupted.version, 0)
  assert(interrupted.missing.length < start.missing.length)
  assert.equal(
    await legacy.collection('alarmSchemaVersions').countDocuments(),
    0
  )
  assert.equal((await migrate(legacy, true)).ready, true)
  const counter = legacy.collection('alarmIssueCounters')
  assert.equal((await counter.findOne({ _id: 'AM' })).last, 142)
  await counter.updateOne({ _id: 'AM' }, { $set: { last: 300 } })
  await migrate(legacy, true)
  assert.equal((await counter.findOne({ _id: 'AM' })).last, 300)
  await counter.updateOne({ _id: 'AM' }, { $set: { last: 4 } })
  assert.deepEqual((await migrate(legacy, true)).conflicts, [
    'INVALID_ISSUE_COUNTER',
  ])
  assert.equal((await counter.findOne({ _id: 'AM' })).last, 4)
  const bad = client.db('conflicting')
  await bad.collection('alarmIssues').createIndex({ ref: 1 }, { sparse: true })
  const blocked = await migrate(bad, true)
  assert.deepEqual(blocked.conflicts, ['alarmIssues.ref_1:INDEX_CONFLICT'])
  assert.equal((await bad.listCollections().toArray()).length, 1)
  const reporting = client.db('alarm_reporting')
  assert.equal((await discover(reporting)).missing.length, 4)
  assert.equal((await migrate(reporting, true)).ready, true)
  assert.deepEqual(
    (await reporting.listCollections().toArray()).map((r) => r.name).sort(),
    ['alarmSchemaVersions', 'reportCalculations', 'reportFacts']
  )
  const shadow = client.db('alarmShadow')
  const cp = { _id: 'shadow', epoch: 3, version: 12, manifest: 'frozen' }
  await shadow.collection('checkpoint').insertOne(cp)
  assert.equal((await migrate(shadow, true)).ready, true)
  assert.deepEqual(await shadow.collection('checkpoint').findOne(), cp)
  assert.equal(await db.collection('managedAlarmOwners').countDocuments(), 0)
})

test('ownership tool previews, drains, resumes, reconciles and reverses only a quiet point', async (t) => {
  const { db, uri, client } = await replica(t)
  const { transfer } = require('./alarm-transfer')
  const { fixture } = require('./app/services/managed-transfer')
  const owners = db.collection('managedAlarmOwners'),
    rows = db.collection('managedAlarmOccurrences'),
    actions = db.collection('managedAlarmActions')
  const { state, token, capture, next } = transferPlan(41)
  const original = {
    _id: 41,
    group1: 'N01',
    mode: 'managed',
    epoch: 7,
    generation: 1,
    sequence: 0,
    ...state,
  }
  await owners.insertOne(original)
  const run = fixture(db)
  const preview = () => transfer(db, '--preview', token)
  const review = (token, { digest }) => ({
    ...token,
    digest,
    actor: 'reviewer',
    reason: 'Rehearsal',
  })
  await assert.rejects(
    transfer(db, '--preview', { ...token, point: { $ne: 0 } }),
    /INVALID_REQUEST/
  )
  await assert.rejects(
    transfer(db, '--preview', { ...token, group1: 'S02' }),
    /STALE_OWNER/
  )
  const dir = mkdtempSync(path.join(os.tmpdir(), 'alarm-transfer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  function cli(action, input, expected = 0, lab = true) {
    const file = path.join(dir, 'scope.json')
    writeFileSync(file, JSON.stringify(input))
    const result = require('node:child_process').spawnSync(
      process.execPath,
      ['alarm-transfer.js', action, 'alarm_test', file],
      {
        cwd: __dirname,
        encoding: 'utf8',
        timeout: 15000,
        env: {
          PATH: process.env.PATH,
          JS_ALARM_TRANSFER_URI: uri,
          ...(lab ? { NODE_TEST_CONTEXT: process.env.NODE_TEST_CONTEXT } : {}),
        },
      }
    )
    assert.equal(result.status, expected, result.stderr + result.stdout)
    return result.stdout ? JSON.parse(result.stdout) : result.stderr.trim()
  }
  assert.equal(cli('--preview', token, 2, false).blocked, true)
  const before = cli('--preview', token)
  assert.deepEqual(before, await preview())
  assert.equal(before.next, 'checkpoint')
  assert.deepEqual(await owners.findOne(), original)
  assert.equal(await actions.countDocuments(), 0)
  const row = managedRow(2)
  await run(token, 'enqueue', { kind: 'raise', row, offset: 1 })
  await assert.rejects(
    transfer(db, '--checkpoint', review(token, before)),
    /STALE_PREVIEW/
  )
  const pending = await preview()
  assert.equal(pending.counts.queued, 1)
  await owners.updateOne({ _id: 41 }, { $set: { 'queue.0.row.version': 2 } })
  const gap = await preview()
  assert(gap.blockers.includes('INPUT_GAP'))
  await assert.rejects(
    transfer(db, '--checkpoint', review(token, gap)),
    /UNREPRESENTABLE/
  )
  await owners.updateOne({ _id: 41 }, { $set: { 'queue.0.row.version': 1 } })
  const checkpoint = review(token, pending)
  const barrier = cli('--checkpoint', checkpoint)
  assert.equal(barrier.boundary, 1)
  assert.equal(barrier.after.counts.open, 1)
  assert.deepEqual(await transfer(db, '--checkpoint', checkpoint), barrier)
  await assert.rejects(run(token, 'finish'), /REVIEW_REQUIRED/)
  const stored = await rows.findOne({ _id: row._id })
  await rows.deleteOne({ _id: row._id })
  const missing = await preview()
  assert(missing.blockers.includes('OBLIGATION_GAP'))
  await assert.rejects(
    transfer(db, '--finish', review(token, missing)),
    /UNREPRESENTABLE/
  )
  await rows.insertOne(stored)
  const initial = await preview()
  assert.equal(initial.next, 'finish')
  await run(capture, 'buffer', {
    kind: 'return',
    offset: 2,
    id: row._id,
    at: new Date(),
  })
  await assert.rejects(
    transfer(db, '--finish', review(token, initial)),
    /STALE_PREVIEW/
  )
  const reopened = await MongoClient.connect(uri)
  t.after(() => reopened.close())
  const final = review(token, await preview())
  const commit = () => transfer(reopened.db(), '--finish', final)
  const [receipt, retry] = await Promise.all([commit(), commit()])
  assert.deepEqual(retry, receipt)
  assert.equal(receipt.replayed, 1)
  assert.equal(receipt.after.epoch, 8)
  assert.equal(receipt.after.applied, 2)
  assert.equal(receipt.after.counts.queued, 0)
  assert.equal(receipt.after.counts.unacknowledged, 1)
  assert.equal((await rows.findOne()).active, false)
  assert.equal(cli('--reconcile', next).matches, true)
  assert.deepEqual(cli('--finish', final), receipt)
  await assert.rejects(
    transfer(db, '--finish', { ...final, actor: 'other' }),
    /REVIEW_CONFLICT/
  )
  await assert.rejects(run(token, 'flush'), /STALE_OWNER/)
  assert.equal(
    await actions.countDocuments({
      action: 'finish',
      'review.actor': 'reviewer',
    }),
    1
  )
  await rows.updateOne(
    { _id: row._id },
    { $set: { acknowledged: true, latched: true } }
  )
  assert.equal((await transfer(db, '--reconcile', next)).matches, false)
  const back = { ...next, id: new ObjectId().toString() }
  const reverse = {
    ...state.cutover,
    id: back.id,
    epoch: 8,
    from: 'engine',
    to: 'legacy',
  }
  await owners.updateOne({ _id: 41 }, { $set: { cutover: reverse } })
  const inspect = () => transfer(db, '--preview', back)
  const latch = await inspect()
  assert(latch.blockers.includes('LATCH'))
  await assert.rejects(
    transfer(db, '--checkpoint', review(back, latch)),
    /UNREPRESENTABLE/
  )
  await rows.updateOne({ _id: row._id }, { $unset: { latched: 1 } })
  const controls = db.collection('managedAlarmControls')
  const binding = {
    _id: row.raised.rule.id,
    group1: 'N01',
    point: 41,
    generation: 1,
    epoch: 8,
    version: 1,
    mode: 'off',
  }
  await controls.insertOne(binding)
  await assert.rejects(run(back, 'begin'), /REVIEW_REQUIRED/)
  await owners.updateOne(
    { _id: 41 },
    { $set: { timers: [{ id: row._id }], releases: { a: 1 } } }
  )
  const unsafe = await inspect()
  assert(unsafe.blockers.includes('TIMER'))
  assert(unsafe.blockers.includes('MANAGED_RELEASE'))
  await owners.updateOne({ _id: 41 }, { $unset: { timers: 1, releases: 1 } })
  const quiet = await inspect()
  await transfer(db, '--checkpoint', review(back, quiet))
  for (const field of [
    'shelf',
    'service',
    'pending',
    'waiting',
    'shift',
    'mode',
  ]) {
    await controls.replaceOne(
      { _id: binding._id },
      { ...binding, [field]: field === 'mode' ? 'suppressed' : true }
    )
    const blocked = await inspect()
    assert(blocked.blockers.includes('IMPAIRMENT'))
    await assert.rejects(
      transfer(db, '--finish', review(back, blocked)),
      /UNREPRESENTABLE/
    )
    assert.equal((await owners.findOne()).epoch, 8)
  }
  await controls.replaceOne({ _id: binding._id }, binding)
  const restored = await transfer(db, '--finish', review(back, await inspect()))
  assert.equal(restored.writer, 'legacy')
  assert.equal(restored.currentEpoch, 9)
  assert.equal((await controls.findOne()).epoch, 9)
  assert.equal(
    (await transfer(db, '--reconcile', { ...back, epoch: 9, writer: 'legacy' }))
      .matches,
    true
  )
  await assert.rejects(run(back, 'flush'), /STALE_OWNER/)
  const live = client.db('production')
  await live.collection('managedAlarmOwners').insertOne(original)
  const denied = await transfer(live, '--checkpoint', checkpoint)
  assert.equal(denied.blocked, true)
  assert.deepEqual(
    await live.collection('managedAlarmOwners').findOne(),
    original
  )
})

test('ownership tool carries a returned latch and shelf across the forward barrier', async (t) => {
  const { db } = await replica(t)
  const { transfer } = require('./alarm-transfer')
  const { state, token, next } = transferPlan(41)
  const row = { ...managedRow(1), acknowledged: true, resetRequired: true }
  const shelf = { until: new Date(Date.now() + 60000), reason: 'Test' }
  const control = {
    _id: row.raised.rule.id,
    group1: token.group1,
    point: token.point,
    generation: token.generation,
    epoch: token.epoch,
    version: 1,
    mode: 'off',
    shelf,
  }
  await db.collection('managedAlarmOwners').insertOne({
    _id: token.point,
    group1: token.group1,
    generation: token.generation,
    epoch: token.epoch,
    mode: 'managed',
    sequence: 0,
    ...state,
  })
  const rows = db.collection('managedAlarmOccurrences')
  const controls = db.collection('managedAlarmControls')
  await rows.insertOne(row)
  await controls.insertOne(control)
  const preview = () => transfer(db, '--preview', token)
  const review = async () => ({
    ...token,
    actor: 'reviewer',
    reason: 'Preserve outstanding reset and shelf',
    digest: (await preview()).digest,
  })
  await transfer(db, '--checkpoint', await review())
  await controls.updateOne({ _id: control._id }, { $unset: { shelf: 1 } })
  assert((await preview()).blockers.includes('OBLIGATION_GAP'))
  await controls.replaceOne({ _id: control._id }, control)
  await rows.updateOne({ _id: row._id }, { $unset: { resetRequired: 1 } })
  assert((await preview()).blockers.includes('OBLIGATION_GAP'))
  await rows.replaceOne({ _id: row._id }, row)
  const receipt = await transfer(db, '--finish', await review())
  assert.equal(receipt.after.counts.latched, 1)
  assert.equal(receipt.after.counts.impaired, 1)
  assert.deepEqual(await rows.findOne(), { ...row, epoch: 8, audioEpoch: 7 })
  assert.deepEqual(await controls.findOne(), { ...control, version: 2, epoch: 8 })
  assert.equal((await transfer(db, '--reconcile', next)).matches, true)
})

async function archiveRegister(db) {
  const group1 = 'N01'
  const at = new Date('2026-01-01T12:00:00Z')
  const definitionId = new ObjectId()
  await db.collection('roles').updateOne(
    { name: 'north' },
    {
      $set: {
        reportAlarmIssues: true,
        editAlarmRegister: true,
        reviewAlarmIssues: false,
      },
    }
  )
  await db
    .collection('alarmPhilosophies')
    .insertOne({ group1, version: 1, state: 'approved', at })
  await db.collection('alarmDefinitions').insertOne({
    _id: definitionId,
    group1,
    pointKey: 41,
    condition: 'ON',
    version: 2,
    approvedVersion: 1,
    stagedVersion: 1,
    effectiveVersion: null,
  })
  await db.collection('alarmDefinitionRevisions').insertMany(
    [1, 2].map((version) => ({
      definitionId,
      version,
      group1,
      at,
      content: { policy: 1, response: 'Check "alarm"\nthen report' },
      state: version === 1 ? 'approved' : 'draft',
    }))
  )
}
async function archiveRows(db, name) {
  return db
    .collection(name)
    .find({}, { promoteValues: false })
    .sort({ _id: 1 })
    .toArray()
}
test('alarm configuration export restores version and permission references without runtime data', async (t) => {
  const { db, uri, client, container, copyIn } = await replica(t)
  await seed(db)
  await archiveRegister(db)
  await db.collection('alarmIssueEvidence').insertOne({ private: 'Evidence' })
  await db.collection('alarmAssessments').insertOne({ private: 'Assessment' })
  await db.collection('managedAlarmOwners').insertOne({ _id: 41, epoch: 7 })
  const dir = mkdtempSync(path.join(os.tmpdir(), 'alarm-config-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = path.join(dir, 'config.json')
  writeFileSync(
    config,
    JSON.stringify({
      mongoConnectionString: uri,
      mongoDatabaseName: db.databaseName,
    })
  )
  const exportConfig = () =>
    execFileSync(
      process.execPath,
      [path.resolve(__dirname, '../backup-mongo/backup-mongo.js'), config],
      {
        cwd: dir,
        timeout: 30000,
        env: {
          ...process.env,
          NODE_PATH: path.resolve(__dirname, 'node_modules'),
        },
      }
    )
  exportConfig()
  const names = [
    'roles',
    'users',
    'alarmPhilosophies',
    'alarmDefinitions',
    'alarmDefinitionRevisions',
  ]
  const out = path.join(dir, 'output')
  const fs = require('node:fs')
  assert.deepEqual(
    fs.readdirSync(out).sort(),
    [
      ...names.map((n) => n + '_insert.js'),
      'realtimeData_insert.js',
      'realtimeData_update.js',
      'protocolConnections_insert.js',
    ].sort()
  )
  copyIn(out, '/tmp/config')
  const restored = client.db('config_only')
  container(
    'mongosh',
    '--quiet',
    restored.databaseName,
    '--eval',
    names.map((n) => "load('/tmp/config/" + n + "_insert.js')").join(';')
  )
  for (const name of names)
    assert.deepEqual(
      await archiveRows(restored, name),
      await archiveRows(db, name)
    )
  assert.deepEqual(
    (await restored.listCollections().toArray()).map((c) => c.name).sort(),
    names.sort()
  )
  const user = await restored.collection('users').findOne({ username: 'north' })
  const role = await restored
    .collection('roles')
    .findOne({ _id: user.roles[0] })
  assert.equal(role.editAlarmRegister, true)
  assert.equal(role.reviewAlarmIssues, false)
  // Both project scripts must export the same register allowlist. Verify
  // the database tools' JSON round trip separately from the shell scripts.
  const register = names.filter((name) => name.startsWith('alarm'))
  for (const file of [
    'platform-linux/export_project.sh',
    'platform-windows/export_project.bat',
  ]) {
    const script = fs.readFileSync(
      path.resolve(__dirname, '../..', file),
      'utf8'
    )
    assert.deepEqual(
      script.match(/\b(?:managedAlarm|alarm)[A-Z]\w+/g)?.sort(),
      register
    )
    assert.match(script, /--jsonFormat=canonical/)
    assert.match(script, /users roles/)
  }
  for (const name of names) {
    const file = '/tmp/' + name + '.json'
    container(
      'mongoexport',
      '--quiet',
      '--db=alarm_test',
      '--collection=' + name,
      ...(register.includes(name) ? ['--jsonFormat=canonical'] : []),
      '--out=' + file
    )
    container(
      'mongoimport',
      '--quiet',
      '--stopOnError',
      '--db=project_only',
      '--collection=' + name,
      '--file=' + file
    )
    assert.deepEqual(
      await archiveRows(client.db('project_only'), name),
      await archiveRows(db, name)
    )
  }
  await db.collection('alarmDefinitionRevisions').deleteMany({})
  exportConfig()
  assert.equal(
    fs.statSync(path.join(out, 'alarmDefinitionRevisions_insert.js')).size,
    0
  )
})

test('alarm runtime restore resumes retained input and fences prior ownership on a clean replica', async (t) => {
  const source = await replica(t)
  const { db, client } = source
  await seed(db)
  await archiveRegister(db)
  await seedComparison(db)
  const base = await start(t, source.uri, true)
  const { issue } = await login(base, 'north')
  const request = {
    submissionKey: 'archive',
    begin: '2024-12-31T00:00:00Z',
    end: '2025-01-01T00:00:00Z',
    occurrenceId: reference70821.toString(),
    category: 'repeat',
    note: 'Recovery test',
  }
  const receipt = await issue('report', request)
  assert.equal(receipt.ref, 'AM-1')
  assert.ok(await db.collection('alarmIssueEvidence').countDocuments())
  const { fixture } = require('./app/services/managed-transfer')
  const { transfer } = require('./alarm-transfer')
  const { token, state, capture, next } = transferPlan(41)
  await db.collection('managedAlarmOwners').insertOne({
    _id: 41,
    mode: 'managed',
    group1: 'N01',
    epoch: 7,
    generation: 1,
    sequence: 0,
    ...state,
  })
  const run = fixture(db)
  const row = managedRow(2)
  const due = new Date('2026-01-01T12:00:00Z')
  await run(token, 'enqueue', { offset: 1, kind: 'raise', row })
  await run(token, 'enqueue', {
    offset: 2,
    kind: 'schedule',
    id: row._id,
    at: due,
  })
  const review = async (database) => ({
    ...token,
    digest: (await transfer(database, '--preview', token)).digest,
    actor: 'reviewer',
    reason: 'Restore rehearsal',
  })
  await transfer(db, '--checkpoint', await review(db))
  await run(capture, 'buffer', {
    offset: 3,
    kind: 'expire',
    timer: 2,
    id: row._id,
    at: due,
  })
  // A restored heartbeat identifies the last leader, never permission to run.
  await db.collection('processInstances').insertOne({
    processName: 'ALARM_PROCESSOR',
    processInstanceNumber: 1,
    enabled: true,
    logLevel: 1,
    nodeNames: ['old', 'standby'],
    activeNodeName: 'old',
    activeNodeKeepAliveTimeTag: due,
  })
  const pending = await review(db)
  const shadow = client.db('alarmShadow')
  // Synthetic shadow evidence exercises the epoch/version fence without a live reader.
  await shadow.collection('checkpoint').insertOne({
    _id: 'shadow',
    manifest: 'fixture',
    epoch: 4,
    version: 2,
    delivered: 0,
    inputs: 1,
    token: { _data: 'fixture' },
  })
  await shadow
    .collection('inputs')
    .insertOne({ _id: { _data: 'fixture' }, point: 41, sequence: 1, at: +due })
  await shadow
    .collection('decisions')
    .insertOne({ _id: 1, point: 41, sequence: 1 })
  const { drain } = require('./alarm-report')
  const reporting = client.db('alarm_reporting')
  const stream = 'fixture-v1'
  await reporting
    .collection('reportSource')
    .insertOne({ _id: 'committed', stream, through: 2 })
  await reporting.collection('reportEvents').insertMany(
    [1, 2].map((n) => ({
      _id: n,
      stream,
      kind: 'occurrence',
      group1: 'N01',
      occurrence: 'a' + n,
      at: due,
    }))
  )
  assert.equal(
    (await drain(reporting, { batch: 1, maxBatches: 1 })).remaining,
    1
  )

  // No more fixture writes. Copy all three databases, including indexes,
  // into a different container without running its schema seed.
  const target = await replica(t, false)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'alarm-restore-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const database of [db, shadow, reporting]) {
    const name = database.databaseName
    const dest = target.client.db(name)
    assert.equal((await dest.listCollections().toArray()).length, 0)
    const file = '/tmp/' + name + '.archive'
    source.container(
      'mongodump',
      '--quiet',
      '--db=' + name,
      '--archive=' + file
    )
    const local = path.join(dir, name)
    source.copyOut(file, local)
    target.copyIn(local, file)
    target.container(
      'mongorestore',
      '--quiet',
      '--stopOnError',
      '--archive=' + file
    )
    const collections = async (d) =>
      (await d.listCollections().toArray())
        .filter((c) => c.type === 'collection' && !c.name.startsWith('system.'))
        .map((c) => c.name)
        .sort()
    const names = await collections(database)
    assert.deepEqual(await collections(dest), names)
    for (const collection of names) {
      assert.deepEqual(
        await archiveRows(dest, collection),
        await archiveRows(database, collection),
        collection
      )
      const indexes = async (d) =>
        (await d.collection(collection).indexes()).sort((a, b) =>
          a.name.localeCompare(b.name)
        )
      assert.deepEqual(await indexes(dest), await indexes(database), collection)
    }
  }
  const restored = target.db
  const lease = await restored.collection('processInstances').findOne({
    processName: 'ALARM_PROCESSOR',
  })
  assert.equal(lease.activeNodeName, 'old')
  assert.deepEqual(lease.activeNodeKeepAliveTimeTag, due)
  const owner = await restored
    .collection('managedAlarmOwners')
    .findOne({ _id: 41 })
  assert.deepEqual(owner.timers, [{ id: row._id, due, offset: 2 }])
  assert.equal(owner.queue.length, 1)
  assert.deepEqual(await review(restored), pending)
  const finish = () => transfer(restored, '--finish', pending)
  const result = await finish()
  assert.deepEqual(await finish(), result)
  assert.equal(result.replayed, 1)
  assert.equal(result.after.counts.timers, 0)
  assert.equal(result.after.applied, 3)
  assert.equal((await transfer(restored, '--reconcile', next)).matches, true)
  await assert.rejects(fixture(restored)(token, 'flush'), /STALE_OWNER/)
  const expired = await restored
    .collection('managedAlarmOccurrences')
    .findOne({ _id: row._id })
  assert.equal(expired.active, false)
  assert.equal(expired.acknowledged, false)
  assert.deepEqual(expired.returnedAt, due)
  const fence = target.client.db('alarmShadow').collection('checkpoint')
  const prior = { _id: 'shadow', epoch: 4, version: 2 }
  assert.equal(
    (await fence.updateOne(prior, { $inc: { epoch: 1 } })).matchedCount,
    1
  )
  assert.equal(
    (await fence.updateOne(prior, { $inc: { version: 1 } })).matchedCount,
    0
  )
  const reports = target.client.db('alarm_reporting')
  assert.equal((await drain(reports)).remaining, 0)
  await drain(reports)
  assert.equal(await reports.collection('reportFacts').countDocuments(), 2)
  const recovered = await login(await start(t, target.uri, true), 'north')
  assert.deepEqual(await recovered.issue('report', request), receipt)
  assert.equal(
    (await recovered.issue('report', { ...request, submissionKey: 'later' }))
      .ref,
    'AM-2'
  )
})

// L1. Exercise the real HTTP and GraphQL entry points with a warmed polling
// cache. No cache invalidation, revocation refresh or deliberate sleep.
test('alarm actions require current rights and a live session', async (t) => {
  const { db, uri, client } = await replica(t)
  await seed(db)
  const roles = db.collection('roles')
  const points = db.collection('realtimeData')
  const alarms = db.collection('alarmsData')
  await points.insertOne({
    _id: -1,
    tag: 'BEEP',
    value: 1,
    beepType: 2,
    beepGroup1List: ['N01', 'S02'],
  })
  await roles.updateOne(
    { name: 'all' },
    { $set: { ackEvents: true, disableAlarms: true, reportAlarmIssues: true } }
  )
  const shared = { JS_JWT_SECRET: randomUUID() }
  const serve = () => start(t, uri, true, false, __dirname, true, '', shared)
  const base = await serve()
  const peer = await serve()
  const operator = await login(base, 'all')
  const cookie = operator.cookie()
  const gql = async (field, code) => {
    const response = await fetch(base + '/apollo', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'mutation { ' + field + ' { ok } }' }),
    })
    const result = await response.json()
    assert.equal(result.errors?.[0]?.extensions.code, code)
  }
  const ackAll = 'ackAlarms(action: ACK_ALL_ALARMS)'
  const silence = 'ackAlarms(action: SILENCE_BEEP)'
  const beep = async () => (await points.findOne({ _id: -1 })).beepGroup1List
  const count = () => alarms.countDocuments({ ack: 0 })
  const initial = await count()
  await operator.list()
  await roles.updateOne(
    { name: 'all' },
    { $set: { ackAlarms: false, ackEvents: false, disableAlarms: false } }
  )
  assert.equal(
    await operator.ack(
      reference70821,
      Acknowledge.AckOneAlarm | Acknowledge.SilenceBeep
    ),
    StatusCode.BadUserAccessDenied
  )
  assert.equal(
    await operator.ack(null, Acknowledge.AckAllEvents),
    StatusCode.BadUserAccessDenied
  )
  const mixed = await operator.post('/Invoke/', {
    ServiceId: 671,
    Body: {
      RequestHeader: { RequestHandle: 1, Timestamp: new Date() },
      NodesToWrite: [
        {
          NodeId: { Id: 1, IdType: 0, Namespace: 2 },
          AttributeId: 5,
          Value: { _Properties: { alarmDisabled: true } },
        },
        {
          NodeId: { Id: 1, IdType: 0, Namespace: 2 },
          AttributeId: '100000004',
          Value: { Type: 27, Body: Acknowledge.AckAllAlarms },
        },
      ],
    },
  })
  assert.equal(
    mixed.Body.ResponseHeader.ServiceResult,
    StatusCode.BadUserAccessDenied
  )
  assert.notEqual((await points.findOne({ _id: 1 })).alarmDisabled, true)
  await gql(ackAll, 'FORBIDDEN')
  await gql(silence, 'FORBIDDEN')
  await gql('ackEvents(action: ACK_ALL_EVENTS)', 'FORBIDDEN')
  await gql(
    'updateTagProperties(tagOrId: "OIL", properties: { alarmDisabled: true })',
    'FORBIDDEN'
  )
  assert.equal(await count(), initial)
  assert.deepEqual(await beep(), ['N01', 'S02'])

  // A primary lookup failure must never grant access from a cached role.
  await roles.updateOne(
    { name: 'all' },
    { $set: { ackAlarms: true, group1List: ['N01'] } }
  )
  const admin = client.db('admin')
  await admin.command({
    configureFailPoint: 'failCommand',
    mode: 'alwaysOn',
    data: {
      failCommands: ['aggregate'],
      namespace: 'alarm_test.users',
      errorCode: 50,
    },
  })
  try {
    assert.equal(
      await operator.ack(reference70821),
      StatusCode.BadServerNotConnected
    )
    await gql(silence, 'SERVICE_UNAVAILABLE')
    await operator.managed('overview', {}, 'UNAVAILABLE')
  } finally {
    await admin.command({ configureFailPoint: 'failCommand', mode: 'off' })
  }
  assert.equal(await count(), initial)
  assert.deepEqual(await beep(), ['N01', 'S02'])
  const south = await alarms.findOne({ group1: 'S02', ack: 0 })
  assert.equal(
    await operator.ack(south._id, Acknowledge.AckOneAlarm, 2),
    StatusCode.BadNodeIdInvalid
  )
  await operator.graphql(
    'mutation { mute: ' + silence + ' { ok } confirm: ' + ackAll + ' { ok } }'
  )
  assert.deepEqual(await beep(), ['S02'])
  assert.equal(await count(), 1)
  assert.equal((await alarms.findOne({ _id: south._id })).ack, 0)
  assert.equal((await points.findOne({ _id: 2 })).alarmed, true)

  // A token version change must reject a previously accepted request even
  // while the old version is still cached on this server.
  const north = await login(base, 'north')
  await north.list()
  await db
    .collection('users')
    .updateOne({ username: 'north' }, { $inc: { tokenVersion: 1 } })
  assert.equal(await north.ack(), StatusCode.BadIdentityTokenRejected)

  const deleted = await login(base, 'reporter')
  await deleted.list()
  await db.collection('users').deleteOne({ username: 'reporter' })
  assert.equal(await deleted.ack(), StatusCode.BadIdentityTokenRejected)

  // A committed sign-out on the other server is authoritative immediately.
  const response = await fetch(peer + '/Invoke/auth/signout', {
    method: 'POST',
    headers: { cookie },
  })
  assert.equal(response.status, 200)
  assert.equal(await operator.ack(), StatusCode.BadIdentityTokenRejected)
  assert.equal(await count(), 1)
  assert.deepEqual(await beep(), ['S02'])
})

// K4. An unmodified pre-alarm-management server shares the database with the
// current server. Legacy points and managed points coexist in two stations
// with three operating positions. Run with ALARM_LEGACY_ROOT set.
test(
  'older clients share mixed ownership, stations and positions',
  { skip: !legacyServer && 'Set ALARM_LEGACY_ROOT to the reference tree' },
  async (t) => {
    const { db, uri } = await replica(t)
    await seed(db)
    await managedSeed(db)
    await audioFixture(db)
    const roles = db.collection('roles')
    await roles.updateMany(
      { name: { $in: ['north', 'all'] } },
      { $set: { reportAlarmIssues: true } }
    )
    // The processors keep writing legacy outputs for managed points.
    const managedPoint = (_id, group1) => ({
      _id,
      tag: 'TEST-' + _id,
      group1,
      type: 'digital',
      origin: 'supervised',
      isEvent: true,
      alarmed: true,
      value: 1,
      stateTextFalse: 'OFF',
      valueString: 'ON',
    })
    await db
      .collection('realtimeData')
      .insertMany([managedPoint(41, 'N01'), managedPoint(42, 'S02')])
    await db.collection('alarmsData').insertMany(
      [41, 42].map((pointKey) => ({
        tag: 'TEST-' + pointKey,
        pointKey,
        group1: pointKey === 42 ? 'S02' : 'N01',
        type: 'digital',
        active: true,
        ack: 0,
        timeTag: new Date(Date.UTC(2026, 11, 14, 15, pointKey - 40)),
        priority: 1,
      }))
    )
    // Servers that share sessions share JS_JWT_SECRET. Without it each
    // process signs with its own random secret and refuses the other's tokens.
    const shared = { JS_JWT_SECRET: randomUUID() }
    const current = await start(
      t,
      uri,
      true,
      false,
      __dirname,
      true,
      '',
      shared
    )
    const reference = await start(
      t,
      uri,
      false,
      false,
      legacyServer,
      false,
      '',
      shared
    )
    const users = {}
    for (const name of ['north', 'all', 'reviewer'])
      users[name] = {
        now: await login(current, name),
        old: await login(reference, name),
      }
    const alarms = db.collection('alarmsData')
    const beep = () => db.collection('realtimeData').findOne({ _id: -1 })
    const managedNames = [
      'managedAlarmOwners',
      'managedAlarmOccurrences',
      'managedAlarmControls',
      'managedAlarmSnapshots',
    ]
    const managedState = () =>
      Promise.all(
        managedNames.map((name) =>
          db.collection(name).find().sort({ _id: 1 }).toArray()
        )
      )
    const tones = async (user = users.all.now) =>
      Object.fromEntries(
        (await user.managed('overview')).audio.map((d) => [
          d.route,
          d.point.beepType,
        ])
      )
    const rows = (result) =>
      result.alarms.map((a) => [a._id, a.tag, a.group1, a.ack, a.active])

    await t.test(
      'both servers return the same scoped legacy list',
      async () => {
        for (const name of Object.keys(users)) {
          const [now, old] = [
            await users[name].now.list(),
            await users[name].old.list(),
          ]
          assert.deepEqual(rows(now), rows(old), name)
          const stations = new Set(now.alarms.map((a) => a.group1))
          assert.deepEqual(
            [...stations].sort(),
            name === 'all' ? ['N01', 'S02'] : ['N01']
          )
        }
        assert(
          (await users.north.old.list()).alarms.some((a) => a.tag === 'TEST-41')
        )
      }
    )

    const managedBefore = await managedState()
    await t.test(
      'older acknowledgements stay legacy and station scoped',
      async () => {
        const south = await alarms.findOne({ group1: 'S02', pointKey: 2 })
        const outside = {}
        for (const side of ['now', 'old'])
          outside[side] = await users.north[side].ack(
            south._id,
            Acknowledge.AckOneAlarm,
            2
          )
        t.diagnostic('Out-of-station point ack: ' + JSON.stringify(outside))
        assert.equal(await alarms.countDocuments({ group1: 'S02', ack: 0 }), 2)
        assert.equal(
          await users.reviewer.old.ack(reference70821),
          StatusCode.BadUserAccessDenied
        )
        assert.equal(
          await users.north.old.ack(null, Acknowledge.AckAllAlarms),
          StatusCode.GoodNoData
        )
        assert.equal(await alarms.countDocuments({ group1: 'N01', ack: 0 }), 0)
        assert.equal(await alarms.countDocuments({ group1: 'S02', ack: 0 }), 2)
        assert.equal(
          await users.all.old.ack(south._id, Acknowledge.AckOneAlarm, 2),
          StatusCode.GoodNoData
        )
        assert.equal(await alarms.countDocuments({ group1: 'S02', ack: 0 }), 1)
        // Legacy acknowledgement of a managed point's legacy row leaves the
        // managed obligation, owner fence and snapshots untouched.
        assert.deepEqual(await managedState(), managedBefore)
        assert.deepEqual(
          rows(await users.all.now.list()),
          rows(await users.all.old.list())
        )
      }
    )

    await t.test(
      'silence on one position or station never crosses over',
      async () => {
        assert.deepEqual(await tones(), { north: 2, backup: 1, south: 2 })
        // An older client silences only its own station's legacy demand.
        assert.equal(
          await users.north.old.ack(null, Acknowledge.SilenceBeep),
          StatusCode.GoodNoData
        )
        const legacy = await beep()
        assert.deepEqual(legacy.beepGroup1List, ['S02'])
        assert.equal(legacy.value, 1)
        assert.deepEqual(await tones(), { north: 2, backup: 0, south: 2 })
        // A managed silence on one position changes neither the other
        // positions nor the legacy beep point older clients read.
        const north = (await users.north.now.managed('overview')).audio.find(
          (d) => d.route === 'north'
        )
        await users.north.now.managed('silence', {
          route: north.route,
          generation: north.generation,
        })
        assert.deepEqual(await tones(), { north: 0, backup: 0, south: 2 })
        assert.deepEqual(await beep(), legacy)
        assert.equal(
          await users.all.old.ack(null, Acknowledge.SilenceBeep),
          StatusCode.GoodNoData
        )
        assert.equal((await beep()).value, 0)
        assert.deepEqual(await tones(), { north: 0, backup: 0, south: 1 })
        assert.deepEqual(await managedState(), managedBefore)
      }
    )

    await t.test(
      'an issue failure in one station leaves the rest running',
      async () => {
        const south = await alarms.findOne({ group1: 'S02', pointKey: 2 })
        const request = (key, occurrenceId) => ({
          submissionKey: key,
          begin: '2026-12-14T00:00:00Z',
          end: '2026-12-15T00:00:00Z',
          occurrenceId: String(occurrenceId),
          category: 'repeat',
          note: 'K4',
        })
        await db.command({
          collMod: 'alarmIssueReports',
          validator: { group1: { $ne: 'S02' } },
        })
        try {
          const [, north] = await Promise.all([
            users.all.now.post(
              '/Invoke/auth/alarmIssues/report',
              request('south', south._id),
              'UNAVAILABLE'
            ),
            users.north.now.issue('report', request('north', reference70821)),
          ])
          assert.equal(north.ref, 'AM-1')
          // Live, managed and older paths keep working during the failure.
          assert.equal(
            await users.all.old.ack(south._id, Acknowledge.AckOneAlarm, 2),
            StatusCode.GoodNoData
          )
          assert(rows(await users.all.old.list()).length)
          assert((await users.all.now.managed('overview')).audio.length)
          await users.all.now.issue(
            'receipt',
            { submissionKey: 'south' },
            'NOT_FOUND'
          )
        } finally {
          await db.command({ collMod: 'alarmIssueReports', validator: {} })
        }
        const retry = await users.all.now.issue(
          'report',
          request('south', south._id)
        )
        assert.equal(retry.ref, 'AM-2')
      }
    )

    await t.test('rights follow session changes on both servers', async () => {
      const until = async (label, check) => {
        for (let i = 0; i < 150; i++) {
          if (await check()) return
          await delay(100)
        }
        assert.fail('Timeout waiting for ' + label)
      }
      await alarms.updateMany({}, { $set: { ack: 0 } })
      const south = await alarms.findOne({ group1: 'S02', pointKey: 2 })
      // Warm both rights caches, then change both roles.
      for (const side of ['now', 'old']) {
        await users.north[side].list()
        await users.all[side].list()
      }
      await roles.updateOne({ name: 'north' }, { $set: { ackAlarms: false } })
      await roles.updateOne({ name: 'all' }, { $set: { group1List: ['N01'] } })
      const changed = performance.now()
      assert.equal(
        await users.north.now.ack(reference70821),
        StatusCode.BadUserAccessDenied
      )
      assert.equal(
        await users.all.now.ack(south._id, Acknowledge.AckOneAlarm, 2),
        StatusCode.BadNodeIdInvalid
      )
      assert.equal((await alarms.findOne({ _id: south._id })).ack, 0)
      // Managed actions and audio read rights afresh on every request.
      await users.north.now.managed(
        'prepare',
        { targets: [{ id: managedRow(1)._id, version: 1 }] },
        'FORBIDDEN'
      )
      assert.deepEqual(Object.keys(await tones()), ['north', 'backup'])
      // Both list endpoints and the reference writer retain the polling cache.
      await delay(Math.max(0, 10500 - (performance.now() - changed)))
      for (const side of ['now', 'old']) {
        assert.equal(
          await users.north[side].ack(reference70821),
          StatusCode.BadUserAccessDenied,
          side
        )
        await users.all[side].ack(south._id, Acknowledge.AckOneAlarm, 2)
        assert.equal((await alarms.findOne({ _id: south._id })).ack, 0, side)
        assert(
          (await users.all[side].list()).alarms.every(
            (a) => a.group1 === 'N01'
          ),
          side
        )
      }
      assert.equal(
        await users.all.now.ack(south._id, Acknowledge.AckOneAlarm, 2),
        StatusCode.BadNodeIdInvalid
      )
      // Reporting is a separate right and keeps working.
      assert.equal(
        (
          await users.north.now.issue('report', {
            submissionKey: 'still-reporting',
            begin: '2026-12-14T00:00:00Z',
            end: '2026-12-15T00:00:00Z',
            occurrenceId: String(reference70821),
            category: 'repeat',
          })
        ).ref,
        'AM-3'
      )
      // A session from either version works on the other. Signing out on
      // either server ends it on both.
      const crossed = {}
      for (const [from, to, base] of [
        ['now', 'old', reference],
        ['old', 'now', current],
      ]) {
        const other = await login(base, 'all', users.all[from].cookie())
        assert.equal(await other.ack(), StatusCode.GoodNoData)
        const out = await fetch(
          (from === 'now' ? current : reference) + '/Invoke/auth/signout',
          { method: 'POST', headers: { cookie: users.all[from].cookie() } }
        )
        assert.equal(out.status, 200)
        assert.equal(
          await users.all[from].ack(),
          StatusCode.BadIdentityTokenRejected
        )
        const signedOut = performance.now()
        if (to === 'now')
          assert.equal(await other.ack(), StatusCode.BadIdentityTokenRejected)
        else
          await until(
            'revocation ' + from + '->' + to,
            async () =>
              (await other.ack()) === StatusCode.BadIdentityTokenRejected
          )
        crossed[from + '->' + to] = Math.round(performance.now() - signedOut)
      }
      t.diagnostic(
        'Cross-version sign-out applied after ms: ' + JSON.stringify(crossed)
      )
      // Only the reference server may still have cached the old version.
      await users.north.now.list()
      await db
        .collection('users')
        .updateOne({ username: 'north' }, { $inc: { tokenVersion: 1 } })
      assert.equal(
        await users.north.now.ack(reference70821),
        StatusCode.BadIdentityTokenRejected
      )
      await until('reference token version', async () =>
        (await users.north.old.ack(reference70821)) === StatusCode.BadIdentityTokenRejected
      )
      const again = await login(reference, 'north')
      assert.equal(
        await again.ack(reference70821),
        StatusCode.BadUserAccessDenied
      )
      await users.reviewer.now.managed(
        'prepare',
        { targets: [{ id: managedRow(1)._id, version: 1 }] },
        'FORBIDDEN'
      )
    })
  }
)

async function mongoMember(t, setName) {
  const socket = createServer().listen(0, host)
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise((resolve) => socket.close(resolve))
  const id = execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--network',
      'host',
      'mongo:8.0',
      'mongod',
      '--bind_ip',
      host,
      '--port',
      String(port),
      '--replSet',
      setName,
    ],
    { encoding: 'utf8' }
  ).trim()
  t.after(() => execFileSync('docker', ['rm', '-fv', id]))
  const address = host + ':' + port
  const uri = 'mongodb://' + address + '/alarm_test?directConnection=true'
  const client = await MongoClient.connect(uri, {
    serverSelectionTimeoutMS: 15000,
  })
  t.after(() => client.close())
  return { id, port, uri, address, db: client.db(), admin: client.db('admin') }
}

test('live reporting exporter fences and resumes on an isolated secondary', async (t) => {
  const sink = await replica(t, false)
  const report = sink.client.db('alarm_reporting')
  const heads = report.collection('reportSource')
  const events = report.collection('reportEvents')
  const head = () => heads.findOne({ _id: 'committed' })
  const wait = async (fn) => {
    for (let i = 0; i < 300; i++) {
      if (await fn()) return
      await delay(100)
    }
    assert.fail('export timeout ' + log)
  }
  let log = ''
  const member = () => mongoMember(t, 'exportTest')
  const primary = await member(),
    reader = await member()
  await primary.admin.command({
    replSetInitiate: {
      _id: 'exportTest',
      members: [
        { _id: 0, host: primary.address },
        { _id: 1, host: reader.address, votes: 0, priority: 0 },
      ],
    },
  })
  await wait(async () =>
    (await primary.admin.command({ hello: 1 })).isWritablePrimary
  )
  await wait(async () => {
    const h = await reader.admin.command({ hello: 1 })
    return h.secondary && h.lastWrite?.majorityOpTime?.ts
  })
  const dir = mkdtempSync(path.join(os.tmpdir(), 'export-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const route = { group1: 'N01', position: 'north' }
  const config = {
    stream: 'live',
    legacy: [route],
    evidence: true,
    managed: [
      { ...route, definition: 'sensor', point: 41, generation: 1, revision: 3 },
    ],
  }
  const startExport = (manifest = config, uri = reader.uri) => {
    const file = path.join(dir, randomUUID())
    writeFileSync(file, JSON.stringify(manifest))
    const child = spawn(process.execPath, ['alarm-export.js', file], {
      cwd: __dirname,
      env: {
        JS_ALARM_EXPORT_URI: uri,
        JS_ALARM_REPORT_URI: sink.uri.replace(
          '/alarm_test?',
          '/alarm_reporting?'
        ),
      },
    })
    child.output = ''
    for (const pipe of [child.stdout, child.stderr])
      pipe.on('data', (data) => {
        log += data
        child.output += data
      })
    t.after(() => child.kill('SIGKILL'))
    return child
  }
  const refused = async (child, reason) => {
    await wait(() => child.exitCode !== null)
    assert.equal(child.exitCode, 1, child.output)
    assert.match(child.output, reason)
  }
  await refused(
    startExport(config, primary.uri),
    /DEDICATED_SECONDARY_REQUIRED/
  )
  assert.equal(await head(), null)
  const first = startExport()
  await wait(async () => (await head())?.through === 0)
  const alarms = primary.db.collection('alarmsData')
  const at = new Date()
  const alarm = {
    group1: 'N01',
    pointKey: 41,
    active: true,
    ack: 0,
    timeTag: at,
  }
  await alarms.insertOne({ ...alarm, group1: 'other' })
  const { insertedId: _id } = await alarms.insertOne(alarm)
  await wait(async () => (await head()).through === 2)
  first.kill('SIGKILL')
  await once(first, 'exit')
  await refused(startExport({ ...config, legacy: [] }), /SOURCE_CHANGED/)
  const a = startExport(),
    b = startExport()
  await wait(() => [a, b].every((c) => c.output.includes('exporter starting')))
  await alarms.updateOne(
    { _id },
    { $set: { active: false, timeTagNormal: new Date() } }
  )
  await alarms.updateOne(
    { _id },
    { $set: { ack: 1, timeTagAck: new Date(), ackUser: 'private' } }
  )
  await wait(async () => (await head()).through === 4)
  await wait(() => a.exitCode !== null || b.exitCode !== null)
  await refused(a.exitCode !== null ? a : b, /STALE_EXPORTER/)
  const writer = a.exitCode === null ? a : b
  const occurrence = 'sensor/1/1'
  const raised = {
    occurrence,
    point: 41,
    generation: 1,
    at: +at,
    rule: { id: 'sensor', revision: 3 },
  }
  const rows = primary.db.collection('managedAlarmOccurrences')
  await rows.insertOne({
    _id: occurrence,
    ...route,
    raised,
    active: true,
    presentedAt: at,
  })
  await primary.db.collection('managedAlarmActions').insertOne({
    _id: 'control',
    action: 'control',
    ...route,
    definition: 'sensor',
    revision: 3,
    at,
    events: [
      { action: 'unshelve' },
      { action: 'presented', occurrence, raised },
    ],
  })
  await rows.updateOne(
    { _id: occurrence },
    { $set: { acknowledged: true, ackAt: new Date() } }
  )
  const evidence = primary.db.collection('alarmReportEvidence')
  await evidence.insertMany([
    {
      ...route,
      occurrence,
      generation: 1,
      kind: 'delivery',
      session: 'one',
      attempt: 'one',
      success: true,
      at,
    },
    {
      ...route,
      kind: 'coverage',
      at,
      end: new Date(+at + 10000),
      staffed: true,
    },
  ])
  await wait(async () => (await head()).through === 11)
  const { drain } = require('./alarm-report')
  assert.equal((await drain(report)).offset, 11)
  const facts = report.collection('reportFacts')
  for (const [kind, expected] of Object.entries({
    occurrence: 2,
    presentation: 2,
    return: 1,
    ack: 2,
    suppression: 1,
    delivery: 1,
    coverage: 1,
  }))
    assert.equal(
      await facts.countDocuments({ 'fact.kind': kind }),
      expected,
      kind
    )
  assert.equal(await events.countDocuments({ ackUser: { $exists: true } }), 0)
  const before = await head()
  await events.insertOne({ _id: 12, stream: 'conflict' })
  await evidence.insertOne({
    ...route,
    kind: 'gap',
    at,
    end: new Date(+at + 1000),
  })
  await refused(writer, /STORE_ERROR/)
  assert.deepEqual(await head(), before)
  await refused(startExport(), /INCONSISTENT_JOURNAL/)
  await events.deleteOne({ _id: 12 })
  const restart = startExport()
  await wait(async () => (await head()).through === 12)
  assert.equal((await drain(report)).offset, 12)
  await alarms.drop()
  await refused(restart, /SOURCE_GAP/)
  assert.equal((await head()).through, 12)
})

test('shared reporting store uses alarm_reporting on the JSON-SCADA server', async (t) => {
  const { db, client, uri } = await replica(t)
  await seed(db)
  await db
    .collection('roles')
    .updateOne({ name: 'north' }, { $set: { auditAlarmIssues: true } })
  const report = client.db('alarm_reporting')
  const head = () =>
    report.collection('reportSource').findOne({ _id: 'committed' })
  const dir = mkdtempSync(path.join(os.tmpdir(), 'shared-report-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = path.join(dir, 'json-scada.json')
  writeFileSync(
    config,
    JSON.stringify({
      mongoConnectionString: uri,
      mongoDatabaseName: 'alarm_test',
    })
  )
  const env = (extra = {}) => ({
    PATH: process.env.PATH,
    JS_CONFIG_FILE: config,
    ...extra,
  })
  const run = (...args) => {
    const r = require('node:child_process').spawnSync(process.execPath, args, {
      cwd: __dirname,
      env: env(),
      encoding: 'utf8',
      timeout: 60000,
    })
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  // Without JS_ALARM_SCHEMA_URI the tool opens the named database there.
  assert.equal(run('alarm-schema.js', '--apply', 'alarm_reporting').ready, true)

  let log = ''
  const exporter = (extra = {}) => {
    const file = path.join(dir, randomUUID())
    const route = { group1: 'N01', position: 'north' }
    writeFileSync(file, JSON.stringify({ stream: 'shared', legacy: [route] }))
    const child = spawn(process.execPath, ['alarm-export.js', file], {
      cwd: __dirname,
      env: env(extra),
    })
    for (const pipe of [child.stdout, child.stderr])
      pipe.on('data', (data) => (log += data))
    t.after(() => child.kill('SIGKILL'))
    return child
  }
  const wait = async (fn) => {
    for (let i = 0; i < 300; i++) {
      if (await fn()) return
      await delay(100)
    }
    assert.fail('shared export timeout ' + log)
  }
  // One explicit URI is a configuration error, never a silent shared mode.
  const half = exporter({ JS_ALARM_EXPORT_URI: uri })
  const [code] = await once(half, 'exit')
  assert.equal(code, 1)
  assert.match(log, /USAGE/)
  assert.equal(await head(), null)

  const live = exporter()
  await wait(async () => (await head())?.through === 0)
  const at = new Date()
  const alarm = {
    group1: 'N01',
    pointKey: 41,
    active: true,
    ack: 0,
    timeTag: at,
  }
  const alarms = db.collection('alarmsData')
  await alarms.insertOne({ ...alarm, group1: 'other' })
  await alarms.insertOne(alarm)
  await wait(async () => (await head()).through === 2)
  live.kill('SIGTERM')
  await once(live, 'exit')

  // The worker and the calculation also default to the shared store.
  assert.equal(run('alarm-report.js').offset, 2)
  const begin = new Date(Math.floor(+at / 600000) * 600000)
  const request = path.join(dir, 'request.json')
  writeFileSync(
    request,
    JSON.stringify({
      group1: 'N01',
      position: 'north',
      begin: begin.toISOString(),
      end: new Date(+begin + 600000).toISOString(),
    })
  )
  const { id } = run('alarm-report.js', '--calculate', request)
  assert.equal(
    await report.collection('reportCalculations').countDocuments({ _id: id }),
    1
  )

  const reportingUri = uri.replace('/alarm_test?', '/alarm_reporting?')
  const shared = await start(t, uri, true, false, __dirname, false, '', {
    JS_ALARM_PERFORMANCE: 'true',
  })
  const user = await login(shared, 'north')
  const summary = await user.post('/Invoke/auth/alarmPerformance/summary', {})
  assert.deepEqual(
    summary.result.items.map((c) => c._id),
    [id]
  )
  // "false" disables the API even when a separate store is configured.
  const off = await start(t, uri, true, false, __dirname, false, reportingUri, {
    JS_ALARM_PERFORMANCE: 'false',
  })
  await (
    await login(off, 'north')
  ).post('/Invoke/auth/alarmPerformance/summary', {}, 'DISABLED')
})

test('live reporting routes keep demand and delivery distinct', () => {
  const { routes, translate } = require('./alarm-export')
  const { normalize } = require('./alarm-report')
  const group1 = 'N01'
  const route = { group1, position: 'north' }
  assert.throws(
    () => routes({ stream: 'one', legacy: [route, route] }),
    /INVALID_ROUTE/
  )
  const config = routes({
    stream: 'one',
    legacy: [route, { group1, position: 'backup' }],
    managed: [
      { ...route, definition: 'pump', point: 41, generation: 2, revision: 3 },
    ],
  })
  const change = {
    ns: { coll: 'alarmsData' },
    operationType: 'insert',
    wallTime: new Date(2000),
    fullDocument: {
      _id: new ObjectId(),
      group1,
      pointKey: 41,
      timeTag: new Date(1000),
      active: false,
      ack: 0,
    },
  }
  const facts = () => translate(change, config).map((e) => normalize(e).fact)
  const [qualification, ...demands] = facts()
  assert.equal(qualification.momentary, true)
  assert.equal(+qualification.at, 1000)
  assert.deepEqual(
    demands.map((d) => [d.kind, d.position, +d.at]),
    [
      ['presentation', 'north', 2000],
      ['presentation', 'backup', 2000],
    ]
  )
  change.operationType = 'update'
  change.updateDescription = { updatedFields: { ack: 1 }, removedFields: [] }
  assert.throws(facts, /INVALID_EVENT/)
  change.updateDescription.updatedFields.timeTagAck = new Date(3000)
  assert.deepEqual(facts().map((e) => e.kind), ['ack', 'ack'])
  change.updateDescription.removedFields.push('group1')
  assert.throws(facts, /ROUTE_CHANGED/)
  change.operationType = 'insert'
  change.ns.coll = 'managedAlarmActions'
  change.fullDocument = {
    _id: 'control',
    action: 'control',
    group1,
    definition: 'pump',
    revision: 4,
    at: new Date(4000),
    events: [],
  }
  assert.throws(facts, /ROUTE_CHANGED/)
  change.fullDocument.revision = 3
  const occurrence = 'pump/2/1'
  change.fullDocument.events.push({
    action: 'cleared',
    occurrence,
    raised: {
      occurrence,
      point: 41,
      generation: 2,
      rule: { id: 'pump', revision: 3 },
    },
    sample: { active: false, at: new Date(3500) },
  })
  assert.deepEqual(facts(), [
    { kind: 'return', group1, occurrence, at: new Date(3500) },
  ])
})

test('production ownership preflight checks roster, plan, projection and outstanding demands', async (t) => {
  const { client, uri } = await replica(t, false)
  const db = client.db('production')
  const { transfer } = require('./alarm-transfer')
  const { baseline } = require('./app/services/managed-configuration')
  const { token, state } = transferPlan(41)
  const point = {
    _id: 41,
    group1: 'N01',
    tag: 'TEST',
    pointGeneration: 1,
    origin: 'supervised',
    type: 'digital',
    alarmState: 1,
  }
  const owner = {
    _id: 41,
    generation: 1,
    group1: 'N01',
    mode: 'legacy',
    epoch: 7,
    sequence: 0,
    ...state,
    baseline: baseline(point),
    timers: [],
    queue: [],
  }
  const preview = () => transfer(db, '--preview', token)
  const points = db.collection('realtimeData')
  const owners = db.collection('managedAlarmOwners')
  await points.insertOne(point)
  await owners.insertOne(owner)
  await db.collection('processInstances').insertOne({
    processName: 'CS_DATA_PROCESSOR',
    processInstanceNumber: 1,
    enabled: true,
    activeNodeName: 'n1',
    nodeNames: ['n1', 'n2'],
    softwareVersion: 'build',
    activeNodeKeepAliveTimeTag: new Date(),
  })
  const evidence = db.collection('alarmWriterEvidence')
  const record = (node) => ({
    _id: JSON.stringify(['CS_DATA_PROCESSOR', 1, node]),
    version: 'build',
    sha256: 'a'.repeat(64),
    observedAt: new Date(),
    capability: 'alarm-ownership-v1',
    supported: true,
  })
  await evidence.insertMany([
    record('n1'),
    { ...record('n2'), observedAt: new Date(0) },
  ])
  const before = await preview()
  assert.equal(before.blocked, true)
  assert.equal(before.review.sequence, 0)
  assert.equal(before.compatibility.writers[1].version, 'build')
  assert.equal(before.compatibility.writers[1].supported, false)
  assert(
    before.compatibility.blockers.includes(
      'CS_DATA_PROCESSOR/1/n2:STALE_EVIDENCE'
    )
  )
  assert(
    before.compatibility.blockers.includes(
      'CS_DATA_PROCESSOR/1/n1:UNQUALIFIED_BUILD'
    )
  )
  assert.deepEqual(before.blockers, ['INCOMPATIBLE_WRITERS'])
  assert.equal((await preview()).digest, before.digest)
  await evidence.updateOne(
    { _id: record('n2')._id },
    { $set: { sha256: 'b'.repeat(64) } }
  )
  assert.notEqual((await preview()).digest, before.digest)
  await evidence.updateOne(
    { _id: record('n1')._id },
    { $set: { version: 'different' } }
  )
  const changed = await preview()
  assert(
    changed.compatibility.blockers.includes(
      'CS_DATA_PROCESSOR/1/n1:VERSION_MISMATCH'
    )
  )
  assert.notEqual(changed.digest, before.digest)
  const bindings = db.collection('managedAlarmControls')
  const binding = {
    _id: managedRow(6).raised.rule.id,
    point: 41,
    generation: 1,
    epoch: 7,
    version: 1,
    revision: 3,
    group1: 'N01',
    position: 'N01-desk',
    mode: 'suppressed',
    policy: {
      approved: true,
      revision: 3,
      sampleAgeMs: 5000,
      mode: { approved: false },
    },
    shelf: { until: new Date(0) },
    service: { until: new Date(0) },
  }
  await bindings.insertOne(binding)
  const due = await preview()
  assert(due.blockers.includes('CONTROL_RECONCILIATION_DUE'))
  assert(due.blockers.includes('SERVICE_OVERDUE'))
  assert(due.blockers.includes('CONTROL_UNCERTAIN'))
  assert.equal(due.review.controls.expired, 1)
  assert.deepEqual(await bindings.findOne(), binding)
  await bindings.updateOne(
    { _id: binding._id },
    { $set: { 'shelf.until': 'invalid' } }
  )
  assert((await preview()).blockers.includes('INVALID_CONTROL'))
  await bindings.deleteOne({ _id: binding._id })
  await db.collection('alarmsData').insertMany([
    { pointKey: 41, group1: 'N01', active: true, ack: 1 },
    { pointKey: 41, group1: 'N01', active: false, ack: 0 },
    { pointKey: 41, group1: 'N01', active: false, ack: 1 },
  ])
  const pending = await preview()
  assert.equal(pending.outstanding, 2)
  assert(pending.blockers.includes('OUTSTANDING_PROJECTION'))
  await points.updateOne(
    { _id: 41 },
    { $set: { alarmState: 0, alarmOwnership: null } }
  )
  const drift = await preview()
  assert(drift.blockers.includes('CONFIG_DRIFT'))
  assert(drift.blockers.includes('PROJECTION_MISMATCH'))
  assert.deepEqual(await owners.findOne(), owner)
  await owners.updateOne({ _id: 41 }, { $inc: { accepted: 1 } })
  assert((await preview()).blockers.includes('INPUT_GAP'))
  assert(
    (await transfer(db, '--preview', { ...token, epoch: 6 })).blockers.includes(
      'STALE_OWNER'
    )
  )
  const cutover = { ...state.cutover, from: 'engine', to: 'legacy' }
  await owners.replaceOne(
    { _id: 41 },
    {
      ...owner,
      mode: 'managed',
      writer: 'engine',
      cutover,
      transfer: { plan: cutover, boundary: 0, reviewed: true },
    }
  )
  await points.updateOne(
    { _id: 41 },
    { $set: { alarmState: 1, alarmOwnership: { generation: 1, epoch: 7 } } }
  )
  const reverse = await transfer(db, '--reconcile', {
    ...token,
    writer: 'engine',
  })
  assert(reverse.blocked)
  assert(reverse.blockers.includes('NO_RECEIPT'))
  assert(reverse.blockers.includes('OCCURRENCE_MISMATCH'))
  assert(!reverse.blockers.includes('PROJECTION_MISMATCH'))
  const { inspectPoint } = require('./alarm-deadlines')
  await owners.updateOne({ _id: 41 }, { $unset: { transfer: '', cutover: '' } })
  await bindings.insertOne(binding)
  const report = await inspectPoint(db, 41, 'N01', 1, 7)
  const inspectCLI = require('node:child_process').spawnSync(
    process.execPath,
    ['alarm-deadlines.js', '--inspect', 'production', '41', 'N01', '1', '7'],
    {
      cwd: __dirname,
      env: { JS_ALARM_DEADLINE_URI: uri.replace('/alarm_test?', '/production?') },
      encoding: 'utf8',
      timeout: 15000,
    }
  )
  assert.equal(inspectCLI.status, 2, inspectCLI.stderr)
  assert.deepEqual(JSON.parse(inspectCLI.stdout), report)
  assert.equal(report.checked, 1)
  assert.equal(report.controls.shelved, 1)
  assert.equal(report.controls.outOfService, 1)
  assert.equal(report.controls.suppressed, 1)
  assert(report.blockers.includes('CONTROL_RECONCILIATION_DUE'))
  assert(report.blockers.includes('INCOMPATIBLE_WRITERS'))
  assert(report.blockers.includes('SERVICE_OVERDUE'))
  await assert.rejects(inspectPoint(db, 41, 'S02', 1, 7), /STALE_OWNER/)
  await assert.rejects(inspectPoint(db, 41, 'N01', 1, 8), /STALE_OWNER/)
  assert.deepEqual(await bindings.findOne(), binding)
  assert.equal(await db.collection('managedAlarmActions').countDocuments(), 0)
})

test('production ownership markers fence legacy alarm writes on both APIs', async (t) => {
  const { db, uri } = await replica(t)
  await seed(db)
  const points = db.collection('realtimeData')
  const alarms = db.collection('alarmsData')
  const alarmOwnership = { generation: 1, epoch: 7 }
  await points.updateOne({ _id: 1 }, { $set: { alarmOwnership } })
  await alarms.updateMany({ pointKey: 1 }, { $set: { alarmOwnership } })
  await points.updateOne(
    { _id: -1 },
    {
      $set: { alarmOwnership, value: 1, beepType: 2, beepGroup1List: ['N01'] },
    },
    { upsert: true }
  )
  await db
    .collection('roles')
    .updateOne(
      { name: 'all' },
      { $set: { isAdmin: true, disableAlarms: true } }
    )
  const base = await start(t, uri)
  const user = await login(base, 'all')
  const snapshot = () =>
    Promise.all([
      points
        .find({ _id: { $in: [-1, 1] } })
        .sort({ _id: 1 })
        .toArray(),
      alarms.find({ pointKey: 1 }).sort({ _id: 1 }).toArray(),
    ])
  const before = await snapshot()
  for (const [op, body] of [
    ['updateTag', { _id: 1, priority: 8 }],
    ['deleteTag', { _id: 1 }],
    ['pruneConfiguration', { confirm: true }],
    ['importProject', {}],
  ])
    await user.post('/Invoke/auth/' + op, body, 'MANAGED_CONFIGURATION')
  await assert.rejects(
    user.graphql(
      'mutation {updateTagProperties(tagOrId:"OIL",properties:{alarmDisabled:true}){ok}}'
    ),
    /Point not found/
  )

  assert.equal(
    await user.ack(
      reference70821,
      Acknowledge.AckOneAlarm | Acknowledge.SilenceBeep
    ),
    StatusCode.BadNodeIdInvalid
  )
  const single = await user.graphql(
    'mutation { ackAlarms(action: ACK_ONE_ALARM, tagOrId: "OIL") { ok matchedCount } }'
  )
  assert.equal(single.ackAlarms.matchedCount, 0)
  await user.ack(null, Acknowledge.AckAllAlarms | Acknowledge.SilenceBeep)
  assert.deepEqual(await snapshot(), before)
  assert.equal(await alarms.countDocuments({ pointKey: 2, ack: 0 }), 0)
  await alarms.updateMany({ pointKey: 2 }, { $set: { ack: 0 } })
  await user.graphql(
    'mutation { ackAlarms(action: ACK_ALL_ALARMS) { ok } silence: ackAlarms(action: SILENCE_BEEP) { ok } }'
  )
  assert.deepEqual(await snapshot(), before)
  assert.equal(await alarms.countDocuments({ pointKey: 2, ack: 0 }), 0)
  assert.equal(await db.collection('managedAlarmOwners').countDocuments(), 0)
})

test('independent deadlines expire, escalate and release once without a viewer', async (t) => {
  const { client, db, uri } = await replica(t)
  const { sweep, run } = require('./alarm-deadlines')
  await assert.rejects(sweep(client.db('production')), /LAB_ONLY/)
  await seed(db)
  await managedSeed(db)
  const id = await controlFixture(db)
  const controls = db.collection('managedAlarmControls')
  const rows = db.collection('managedAlarmOccurrences')
  const owners = db.collection('managedAlarmOwners')
  const audit = db.collection('managedAlarmActions')
  const pending = managedRow(6)
  const snapshot = () =>
    Promise.all(
      ['realtimeData', 'alarmsData', 'commandsQueue', 'soeData'].map((name) =>
        db.collection(name).find().sort({ _id: 1 }).toArray()
      )
    )
  const before = await snapshot()
  const patch = (fields) => controls.updateOne({ _id: id }, { $set: fields })
  const sample = {
    at: new Date(),
    quality: 'good',
    active: true,
    occurrence: pending._id,
  }
  const expired = { until: new Date(0) }
  await patch({
    pending,
    sample,
    shelf: expired,
    service: { ...expired, workRef: 'WO-4' },
    mode: 'suppressed',
    'policy.mode': {
      approved: true,
      version: 1,
      source: 'UNIT',
      equals: 'STOP',
      maxAgeMs: 60000,
      stableMs: 100,
    },
    signal: {
      quality: 'good',
      at: new Date(0),
      value: 'STOP',
      source: 'UNIT',
      conflict: false,
      oscillating: false,
      stableSince: new Date(-1000),
    },
  })
  const original = await controls.findOne({ _id: id })
  await controls.insertOne({
    ...original,
    _id: '0'.repeat(24),
    pending: null,
    shelf: { until: 'invalid' },
  })
  const passes = await Promise.all([sweep(db), sweep(db)])
  assert.equal(passes[0].changed + passes[1].changed, 1)
  assert(passes.every((r) => r.refused === 1))
  const held = await controls.findOne({ _id: id })
  assert.equal(held.version, 2)
  assert.equal(held.service.overdue, true)
  assert.equal(held.mode, 'uncertain')
  assert.equal(held.waiting, 'held')
  assert.equal(held.shelf, null)
  assert.equal(await rows.findOne({ _id: pending._id }), null)
  assert.deepEqual(
    (await audit.findOne({ definition: id })).events.map((e) => e.action),
    ['expired', 'mode', 'overdue', 'held']
  )
  await controls.deleteOne({ _id: '0'.repeat(24) })
  await owners.updateOne({ _id: 41 }, { $set: { transfer: { boundary: 0 } } })
  await patch({ service: null, 'sample.quality': 'bad' })
  assert.equal((await sweep(db)).refused, 1)
  assert.equal((await controls.findOne({ _id: id })).version, 2)
  await owners.updateOne({ _id: 41 }, { $unset: { transfer: '' } })
  const once = () =>
    JSON.parse(
      execFileSync(process.execPath, ['alarm-deadlines.js', '--once'], {
        cwd: __dirname,
        env: { ...process.env, JS_ALARM_DEADLINE_URI: uri },
        timeout: 15000,
        encoding: 'utf8',
      })
    )
  assert.equal(once().changed, 1)
  assert.equal((await controls.findOne({ _id: id })).waiting, 'uncertain')
  assert.equal(once().changed, 0)
  assert.equal(await rows.findOne({ _id: pending._id }), null)
  // Install the short shelf after the first pass, so slow startup cannot
  // skip the initial waiting state.
  await patch({
    sample: { ...sample, at: new Date() },
    shelf: { until: new Date(Date.now() + 60000) },
  })
  const stop = new AbortController()
  const reports = []
  await run(db, stop.signal, async (r) => {
    reports.push(r)
    if (reports.length === 1) {
      assert.equal((await controls.findOne({ _id: id })).waiting, 'held')
      await patch({ 'shelf.until': new Date(Date.now() + 500) })
    } else stop.abort()
  })
  assert.equal(reports[1].changed, 1)
  assert.equal((await rows.findOne({ _id: pending._id })).active, true)
  assert.equal(once().changed, 0)
  assert.equal(
    await audit.countDocuments({
      definition: id,
      'events.action': 'presented',
    }),
    1
  )
  assert.equal((await owners.findOne({ _id: 41 })).sequence, 4)
  assert.deepEqual(await snapshot(), before)
})

// L9. Only disposable members, never an externally supplied database URI.
test(
  'upgrade, primary loss, clean recovery and legacy rollback',
  {
    skip: !legacyServer && 'Set ALARM_LEGACY_ROOT to the reference tree',
    timeout: 180000,
  },
  async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'alarm-upgrade-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const docker = (...args) =>
      execFileSync('docker', args, {
        timeout: 30000,
        encoding: 'utf8',
      })
    const release = process.env.ALARM_L9_ARCHIVE
    let candidate = __dirname
    const evidence = {
      reference: '74e6e5dc',
      candidate: 'checkout',
      stages: [],
    }
    const passed = (phase) => {
      evidence.stages.push(phase)
      recordStep({ qualification: 'L9', phase, passed: true })
    }
    if (release) {
      const pinned = require('../../docs/isa18-2/evidence/phase-l8-rc4.json')
      const archive = readFileSync(release)
      const digest = require('node:crypto')
        .createHash('sha256')
        .update(archive)
        .digest('hex')
      assert.equal(digest, pinned.sha256)
      execFileSync('tar', ['-xzf', '-', '-C', dir], { input: archive })
      const root = path.join(dir, pinned.candidate)
      execFileSync('sha256sum', ['--check', '--quiet', 'SHA256SUMS'], {
        cwd: root,
      })
      // Match the empty extension directory used by the reference install.
      require('node:fs').mkdirSync(path.join(root, 'src/custom-developments'), {
        recursive: true,
      })
      candidate = path.join(root, 'src/server_realtime_auth')
      assert.deepEqual(
        readFileSync(path.join(candidate, 'package-lock.json')),
        readFileSync(path.join(__dirname, 'package-lock.json'))
      )
      evidence.candidate = pinned.candidate
      evidence.sha256 = digest
      passed('verified archive')
    }
    const setName = 'upgradeTest'
    const members = []
    for (let i = 0; i < 3; i++) members.push(await mongoMember(t, setName))
    const uri =
      'mongodb://' +
      members.map((m) => m.address).join(',') +
      '/alarm_test?replicaSet=' +
      setName
    const wait = async (fn, label) => {
      for (let i = 0; i < 150; i++) {
        if (await fn()) return
        await delay(200)
      }
      assert.fail(label)
    }
    await members[0].admin.command({
      replSetInitiate: {
        _id: setName,
        members: members.map((m, _id) => ({ _id, host: m.address })),
      },
    })
    const client = await MongoClient.connect(uri, {
      serverSelectionTimeoutMS: 30000,
    })
    t.after(() => client.close())
    const db = client.db()
    const healthy = async () => {
      const status = await db.admin().command({ replSetGetStatus: 1 })
      return (
        status.members.filter((m) => m.stateStr === 'SECONDARY').length === 2
      )
    }
    await wait(healthy, 'initial replication')
    const primary = async () => {
      const hello = await db.admin().command({ hello: 1 })
      assert(hello.isWritablePrimary)
      return members.find((m) => m.address === hello.me)
    }
    const old = await primary()
    const seedFile = path.join(dir, 'legacy.js')
    writeFileSync(
      seedFile,
      execFileSync(
        'git',
        ['show', evidence.reference + ':mongo_seed/b_create-db.js'],
        { cwd: __dirname }
      )
    )
    docker('cp', seedFile, old.id + ':/tmp/legacy.js')
    docker(
      'exec',
      old.id,
      'mongosh',
      '--quiet',
      '--port',
      String(old.port),
      'alarm_test',
      '/tmp/legacy.js'
    )
    await seed(db)
    await seedComparison(db)
    const roles = db.collection('roles')
    const originalRole = await roles.findOne({ name: 'north' })
    const points = db.collection('realtimeData')
    await points.updateOne(
      { _id: -1 },
      {
        $set: {
          tag: 'BEEP',
          value: 1,
          beepType: 2,
          beepGroup1List: ['N01', 'S02'],
        },
      },
      { upsert: true }
    )
    const env = {
      JS_JWT_SECRET: randomUUID(),
      NODE_PATH: path.join(__dirname, 'node_modules'),
    }
    const boot = async (
      cwd,
      issues = false,
      readOnly = false,
      connection = uri
    ) => {
      const lifecycle = {}
      const base = await start(
        t,
        connection,
        issues,
        readOnly,
        cwd,
        false,
        '',
        env,
        lifecycle
      )
      const user = await login(base, 'north')
      return { base, user, stop: lifecycle.stop }
    }
    const browser =
      process.env.ISSUE_UI === '1' ?
        await require('playwright-core').chromium.launch({
          executablePath: process.env.CHROMIUM || '/usr/bin/chromium',
        })
      : null
    if (browser) t.after(() => browser.close())
    const viewer = async ({ base, user }, cwd) => {
      const list = (await user.list()).alarms
      assert(list.length && list.every((r) => r.group1 === 'N01'))
      if (browser) {
        const context = await browser.newContext()
        try {
          await context.request.post(base + '/Invoke/auth/signin', {
            data: { username: 'north', password },
          })
          await serveAdmin(context, base, path.resolve(cwd, '../AdminUI/dist'))
          const page = await context.newPage()
          await page.goto(base + '/#/alarms-viewer')
          await page
            .locator('.alarms-grid tbody .qualif')
            .first()
            .waitFor({ timeout: 15000 })
          assert.match(
            await page.locator('.alarms-grid tbody').innerText(),
            /N01/
          )
          assert.doesNotMatch(
            await page.locator('.alarms-grid tbody').innerText(),
            /S02/
          )
          assert.equal(await page.locator('.report-issue').count(), 0)
        } finally {
          await context.close()
        }
      }
      return list.map((r) => [r._id, r.active, r.ack])
    }
    const legacy = await boot(legacyServer)
    const original = await viewer(legacy, legacyServer)
    await legacy.stop()
    passed('legacy baseline')
    const schema = (action, expected = 0, connection = uri) => {
      const result = require('node:child_process').spawnSync(
        process.execPath,
        ['alarm-schema.js', action, 'alarm_test'],
        {
          cwd: candidate,
          env: { NODE_PATH: env.NODE_PATH, JS_ALARM_SCHEMA_URI: connection },
          encoding: 'utf8',
          timeout: 30000,
        }
      )
      assert.equal(result.status, expected, result.stderr)
      return JSON.parse(result.stdout)
    }
    assert.equal(schema('--dry-run').version, 0)
    const applied = schema('--apply')
    assert.equal(applied.ready, true)
    assert.deepEqual(schema('--apply'), applied)
    assert.equal(schema('--check-managed', 2).managedAllowed, false)
    const disabled = await boot(candidate)
    assert.deepEqual(await viewer(disabled, candidate), original)
    await disabled.user.issue('list', {}, 'DISABLED')
    await disabled.stop()
    passed('idempotent upgrade with optional features off')
    await roles.updateOne(
      { _id: originalRole._id },
      { $set: { reportAlarmIssues: true } }
    )
    const active = await boot(candidate, true)
    const request = {
      submissionKey: 'failover',
      begin: '2024-12-31T00:00:00Z',
      end: '2025-01-01T00:00:00Z',
      occurrenceId: reference70821.toString(),
      category: 'repeat',
      note: 'failover rehearsal',
    }
    const receipt = await active.user.issue('report', request)
    assert.equal(receipt.ref, 'AM-1')
    assert.equal((await primary()).address, old.address)
    const began = performance.now()
    docker('kill', old.id)
    // The driver's pool can still contain the killed primary's socket.
    // Retry only discovery. The application requests below run exactly once.
    await wait(async () => {
      try {
        const leader = await primary()
        return leader && leader !== old
      } catch (err) {
        if (err.name === 'MongoNetworkError') return false
        throw err
      }
    }, 'new primary not elected')
    evidence.electionMs = Math.round(performance.now() - began)
    assert.deepEqual(await active.user.issue('report', request), receipt)
    evidence.receiptMs = Math.round(performance.now() - began)
    assert.equal(await db.collection('alarmIssueHistory').countDocuments(), 1)
    const during = { ...request, submissionKey: 'degraded' }
    const second = await active.user.issue('report', during)
    assert.equal(second.ref, 'AM-2')
    assert.equal(await active.user.ack(reference70821), StatusCode.GoodNoData)
    const alarms = db.collection('alarmsData')
    assert.equal(await alarms.countDocuments({ pointKey: 1, ack: 0 }), 1)
    assert.equal(await alarms.countDocuments({ pointKey: 2, ack: 0 }), 1)
    passed('primary crash and same-session receipt replay')
    docker('start', old.id)
    await wait(healthy, 'former primary did not rejoin')
    await wait(
      async () =>
        (
          await old.db
            .collection('alarmsData')
            .findOne(
              { _id: reference70821 },
              { readPreference: 'secondaryPreferred' }
            )
        )?.ack === 1,
      'acknowledgement missing on former primary'
    )
    const replicated = await old.db
      .collection('alarmIssueReports')
      .findOne(
        { submissionKey: during.submissionKey },
        { readPreference: 'secondaryPreferred' }
      )
    assert.equal(replicated?.receipt.ref, second.ref)
    assert.equal(await db.collection('alarmIssueHistory').countDocuments(), 2)
    await active.stop()
    const frozen = await boot(candidate, true, true)
    assert.deepEqual(
      await frozen.user.issue('receipt', {
        submissionKey: request.submissionKey,
      }),
      receipt
    )
    await frozen.user.issue(
      'report',
      { ...request, submissionKey: 'blocked' },
      'READ_ONLY'
    )
    await frozen.stop()
    assert.equal(await db.collection('alarmIssueReports').countDocuments(), 2)
    passed('rejoin and write freeze')
    const target = await replica(t, false)
    const current = await primary()
    const archive = '/tmp/recovery.archive'
    docker(
      'exec',
      current.id,
      'mongodump',
      '--quiet',
      '--port',
      String(current.port),
      '--db=alarm_test',
      '--archive=' + archive
    )
    const file = path.join(dir, 'recovery.archive')
    docker('cp', current.id + ':' + archive, file)
    assert.equal((await target.db.listCollections().toArray()).length, 0)
    target.copyIn(file, archive)
    target.container(
      'mongorestore',
      '--quiet',
      '--stopOnError',
      '--archive=' + archive
    )
    for (const name of ['alarmsData', 'realtimeData', 'roles']) {
      assert.deepEqual(
        await archiveRows(target.db, name),
        await archiveRows(db, name),
        name
      )
    }
    const retained = [
      'alarmIssueNotifications',
      'alarmSchemaVersions',
      'alarmIssueCounters',
      'alarmIssues',
      'alarmIssueHistory',
      'alarmIssueReports',
      'alarmIssueEvidence',
    ]
    const durable = async (store) =>
      Promise.all(retained.map((name) => archiveRows(store, name)))
    const before = await durable(db)
    assert.deepEqual(await durable(target.db), before)
    assert.equal(schema('--dry-run', 0, target.uri).ready, true)
    const restored = await boot(candidate, true, false, target.uri)
    assert.deepEqual(await restored.user.issue('report', request), receipt)
    assert.deepEqual(await restored.user.issue('report', during), second)
    assert.equal(
      (
        await restored.user.issue('report', {
          ...request,
          submissionKey: 'after',
        })
      ).ref,
      'AM-3'
    )
    await restored.stop()
    passed('clean restore and sequential issue recovery')
    await roles.replaceOne({ _id: originalRole._id }, originalRole)
    const rollback = await boot(legacyServer)
    await viewer(rollback, legacyServer)
    assert.equal(
      await rollback.user.ack(
        null,
        Acknowledge.AckOneAlarm | Acknowledge.SilenceBeep
      ),
      StatusCode.GoodNoData
    )
    assert.equal(await alarms.countDocuments({ pointKey: 1, ack: 0 }), 0)
    assert.equal(await alarms.countDocuments({ pointKey: 2, ack: 0 }), 1)
    assert.deepEqual((await points.findOne({ _id: -1 })).beepGroup1List, [
      'S02',
    ])
    await rollback.stop()
    assert.deepEqual(await durable(db), before)
    assert.equal(schema('--dry-run').ready, true)
    passed('legacy rollback preserves station scope, schema and receipts')
    evidence.viewer = !!browser
    evidence.mongo = (await db.admin().command({ buildInfo: 1 })).version
    evidence.node = process.version
    evidence.issues = {
      before: receipt.ref,
      degraded: second.ref,
      restored: 'AM-3',
    }
    t.diagnostic(JSON.stringify(evidence))
  }
)
