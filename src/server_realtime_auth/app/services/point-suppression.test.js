'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { MongoClient, ObjectId, Double } = require('mongodb')
const S = require('./point-suppression')

test('policies and settings are checked', () => {
  const base = { name: ' p ', enabled: true, mode: 'enforce' }
  const { doc } = S.policyOf(base)
  assert.equal(doc.name, 'p')
  assert.equal(Number(doc.chatter.changes), 5)
  assert.ok(doc.throttleSeconds instanceof Double)
  for (const bad of [
    null, {}, { ...base, mode: 'on' }, { ...base, maxLevel: 3 }, { ...base, enabled: 1 },
    { ...base, match: { tags: 'A' } }, { ...base, match: { types: ['string'] } },
    { ...base, match: { connections: ['1'] } }, { ...base, chatter: { changes: 1 } },
    { ...base, chatter: { windowSeconds: 5 } }, { ...base, throttleSeconds: 61 }, { ...base, order: NaN },
  ])
    assert.ok(S.policyOf(bad).error, JSON.stringify(bad))
  assert.ok(S.settingsOf({ budgetPercent: 101 }).error)
  assert.ok(S.settingsOf({ protectedTags: [1] }).error)
  assert.equal(S.settingsOf({}).doc.protectForwarded, false)
})

// The rest needs a disposable MongoDB: every test uses a database of its own.
const uri = process.env.JS_TEST_MONGO_URI
const all = { disableAlarms: true, controlScan: true, group1List: [] }
S.timing.settleMs = 10
S.timing.recheckMs = 20
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function dbTest(name, fn) {
  test(name, { skip: uri ? false : 'JS_TEST_MONGO_URI is not set' }, async () => {
    const client = await MongoClient.connect(uri)
    const db = client.db('jsalarm_test_' + new ObjectId())
    try {
      const point = (more) =>
        db.collection('realtimeData').insertOne({
          _id: 7, tag: 'A', type: 'digital', origin: 'supervised', group1: 'S1', priority: 1, value: 1, valueString: 'ON',
          alarmState: 1, alarmDisabled: false, alarmed: false, eventTextTrue: 'TRIP', eventTextFalse: '',
          protocolSourceConnectionNumber: 1, protocolSourceCommonAddress: 1, protocolSourceObjectAddress: 100, ...more,
        })
      await db.collection('realtimeData').insertOne({ _id: -1, tag: '_System.Status.Beep', value: 0 })
      await db.collection('protocolConnections').insertOne({
        name: 'C', protocolConnectionNumber: 1, protocolDriver: 'D', protocolDriverInstanceNumber: 1,
        stats: { scanRevision: 1, suppressedPoints: [{ pointKey: 7, changes: 50, discarded: 40 }] },
      })
      await db.collection('protocolDriverInstances').insertMany([
        { protocolDriver: 'D', protocolDriverInstanceNumber: 1 },
        { protocolDriver: 'ALARM-ANALYTICS', protocolDriverInstanceNumber: 1, activeNodeKeepAliveTimeTag: new Date() },
      ])
      await fn({
        db, point,
        entry: () => db.collection('pointSuppressions').findOne({ _id: 7 }),
        now: () => db.collection('realtimeData').findOne({ _id: 7 }),
        alarms: () => db.collection('alarmsData').find({ pointKey: 7 }).toArray(),
        revision: async () => (await db.collection('protocolDriverInstances').findOne({ protocolDriver: 'D' })).scanRevision,
      })
      await wait(60) // the second check of a release
    } finally {
      await db.dropDatabase()
      await client.close()
    }
  })
}
const shelve = { pointKey: 7, level: 2, minutes: 15, reason: 'test' }

dbTest('shelving and release in alarm', async ({ db, point, entry, now, alarms, revision }) => {
  await point()
  assert.ok((await S.suppressPoint(db, shelve, 'ann', all)).ok)
  let e = await entry()
  assert.equal(e.setAlarmDisabled, true)
  assert.equal(e.applying, undefined)
  assert.equal(e.by, 'ann')
  assert.equal(e.level, 2)
  assert.equal((await now()).alarmDisabled, true)
  assert.equal(await revision(), 1)

  // longer: alarmDisabled is still ours to clear
  assert.ok((await S.suppressPoint(db, { ...shelve, minutes: 60 }, 'bob', all)).ok)
  e = await entry()
  assert.equal(e.setAlarmDisabled, true)
  assert.equal(e.by, 'bob')

  const list = await S.listSuppressed(db, {}, all)
  assert.equal(list.points[0].discarded, 40)
  assert.equal(list.points[0].inAlarmState, true)
  assert.equal((await S.listSuppressed(db, { countOnly: true }, { group1List: ['S2'] })).count, 0)

  const r = await S.releasePoint(db, { pointKey: 7 }, 'ann', all)
  assert.equal(r.alarmRaised, true)
  await wait(60)
  assert.equal(await entry(), null)
  assert.equal((await now()).alarmed, true)
  assert.equal((await now()).alarmDisabled, false)
  const list2 = await alarms()
  assert.equal(list2.length, 1)
  assert.equal(list2[0].alarmText, 'TRIP')
  assert.equal((await db.collection('realtimeData').findOne({ _id: -1 })).value, 1)
  assert.deepEqual((await S.listLog(db, {}, all)).rows.map((x) => x.action), ['release', 'shelve', 'shelve'])
})

