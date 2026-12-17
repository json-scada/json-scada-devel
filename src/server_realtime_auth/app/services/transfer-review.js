'use strict'

const { createHash } = require('node:crypto')
const { BSON } = require('mongodb')
const { readiness } = require('./managed-controls')
const { isDeepStrictEqual } = require('node:util')

function check(ok, code) {
  if (!ok) throw new Error(code)
}

// The private fixture can prove equivalence to a legacy point only when
// quiescent. Count even returned, acknowledged occurrences awaiting reset.
const outstanding = [
  { active: { $ne: false } },
  { acknowledged: { $ne: true } },
  ...[
    'latched',
    'latch',
    'resetRequired',
    'raised.latched',
    'raised.rule.latched',
  ].map((field) => ({
    [field]: { $exists: true, $nin: [false, null] },
  })),
]
function latched(row) {
  return !!(
    row.latched ||
    row.latch ||
    row.resetRequired ||
    row.raised?.latched ||
    row.raised?.rule?.latched
  )
}
function hash(doc) {
  return createHash('sha256').update(BSON.serialize(doc)).digest('hex')
}
async function inspect(db, owner, opts, creating = false, reviewAt) {
  const {
    _id: point,
    group1,
    generation,
    epoch,
    cutover: plan,
    queue,
    timers,
  } = owner
  const rows = await db
    .collection('managedAlarmOccurrences')
    .find({ 'raised.point': point, $or: outstanding }, opts)
    .sort({ _id: 1 })
    .limit(101)
    .toArray()
  const bindings = await db
    .collection('managedAlarmControls')
    .find({ point }, opts)
    .sort({ _id: 1 })
    .limit(101)
    .toArray()
  check(rows.length <= 100 && bindings.length <= 100, 'TRANSFER_LIMIT')
  const blockers = []
  if (
    rows.some(
      (r) =>
        r.group1 !== group1 ||
        r.raised?.generation !== generation ||
        r.epoch !== epoch ||
        typeof r.active !== 'boolean' ||
        typeof r.acknowledged !== 'boolean'
    ) ||
    bindings.some(
      (c) =>
        c.group1 !== group1 || c.generation !== generation || c.epoch !== epoch
    )
  )
    blockers.push('STALE_OWNER')
  if (queue.length) {
    const keys = queue.map((_, i) =>
      ['input', point, generation, owner.applied + i + 1].join('/')
    )
    const evidence = await db
      .collection('managedAlarmActions')
      .find({ _id: { $in: keys }, point, generation, group1, epoch }, opts)
      .toArray()
    const byId = new Map(evidence.map((r) => [r._id, r]))
    const action = owner.transfer ? 'buffer' : 'enqueue'
    if (
      queue.some((entry, i) => {
        const record = byId.get(keys[i])
        return (
          entry.offset !== owner.applied + i + 1 ||
          record?.action !== action ||
          !isDeepStrictEqual(record.event, entry)
        )
      })
    )
      blockers.push('INPUT_GAP')
  }
  // Capture may append to the queue during the barrier. It cannot remove
  // existing rows, change their raised identity, or lose a timer or binding.
  // An acknowledgement can legitimately close an already returned row.
  const obligations = {
    rows: rows.map((r) => ({
      id: r._id,
      raised: hash(r.raised),
      active: r.active,
      latched: latched(r),
    })),
    controls: bindings.map((c) => ({ id: c._id, digest: hash(c) })),
    timers: hash({ timers }),
    ownerState: hash({
      latch: owner.latch,
      latched: owner.latched,
      latches: owner.latches,
      resetRequired: owner.resetRequired,
      releases: owner.releases,
    }),
  }
  if (owner.transfer?.reviewed && !creating) {
    const receipt = await db.collection('managedAlarmActions').findOne(
      {
        _id: ['transfer', point, generation, plan.id, 'begin'].join('/'),
        group1,
        point,
        generation,
        epoch,
      },
      opts
    )
    const prior = receipt?.result.after
    check(
      prior?.obligations && prior.boundary === owner.transfer.boundary,
      'NO_RECEIPT'
    )
    const saved = prior.obligations
    const current = new Map(rows.map((r) => [r._id, r]))
    const missing = saved.rows
      .filter((r) => !current.has(r.id))
      .map((r) => r.id)
    if (missing.length) {
      const closed = await db
        .collection('managedAlarmOccurrences')
        .find(
          {
            _id: { $in: missing },
            group1,
            epoch,
            'raised.point': point,
            'raised.generation': generation,
            active: false,
            acknowledged: true,
          },
          opts
        )
        .toArray()
      for (const row of closed) current.set(row._id, row)
    }
    if (
      saved.ownerState !== obligations.ownerState ||
      saved.timers !== obligations.timers ||
      saved.controls.some(
        ({ id, digest }) =>
          !obligations.controls.some((c) => c.id === id && c.digest === digest)
      ) ||
      saved.rows.some((r) => {
        const row = current.get(r.id)
        return (
          !row ||
          r.active !== row.active ||
          r.raised !== hash(row.raised) ||
          (r.latched && !latched(row))
        )
      })
    )
      blockers.push('OBLIGATION_GAP')
  }
  const counts = {
    open: rows.length,
    unacknowledged: rows.filter((r) => !r.acknowledged).length,
    latched: rows.filter(latched).length,
    controls: bindings.length,
    timers: timers.length,
    queued: queue.length,
    impaired: bindings.filter(
      (c) =>
        c.shelf ||
        c.service ||
        c.pending ||
        c.waiting ||
        c.shift ||
        c.mode !== 'off' ||
        latched(c)
    ).length,
  }
  if (plan.to === 'legacy') {
    if (
      counts.latched ||
      latched(owner) ||
      Object.keys(owner.latches || {}).length
    )
      blockers.push('LATCH')
    if (rows.length) blockers.push('OPEN_OCCURRENCE')
    if (counts.impaired) blockers.push('IMPAIRMENT')
    if (timers.length) blockers.push('TIMER')
    if (queue.length) blockers.push('PENDING_INPUT')
    if (Object.keys(owner.releases || {}).length)
      blockers.push('MANAGED_RELEASE')
  }
  // Hash full documents, including versions and deadlines, not just counts.
  const digest = createHash('sha256')
  for (const row of [owner, ...rows, ...bindings])
    digest.update(BSON.serialize(row))
  return {
    point,
    group1,
    generation,
    epoch,
    writer: owner.writer,
    to: plan.to,
    plan: plan.id,
    sequence: owner.sequence,
    accepted: owner.accepted,
    applied: owner.applied,
    boundary: owner.transfer?.boundary ?? null,
    counts,
    ...(reviewAt ? { controls: readiness(bindings, reviewAt) } : {}),
    obligations,
    blockers,
    digest: digest.digest('hex'),
  }
}
module.exports = { inspect, outstanding }
