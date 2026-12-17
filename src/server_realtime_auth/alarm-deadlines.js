'use strict'

// Independent H4 deadline runner. No server startup hook or processor reads.
// The same loop can resume after a crash because bindings, not local timers,
// contain the deadline, current restriction and last waiting occurrence.
const { MongoClient } = require('mongodb')
const { setTimeout: delay } = require('node:timers/promises')
const { isDeepStrictEqual } = require('node:util')
const { readInventory } = require('./app/services/alarm-writers')
const {
  reconcile,
  readiness,
  controlBlockers,
} = require('./app/services/managed-controls')

function check(ok, code = 'INVALID_CONTROL') {
  if (!ok) throw new Error(code)
}

// No transfer plan or write privilege is required for a point inspection.
// Return counts only after the owner and public projection agree on identity.
async function inspectPoint(db, point, group1, generation, epoch) {
  check(
    [point, generation, epoch].every((n) => Number.isSafeInteger(n) && n > 0) &&
      typeof group1 === 'string' &&
      group1.trim() &&
      group1.length <= 256,
    'USAGE'
  )
  return db.client.withSession({ snapshot: true }, async (session) => {
    const opts = { session, readPreference: 'primary', maxTimeMS: 3000 }
    const owner = await db.collection('managedAlarmOwners').findOne(
      {
        _id: point,
        group1,
        generation,
        epoch,
        mode: 'managed',
        writer: 'engine',
      },
      { ...opts, projection: { transfer: 1, drift: 1 } }
    )
    const source = await db.collection('realtimeData').findOne(
      {
        _id: point,
        group1,
        pointGeneration: generation,
      },
      { ...opts, projection: { alarmOwnership: 1 } }
    )
    check(
      owner && isDeepStrictEqual(source?.alarmOwnership, { generation, epoch }),
      'STALE_OWNER'
    )
    const bindings = await db
      .collection('managedAlarmControls')
      .find({ point }, opts)
      .limit(101)
      .toArray()
    check(bindings.length <= 100, 'CONTROL_LIMIT')
    check(
      bindings.every(
        (c) =>
          c.point === point &&
          c.group1 === group1 &&
          c.epoch === epoch &&
          c.generation === generation
      ),
      'STALE_OWNER'
    )
    const controls = readiness(bindings, new Date())
    const blockers = controlBlockers(controls)
    if (owner.transfer) blockers.push('TRANSFER_IN_PROGRESS')
    if (owner.drift?.length) blockers.push('CONFIG_DRIFT')
    if (!(await readInventory(db, opts)).compatible)
      blockers.push('INCOMPATIBLE_WRITERS')
    return { checked: bindings.length, controls, blockers }
  })
}

function labOnly(db) {
  const { hosts, directConnection } = db.client.options
  check(
    process.env.NODE_TEST_CONTEXT &&
      db.databaseName === 'alarm_test' &&
      directConnection &&
      hosts.length === 1 &&
      hosts[0].host === '127.0.0.1',
    'LAB_ONLY'
  )
}

async function sweep(db, signal) {
  labOnly(db)
  const report = { checked: 0, changed: 0, refused: 0 }
  const bindings = db.collection('managedAlarmControls')
  const cursor = bindings
    .find(
      {},
      {
        projection: { _id: 1 },
        readPreference: 'primary',
        batchSize: 32,
        maxTimeMS: 3000,
      }
    )
    .sort({ _id: 1 })
  // One binding per transaction lets a fenced or malformed point wait
  // without delaying expiry at unrelated stations.
  for await (const { _id } of cursor) {
    if (signal?.aborted) break
    report.checked++
    try {
      check(typeof _id === 'string' && /^[a-f0-9]{24}$/.test(_id))
      const changed = await db.client.withSession((session) =>
        session.withTransaction(
          async () => {
            const opts = { session, readPreference: 'primary', maxTimeMS: 2000 }
            const [updated] = await reconcile(db, { _id }, opts, null, check)
            return updated
          },
          {
            readConcern: { level: 'snapshot' },
            writeConcern: { w: 'majority' },
            readPreference: 'primary',
            timeoutMS: 5000,
          }
        )
      )
      if (changed) report.changed++
    } catch (err) {
      if (
        ![
          'INVALID_CONTROL',
          'INVALID_DEADLINE',
          'STALE',
          'STALE_OWNER',
        ].includes(err.message) &&
        err.code !== 11000
      )
        throw err
      report.refused++
    }
  }
  return report
}

async function run(db, signal, emit) {
  while (!signal.aborted) {
    await emit(await sweep(db, signal))
    if (!signal.aborted)
      await delay(1000, undefined, { signal }).catch((err) => {
        if (err.name !== 'AbortError') throw err
      })
  }
}

async function main() {
  const [action, ...extra] = process.argv.slice(2)
  const uri = process.env.JS_ALARM_DEADLINE_URI
  const inspect = action === '--inspect'
  check(
    uri &&
      (inspect ?
        extra.length === 5
      : !extra.length && ['--once', '--watch'].includes(action)),
    'USAGE'
  )
  const client = new MongoClient(uri, {
    maxPoolSize: 1,
    serverSelectionTimeoutMS: 5000,
  })
  const db = client.db()
  if (inspect) check(extra[0] === db.databaseName, 'DATABASE_MISMATCH')
  else labOnly(db)
  const stop = new AbortController()
  const emit = (result) => console.log(JSON.stringify(result))
  process.once('SIGTERM', () => stop.abort())
  process.once('SIGINT', () => stop.abort())
  try {
    const hello = await db.command({ hello: 1 })
    check(hello.setName && hello.isWritablePrimary, 'PRIMARY_REQUIRED')
    if (inspect) {
      const [, point, station, generation, epoch] = extra
      const report = await inspectPoint(
        db,
        Number(point),
        station,
        Number(generation),
        Number(epoch)
      )
      emit(report)
      if (report.blockers.length) process.exitCode = 2
    } else if (action === '--watch') await run(db, stop.signal, emit)
    else {
      const report = await sweep(db)
      emit(report)
      if (report.refused) process.exitCode = 2
    }
  } finally {
    await client.close()
  }
}
if (require.main === module)
  main().catch((err) => {
    console.error(
      (
        [
          'USAGE',
          'LAB_ONLY',
          'PRIMARY_REQUIRED',
          'DATABASE_MISMATCH',
          'STALE_OWNER',
          'CONTROL_LIMIT',
        ].includes(err.message)
      ) ?
        err.message
      : 'DEADLINE_FAILED'
    )
    process.exitCode = 1
  })
module.exports = { sweep, run, inspectPoint }
