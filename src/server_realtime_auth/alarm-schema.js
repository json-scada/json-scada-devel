'use strict'

// Explicit offline upgrade only. Never invoked by the service or processors.
const { MongoClient } = require('mongodb')
const indexes = require('./app/services/alarm-indexes')
const { inventory } = require('./app/services/alarm-writers')
const targetVersion = 1
const metadata = 'alarmSchemaVersions'
const read = { readPreference: 'primary', maxTimeMS: 10000 }
const write = { writeConcern: { w: 'majority' }, maxTimeMS: 120000 }
const domains = { alarm_reporting: 'reporting', alarmShadow: 'shadow' }
function domainOf(name) {
  if (!name || ['admin', 'config', 'local', 'test'].includes(name))
    throw new Error('INVALID_DATABASE')
  return Object.hasOwn(domains, name) ? domains[name] : 'engineering'
}
function sameKey(a, b) {
  return JSON.stringify(Object.entries(a)) === JSON.stringify(Object.entries(b))
}
function matches(index, spec) {
  return (
    sameKey(index.key, spec.key) &&
    !!index.unique === !!spec.unique &&
    !index.hidden &&
    !index.sparse &&
    !index.partialFilterExpression &&
    !index.collation &&
    index.expireAfterSeconds === undefined &&
    !index.buildUUID &&
    !index.prepareUnique
  )
}
// Missing scalar unique indexes need a data check as well as a catalog
// check. Do not expose duplicate submission keys or principal names.
async function duplicates(db, name, key) {
  const fields = Object.keys(key).map((k) => ({ $ifNull: ['$' + k, null] }))
  const result = await db
    .collection(name)
    .aggregate(
      [
        { $group: { _id: fields, n: { $sum: 1 } } },
        { $match: { n: { $gt: 1 } } },
        { $limit: 1 },
        { $project: { _id: 0, n: 1 } },
      ],
      { ...read, allowDiskUse: false }
    )
    .toArray()
  return result.length > 0
}

async function discover(db) {
  const domain = domainOf(db.databaseName)
  const catalog = indexes[domain] || {}
  const conflicts = [],
    missing = []
  const names = [metadata, ...Object.keys(catalog)]
  if (domain === 'engineering')
    names.push('alarmIssueCounters', 'processInstances')
  if (domain === 'shadow') names.push('checkpoint')
  const collections = await db
    .listCollections({ name: { $in: names } }, read)
    .toArray()
  for (const c of collections) {
    if (c.type !== 'collection' || c.options?.capped || c.options?.collation)
      conflicts.push(c.name + ':UNSUPPORTED_COLLECTION')
  }
  const has = (name) =>
    collections.some((c) => c.name === name && c.type === 'collection')
  const marker =
    has(metadata) ?
      await db.collection(metadata).findOne({ _id: 'schema' }, read)
    : null
  if (marker && (marker.domain !== domain || marker.version !== targetVersion))
    conflicts.push('UNSUPPORTED_SCHEMA')
  for (const [name, specs] of Object.entries(catalog)) {
    const existing =
      has(name) ?
        await db
          .runCursorCommand(
            {
              listIndexes: name,
              includeBuildUUIDs: true,
              cursor: {},
              maxTimeMS: read.maxTimeMS,
            },
            { readPreference: 'primary' }
          )
          .toArray()
      : []
    if (existing.some((idx) => idx.buildUUID || !idx.key)) {
      conflicts.push(name + ':INDEX_BUILD_IN_PROGRESS')
      continue
    }
    for (const spec of specs) {
      const indexName = Object.entries(spec.key).flat().join('_')
      if (existing.some((idx) => matches(idx, spec))) continue
      if (
        existing.some(
          (idx) => idx.name === indexName || sameKey(idx.key, spec.key)
        )
      )
        conflicts.push(name + '.' + indexName + ':INDEX_CONFLICT')
      else {
        missing.push({ collection: name, ...spec })
        if (spec.unique && has(name) && (await duplicates(db, name, spec.key)))
          conflicts.push(name + '.' + indexName + ':DUPLICATE_KEY')
      }
    }
  }
  let counter, compatibility
  if (domain === 'engineering') {
    const existing = await db
      .collection('alarmIssueCounters')
      .findOne({ _id: 'AM' }, read)
    const latest = await db
      .collection('alarmIssues')
      .findOne(
        { number: { $exists: true } },
        { ...read, projection: { number: 1 }, sort: { number: -1 } }
      )
    const highest = latest ? latest.number : 0
    if (
      !Number.isSafeInteger(highest) ||
      highest < 0 ||
      (existing &&
        (!Number.isSafeInteger(existing.last) || existing.last < highest))
    )
      conflicts.push('INVALID_ISSUE_COUNTER')
    if (!existing) counter = highest
    const processes = await db
      .collection('processInstances')
      .find(
        {
          processName: {
            $in: [
              'CS_DATA_PROCESSOR',
              'SERVER_REALTIME',
              'ALARM_PROCESSOR',
              'ALARM_BEEP',
              'CS_CUSTOM_PROCESSOR',
              'MONGOWR',
            ],
          },
        },
        {
          ...read,
          projection: {
            processName: 1,
            processInstanceNumber: 1,
            enabled: 1,
            nodeNames: 1,
            activeNodeName: 1,
            softwareVersion: 1,
          },
        }
      )
      .sort({ processName: 1, processInstanceNumber: 1 })
      .toArray()
    compatibility = inventory(processes)
  }
  if (domain === 'shadow') {
    const cp = await db
      .collection('checkpoint')
      .findOne(
        { _id: 'shadow' },
        { ...read, projection: { manifest: 1, epoch: 1, version: 1 } }
      )
    if (
      cp &&
      (!cp.manifest ||
        !Number.isSafeInteger(cp.epoch) ||
        cp.epoch < 1 ||
        !Number.isSafeInteger(cp.version) ||
        cp.version < 0)
    )
      conflicts.push('INVALID_SHADOW_CHECKPOINT')
  }
  const ready =
    !!marker && !conflicts.length && !missing.length && counter === undefined
  return {
    database: db.databaseName,
    domain,
    version: marker ? marker.version : 0,
    targetVersion,
    ready,
    conflicts,
    missing,
    initializeCounter: counter,
    compatibility,
    managedAllowed: ready && !!compatibility?.compatible,
  }
}

