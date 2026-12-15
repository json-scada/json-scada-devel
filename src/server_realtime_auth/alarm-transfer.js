'use strict'

// Offline, single-point transfer. No HTTP route, service startup or live
// processor hook. The H6 simulator is the only available execution adapter.
const { MongoClient } = require('mongodb')
const { readFileSync } = require('node:fs')
const { discover } = require('./alarm-schema')
const { fixture } = require('./app/services/managed-transfer')

const operations = new Map([
  ['--preview', 'preview'],
  ['--checkpoint', 'checkpoint'],
  ['--finish', 'commit'],
  ['--reconcile', 'reconcile'],
])
const label = (s, max) =>
  typeof s === 'string' && s.trim() === s && s.length > 0 && s.length <= max
function validate(action, input) {
  const op = operations.get(action)
  const write = op === 'checkpoint' || op === 'commit'
  const fields = ['group1', 'point', 'generation', 'epoch', 'writer', 'id']
  if (write) fields.push('digest', 'actor', 'reason')
  if (
    !op ||
    !input ||
    Object.keys(input).length !== fields.length ||
    !fields.every((k) => Object.hasOwn(input, k)) ||
    !label(input.group1, 256) ||
    !label(input.writer, 128) ||
    !label(input.id, 24) ||
    !/^[0-9a-f]{24}$/.test(input.id) ||
    ![input.point, input.generation, input.epoch].every(
      (n) => Number.isSafeInteger(n) && n > 0
    ) ||
    (write &&
      (!label(input.actor, 128) ||
        !label(input.reason, 512) ||
        !label(input.digest, 64) ||
        !/^[0-9a-f]{64}$/.test(input.digest)))
  )
    throw new Error('INVALID_REQUEST')
  return op
}
async function transfer(db, action, input) {
  const op = validate(action, input)
  const { digest, actor, reason, ...scope } = input
  if (db.databaseName === 'alarm_test' && process.env.NODE_TEST_CONTEXT) {
    const run = fixture(db)
    return run(scope, op, digest ? { digest, actor, reason } : undefined)
  }
  const report = await discover(db)
  const source =
    op === 'preview' && report.domain === 'engineering' ?
      await db.collection('realtimeData').findOne(
        {
          _id: scope.point,
          group1: scope.group1,
          pointGeneration: scope.generation,
        },
        {
          projection: { tag: 1, group1: 1, pointGeneration: 1 },
          maxTimeMS: 2000,
          readPreference: 'primary',
        }
      )
    : undefined
  // Qualification alone must never turn a fixture into a live writer.
  return {
    scope,
    source,
    blocked: true,
    reason: report.managedAllowed ? 'NO_LIVE_ADAPTER' : 'INCOMPATIBLE_WRITERS',
    ready: report.ready,
    conflicts: report.conflicts,
    compatibility: report.compatibility,
  }
}
async function main() {
  const [action, name, file, ...extra] = process.argv.slice(2)
  const uri = process.env.JS_ALARM_TRANSFER_URI
  if (!uri || !name || !file || extra.length || !operations.has(action))
    throw new Error('USAGE')
  const input = JSON.parse(readFileSync(file, 'utf8'))
  validate(action, input)
  const client = new MongoClient(uri, {
    maxPoolSize: 1,
    serverSelectionTimeoutMS: 5000,
    readPreference: 'primary',
  })
  try {
    const db = client.db()
    if (db.databaseName !== name) throw new Error('DATABASE_MISMATCH')
    const hello = await db.command({ hello: 1 })
    if (!hello.setName || !hello.isWritablePrimary)
      throw new Error('PRIMARY_REQUIRED')
    const result = await transfer(db, action, input)
    console.log(JSON.stringify(result, null, 2))
    if (result.blocked || result.blockers?.length || result.matches === false)
      process.exitCode = 2
  } finally {
    await client.close()
  }
}
if (require.main === module)
  main().catch((e) => {
    // Do not print driver errors, URI contents or untrusted request text.
    const code =
      e.constructor === Error && /^[A-Z_]+$/.test(e.message) ?
        e.message
      : 'TRANSFER_FAILED'
    console.error(code)
    process.exitCode = 1
  })
module.exports = { transfer }
