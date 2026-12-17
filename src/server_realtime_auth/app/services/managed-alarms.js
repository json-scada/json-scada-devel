'use strict'

// Phase H laboratory only. A private projection is populated by the test
// importer. Neither the legacy collections nor the shadow journal are writable
// through this service.
const audio = require('./managed-audio')
const controls = require('./managed-controls')
const { randomUUID } = require('node:crypto')
const { alarmPrincipal } = require('./user-rights')

const { enabled, configuration } = require('./managed-configuration')

const MAX = 100
const lifetime = 30000
const snapshotPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const positive = (n) => Number.isSafeInteger(n) && n > 0
class Refusal extends Error {
  constructor(code, status = 400) {
    super(code)
    this.status = status
  }
}
function check(ok, code = 'INVALID_INPUT', status) {
  if (!ok) throw new Refusal(code, status)
}

function validId(id) {
  if (typeof id !== 'string' || id.length > 58) return false
  const m = /^([a-f0-9]{24})\/([1-9]\d*)\/([1-9]\d*)$/.exec(id)
  return !!m && positive(Number(m[2])) && positive(Number(m[3]))
}

function targets(input) {
  check(Array.isArray(input) && input.length && input.length <= MAX)
  const seen = new Set()
  return input.map((t) => {
    check(
      validId(t?.id) &&
        positive(t.version) &&
        positive(t.epoch) &&
        !seen.has(t.id)
    )
    seen.add(t.id)
    return { id: t.id, version: t.version, epoch: t.epoch }
  })
}

// All clients must supply the exact rows they reviewed. A commit never
// evaluates a station, time range or "all alarms" predicate again.
async function operate(db, token, op, input, session) {
  const opts = { session, readPreference: 'primary', maxTimeMS: 2000 }
  const actor = await alarmPrincipal(db, token, session)
  check(actor, 'FORBIDDEN', 403)
  const groups = actor.rights.group1List
  const scope = groups.length ? { group1: { $in: groups } } : {}
  if (op === 'audio') return audio.overview(db, scope, opts, check)
  const rows = db.collection('managedAlarmOccurrences')
  const owners = db.collection('managedAlarmOwners')
  const snapshots = db.collection('managedAlarmSnapshots')
  const actions = db.collection('managedAlarmActions')
  const identity = { actor: actor.id, login: token.jti }
  if (op === 'configuration' || op === 'activate')
    return configuration(db, scope, opts, actor, check, op, input)
  if (op === 'control')
    return (await controls.reconcile(db, scope, opts, actor, check, input))[0]
  if (op === 'list' || op === 'overview') {
    const restrictions = await controls.reconcile(db, scope, opts, actor, check)
    const filter = {
      ...scope,
      $or: [{ active: true }, { acknowledged: false }],
    }
    // Only the on-demand viewer asks for totals. Count before the row limit
    // and in the same snapshot, independently of the legacy alarm list.
    const overview = op === 'overview'
    const summary =
      overview ?
        await rows
          .aggregate(
            [
              { $match: filter },
              {
                $group: {
                  _id: {
                    position: '$position',
                    priority: '$raised.rule.priority',
                  },
                  active: {
                    $sum: {
                      $cond: [
                        { $and: ['$active', { $not: ['$acknowledged'] }] },
                        1,
                        0,
                      ],
                    },
                  },
                  acknowledged: { $sum: { $cond: ['$acknowledged', 1, 0] } },
                  returned: { $sum: { $cond: ['$active', 0, 1] } },
                },
              },
              { $sort: { '_id.priority': 1, '_id.position': 1 } },
              {
                $project: {
                  _id: 0,
                  position: '$_id.position',
                  priority: '$_id.priority',
                  active: 1,
                  acknowledged: 1,
                  returned: 1,
                },
              },
            ],
            { ...opts, allowDiskUse: false }
          )
          .toArray()
      : null
    const items = await rows
      .find(filter, opts)
      .sort(
        overview ?
          {
            acknowledged: 1,
            'raised.rule.priority': 1,
            'raised.at': -1,
            _id: 1,
          }
        : { 'raised.at': -1, _id: 1 }
      )
      .limit(MAX + 1)
      .toArray()
    return {
      ...(overview ?
        {
          summary,
          controls: restrictions,
          asOf: new Date(),
          ...(await audio.overview(db, scope, opts, check)),
        }
      : {}),
      limited: items.length > MAX,
      items: items.slice(0, MAX).map((r) => ({
        id: r._id,
        version: r.version,
        epoch: r.epoch,
        tag: r.tag,
        group1: r.group1,
        active: r.active,
        acknowledged: r.acknowledged,
        position: r.position,
        priority: r.raised.rule.priority,
        response: r.response,
        raisedAt: r.raised.at,
      })),
    }
  }
  check(actor.rights.ackAlarms, 'FORBIDDEN', 403)
  if (op === 'silence') {
    await controls.reconcile(db, scope, opts, actor, check)
    return audio.silence(db, scope, opts, check, input, identity)
  }
  let selection, key
  if (op === 'prepare') {
    selection = targets(input.targets)
    key = randomUUID()
  } else {
    check(
      op === 'ack' &&
        typeof input.snapshot === 'string' &&
        snapshotPattern.test(input.snapshot)
    )
    key = input.snapshot
    const receipt = await actions.findOne({ _id: key, ...identity }, opts)
    if (receipt) {
      check(
        receipt.groups.every((g) => !groups.length || groups.includes(g)),
        'FORBIDDEN',
        403
      )
      return receipt.result
    }
    const frozen = await snapshots.findOne({ _id: key, ...identity }, opts)
    check(frozen, 'UNKNOWN_SNAPSHOT', 404)
    check(frozen.expiresAt > new Date(), 'EXPIRED', 409)
    selection = targets(frozen.targets)
  }
  const selected = await rows
    .find({ ...scope, _id: { $in: selection.map((t) => t.id) } }, opts)
    .toArray()
  check(selected.length === selection.length, 'UNAVAILABLE_TARGET', 409)
  const byId = new Map(selected.map((r) => [r._id, r]))
  const points = new Map()
  for (const t of selection) {
    const row = byId.get(t.id)
    check(
      row.version === t.version &&
        row.epoch === t.epoch &&
        row.acknowledged === false,
      'STALE',
      409
    )
    const { point, generation, rule, qualifier } = row.raised
    check(
      positive(point) &&
        positive(generation) &&
        positive(qualifier) &&
        row.raised.occurrence === row._id &&
        row._id === rule.id + '/' + generation + '/' + qualifier,
      'STALE',
      409
    )
    const owner = {
      _id: point,
      group1: row.group1,
      generation,
      epoch: t.epoch,
      mode: 'managed',
    }
    const prior = points.get(point)
    check(
      !prior ||
        (prior.group1 === owner.group1 &&
          prior.epoch === owner.epoch &&
          prior.generation === generation),
      'STALE',
      409
    )
    points.set(point, owner)
  }
  const sequences = []
  // Every change of owner or drain barrier must update the same document.
  // The write conflict forces a transaction retry and ownership recheck.
  for (const [, filter] of [...points].sort(([a], [b]) => a - b)) {
    const owner =
      op === 'prepare' ?
        await owners.findOne(filter, opts)
      : await owners.findOneAndUpdate(
          filter,
          { $inc: { sequence: 1 } },
          { ...opts, returnDocument: 'after' }
        )
    check(owner, 'STALE_OWNER', 409)
    sequences.push({
      point: owner._id,
      epoch: owner.epoch,
      sequence: owner.sequence,
    })
  }
  if (op === 'prepare') {
    const expiresAt = new Date(Date.now() + lifetime)
    await snapshots.insertOne(
      { _id: key, ...identity, expiresAt, targets: selection },
      opts
    )
    return { snapshot: key, expiresAt, count: selection.length }
  }
  const at = new Date()
  const update = await rows.bulkWrite(
    selection.map((t) => ({
      updateOne: {
        filter: {
          _id: t.id,
          version: t.version,
          epoch: t.epoch,
          acknowledged: false,
          ...scope,
        },
        update: {
          $set: { acknowledged: true, ackUser: actor.name, ackAt: at },
          $inc: { version: 1 },
        },
      },
    })),
    opts
  )
  check(update.matchedCount === selection.length, 'STALE', 409)
  const used = await snapshots.deleteOne(
    { _id: key, ...identity, expiresAt: { $gt: new Date() } },
    opts
  )
  check(used.deletedCount === 1, 'EXPIRED', 409)
  const result = { snapshot: key, count: selection.length, at }
  await actions.insertOne(
    {
      _id: key,
      ...identity,
      username: actor.name,
      groups: [...new Set(selected.map((r) => r.group1))],
      sequences,
      targets: selection,
      result,
    },
    opts
  )
  return result
}