dbTest('shelving becomes throttling', async ({ db, point, entry, now, alarms }) => {
  await point()
  await S.suppressPoint(db, shelve, 'ann', all)
  await S.suppressPoint(db, { ...shelve, level: 1 }, 'ann', all)
  assert.equal((await entry()).level, 1)
  assert.equal((await entry()).setAlarmDisabled, false)
  assert.equal((await now()).alarmDisabled, false)
  assert.equal((await alarms()).length, 1)
  // and back
  await S.suppressPoint(db, shelve, 'ann', all)
  assert.equal((await entry()).setAlarmDisabled, true)
  assert.equal((await now()).alarmDisabled, true)
})

dbTest('alarms disabled by an operator stay disabled', async ({ db, point, entry, now }) => {
  await point({ alarmDisabled: true })
  await S.suppressPoint(db, shelve, 'ann', all)
  assert.equal((await entry()).setAlarmDisabled, false)
  await S.releasePoint(db, { pointKey: 7 }, 'ann', all)
  assert.equal((await now()).alarmDisabled, true)
})

dbTest('an operator enables the alarms of a shelved point', async ({ db, point, entry }) => {
  await point()
  await S.suppressPoint(db, shelve, 'ann', all)
  await S.operatorChangesAlarms(db, 7, false)
  const e = await entry()
  assert.equal(e.setAlarmDisabled, false)
  assert.equal(e.operatorSet, true)
  assert.equal(e.level, 1)
})

dbTest('protected points need a confirmation', async ({ db, point, entry }) => {
  await point({ priority: 0 })
  const r = await S.suppressPoint(db, shelve, 'ann', all)
  assert.equal(r.confirm, 'priority 0')
  assert.equal(await entry(), null)
  assert.ok((await S.suppressPoint(db, { ...shelve, confirmed: true }, 'ann', all)).ok)
})

dbTest('refusals', async ({ db, point, entry }) => {
  await point({ invalidDetectTimeout: 30 })
  const refused = (params, rights = all) =>
    assert.rejects(S.suppressPoint(db, { ...shelve, ...params }, 'ann', rights), S.SuppressionError)
  await refused({ minutes: 0 })
  await refused({ minutes: 1e9 })
  await refused({ reason: ' ' })
  await refused({ level: 3 })
  await refused({ pointKey: { $ne: 1 } })
  await refused({}, { ...all, disableAlarms: false })
  await refused({ level: 1 }, { ...all, controlScan: false })
  await refused({}, { ...all, group1List: ['S2'] })
  await refused({ pointKey: -1 })
  // no gate in the driver
  await db.collection('protocolConnections').updateOne({}, { $unset: { 'stats.scanRevision': '' } })
  await refused({ level: 1 })
  assert.ok((await S.suppressPoint(db, shelve, 'auto', all)).ok)
  assert.notEqual((await entry()).by, 'auto')
  assert.equal((await entry()).intervalSeconds, 10) // a third of the timeout
  await assert.rejects(S.releasePoint(db, { pointKey: 7 }, 'ann', { ...all, group1List: ['S2'] }))
  await assert.rejects(S.releasePoint(db, { pointKey: 7 }, 'ann', { controlScan: true }))
  // service stopped: no new shelving, but release works
  await db.collection('protocolDriverInstances').updateOne(
    { protocolDriver: 'ALARM-ANALYTICS' }, { $set: { activeNodeKeepAliveTimeTag: new Date(Date.now() - 120000) } })
  await refused({})
  assert.ok((await S.releasePoint(db, { tag: 'A' }, 'ann', all)).ok)
})

dbTest('an interrupted release is finished', async ({ db, point, entry, now, alarms }) => {
  await point()
  await S.suppressPoint(db, shelve, 'ann', all)
  const set = (at) =>
    db.collection('pointSuppressions').updateOne({ _id: 7 }, { $set: { releasing: { id: new ObjectId(), at, by: 'x', reason: '' } } })
  await set(new Date())
  await assert.rejects(S.releasePoint(db, { pointKey: 7 }, 'ann', all), /try again/)
  await set(new Date(Date.now() - 60000))
  await S.releasePoint(db, { pointKey: 7 }, 'ann', all)
  assert.equal(await entry(), null)
  assert.equal((await now()).alarmDisabled, false)
  assert.equal((await alarms()).length, 1)
})

dbTest('analog points have their limits checked', async ({ db, point, now }) => {
  await point({ type: 'analog', invalid: false, sourceDataUpdate: { valueAtSource: 5, timeTag: new Date() } })
  await S.suppressPoint(db, shelve, 'ann', all)
  await S.releasePoint(db, { pointKey: 7 }, 'ann', all)
  assert.ok((await now()).sourceDataUpdate.rangeCheck)
})

dbTest('policies are stored', async ({ db }) => {
  const p = { name: 'aux', enabled: true, mode: 'enforce' }
  const { _id } = await S.savePolicy(db, p)
  await assert.rejects(S.savePolicy(db, p), /another policy/)
  await S.savePolicy(db, { ...p, _id, mode: 'off' })
  await S.savePolicySettings(db, { protectedTags: ['K*'], budgetPercent: 3 })
  await db.collection('suppressionLog').insertMany([1, 1, 2].map((k) => ({
    pointKey: k, policy: 'aux', action: 'throttle', observed: true, by: 'auto', timeTag: new Date() })))
  const r = await S.listPolicies(db)
  assert.equal(r.policies.length, 1)
  assert.equal(r.policies[0].mode, 'off')
  assert.equal(r.settings.budgetPercent, 3)
  assert.deepEqual(r.use, [{ policy: 'aux', action: 'throttle', observed: true, points: 2, times: 3 }])
  await S.deletePolicy(db, { _id })
  await assert.rejects(S.deletePolicy(db, { _id }))
  await assert.rejects(S.deletePolicy(db, { _id: { $ne: null } }))
})
