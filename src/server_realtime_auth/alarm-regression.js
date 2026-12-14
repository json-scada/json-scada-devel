// Explicit integration suite. Creates its own localhost-only MongoDB replica set.
// Run with node --test alarm-regression.js (Docker and mongo:8.0).
'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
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

async function replica(t) {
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
  docker(
    'cp',
    path.resolve(__dirname, '../../mongo_seed/b_create-db.js'),
    id + ':/tmp/seed.js'
  )
  docker('exec', id, 'mongosh', '--quiet', 'alarm_test', '/tmp/seed.js')
  return {
    db,
    uri,
    client,
    container: (...args) => docker('exec', id, ...args),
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
  managed = false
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
      JS_ALARM_ISSUE_READ_ONLY: String(readOnly),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  t.after(async () => {
    if (server.exitCode !== null || server.signalCode !== null) return
    const closed = once(server, 'close')
    server.kill()
    await closed
  })
  const base = 'http://' + host + ':' + port
  for (let i = 0; i < 100; i++) {
    assert.equal(server.exitCode, null, 'API exited before startup')
    if (await fetch(base + '/Invoke/test/user').catch(() => null)) return base
    await delay(100)
  }
  assert.fail('API startup timed out')
}

async function login(base, username) {
  const headers = { 'content-type': 'application/json' }
  async function post(route, body, expectedError) {
    const response = await fetch(base + route, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    })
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
  await post('/Invoke/auth/signin', { username, password })
  return {
    managed: (op, body = {}, error) =>
      post('/Invoke/auth/managedAlarms/' + op, body, error),
    register: async (op, body, error) =>
      (await post('/Invoke/auth/alarmRegister/' + op, body, error)).result,
    issue: async (op, body, error) =>
      (await post('/Invoke/auth/alarmIssues/' + op, body, error)).result,
    list: (options = {}) => post('/Invoke/auth/listAlarms', options),
    graphql: async (query) => (await post('/apollo', { query })).data,
    ack: async (id, action = Acknowledge.AckOneAlarm) => {
      const response = await post('/Invoke/', {
        ServiceId: 671,
        Body: {
          RequestHeader: { RequestHandle: 1, Timestamp: new Date() },
          NodesToWrite: [
            {
              NodeId: { Id: 1, IdType: 0, Namespace: 2 },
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
  assert.equal((await manage('report', attached)).issueId, issueId)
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
      await context.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.origin !== origin) return route.abort()
        if (url.pathname.endsWith('/alarmIssues/report') && ++submits === 1) {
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
    assert(submitted.occurrenceId.equals(reference70821))
    assert(submitted.receipt.issueId.equals(issue._id))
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
    for (let round = 0; round < 5; round++) {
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
    const { AdminApiClient } =
      await import('../mcp-json-scada-db/dist/jsonscada/admin-api.js')
    const { isConfidentialCollection } =
      await import('../mcp-json-scada-db/dist/tools/util.js')
    for (const coll of [rows, owners, snapshots, audit])
      assert.ok(isConfidentialCollection(coll.collectionName))
    const saved = process.env
    let api, invoke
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
      let count = 0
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
          const { items } = await actor.managed('list')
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
      return count
    })
  })

if (process.env.MANAGED_UI === '1')
  test('managed viewer has an isolated manual snapshot and legacy displays stay live', async (t) => {
    const { chromium } = require('playwright-core')
    const { db, uri } = await replica(t)
    await seed(db)
    await managedSeed(db)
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
    const before = liveReads
    await page.keyboard.press('F8')
    await page.waitForResponse(base+'/Invoke/auth/listAlarms')
    assert.ok(liveReads>before)
    assert.deepEqual(calls,['overview'])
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