let inFlight = 0
let audioReads = 0
const initialized = new WeakMap()
async function execute(db, token, op, input) {
  check(enabled && db?.databaseName === 'alarm_test', 'DISABLED', 404)
  check(token?.id && token.jti, 'FORBIDDEN', 403)
  check(input && typeof input === 'object' && !Array.isArray(input))
  const field =
    op === 'prepare' ? 'targets'
    : op === 'ack' ? 'snapshot'
    : null
  check(
    op === 'configuration' ||
      op === 'activate' ||
      op === 'control' ||
      Object.keys(input).every((key) =>
        op === 'silence' ? ['route', 'generation'].includes(key) : key === field
      )
  )
  // Reserve half the existing capacity for operator requests.
  check(inFlight < 4 && (op !== 'audio' || audioReads < 2), 'BUSY', 503)
  inFlight++
  if (op === 'audio') audioReads++
  try {
    if (op !== 'audio' && !initialized.has(db)) {
      initialized.set(
        db,
        db
          .collection('managedAlarmSnapshots')
          .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 60 })
          .catch((e) => {
            initialized.delete(db)
            throw e
          })
      )
    }
    if (op !== 'audio') await initialized.get(db)
    return await db.client.withSession((session) =>
      session.withTransaction(() => operate(db, token, op, input, session), {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary',
        timeoutMS: 5000,
      })
    )
  } catch (e) {
    if (e instanceof Refusal) throw e
    if (e.message === 'INVALID_PRINCIPAL') throw new Refusal('FORBIDDEN', 403)
    throw new Refusal('UNAVAILABLE', 503)
  } finally {
    if (op === 'audio') audioReads--
    inFlight--
  }
}
module.exports = { enabled, execute, Refusal }