async function migrate(db, apply = false, onIndex) {
  const plan = await discover(db)
  if (!apply || plan.conflicts.length || plan.ready) return plan
  // The catalog itself is the durable progress record. Never drop an index or
  // touch the version marker until every required definition is visible.
  for (const { collection, key, unique } of plan.missing) {
    await db
      .collection(collection)
      .createIndex(key, { ...write, ...(unique ? { unique: true } : {}) })
    onIndex?.(collection, key)
  }
  if (plan.initializeCounter !== undefined)
    await db
      .collection('alarmIssueCounters')
      .updateOne(
        { _id: 'AM' },
        { $setOnInsert: { last: plan.initializeCounter } },
        { ...write, upsert: true }
      )
  const verified = await discover(db)
  if (
    verified.conflicts.length ||
    verified.missing.length ||
    verified.initializeCounter !== undefined
  )
    return verified
  if (!verified.version)
    await db
      .collection(metadata)
      .updateOne(
        { _id: 'schema', domain: plan.domain, version: targetVersion },
        { $setOnInsert: { appliedAt: new Date() } },
        { ...write, upsert: true }
      )
  return discover(db)
}

async function main() {
  const [action, name, ...extra] = process.argv.slice(2)
  const uri = process.env.JS_ALARM_SCHEMA_URI
  if (
    !uri ||
    extra.length ||
    !name ||
    !['--dry-run', '--apply', '--check-managed'].includes(action)
  )
    throw new Error('USAGE')
  domainOf(name)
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
    const result = await migrate(
      db,
      action === '--apply',
      (collection, key) => {
        console.error(JSON.stringify({ created: collection, key }))
      }
    )
    console.log(JSON.stringify({ action, ...result }, null, 2))
    if (
      result.conflicts.length ||
      (action === '--apply' && !result.ready) ||
      (action === '--check-managed' && !result.managedAllowed)
    )
      process.exitCode = 2
  } finally {
    await client.close()
  }
}
if (require.main === module)
  main().catch((error) => {
    // Database errors can contain duplicate values or connection details.
    const safe = [
      'INVALID_DATABASE',
      'DATABASE_MISMATCH',
      'PRIMARY_REQUIRED',
      'USAGE',
    ]
    console.error(
      safe.includes(error.message) ?
        error.message
      : 'ALARM_SCHEMA_FAILED ' + (error.codeName || error.name)
    )
    process.exitCode = 1
  })
module.exports = { discover, migrate }
