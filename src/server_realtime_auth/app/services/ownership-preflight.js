'use strict'

// Production inspection is read-only. Never authorize writes from a preview.
const { isDeepStrictEqual } = require('node:util')
const { BSON } = require('mongodb')
const { createHash } = require('node:crypto')
const { baseline } = require('./managed-configuration')
const { inspect } = require('./transfer-review')
const { controlBlockers } = require('./managed-controls')
const { readInventory } = require('./alarm-writers')

async function preflight(db, scope) {
  return db.client.withSession({ snapshot: true }, async (session) => {
    const opts = { session, readPreference: 'primary', maxTimeMS: 3000 }
    const { point, group1, generation, epoch, writer, id } = scope
    const compatibility = await readInventory(db, opts)
    const blockers = []
    if (!compatibility.compatible) blockers.push('INCOMPATIBLE_WRITERS')
    const row = await db
      .collection('realtimeData')
      .findOne({ _id: point }, opts)
    const matches = row?.group1 === group1 && row.pointGeneration === generation
    if (!matches) blockers.push('POINT_MISMATCH')
    else if (
      row.origin !== 'supervised' ||
      !['analog', 'digital'].includes(row.type)
    )
      blockers.push('UNSUPPORTED_SOURCE')
    const owner = await db
      .collection('managedAlarmOwners')
      .findOne({ _id: point }, opts)
    const forward = writer === 'legacy'
    const mode = forward ? 'legacy' : 'managed'
    const plan = owner?.cutover
    if (!owner) blockers.push('NO_OWNERSHIP_MANIFEST')
    else if (
      owner.group1 !== group1 ||
      owner.generation !== generation ||
      owner.epoch !== epoch ||
      owner.writer !== writer ||
      owner.mode !== mode ||
      !Number.isSafeInteger(owner.sequence) ||
      owner.sequence < 0
    )
      blockers.push('STALE_OWNER')
    else if (
      !['legacy', 'engine'].includes(writer) ||
      plan?.approved !== true ||
      plan.id !== id ||
      plan.epoch !== epoch ||
      plan.from !== writer ||
      plan.to !== (forward ? 'engine' : 'legacy') ||
      typeof plan.capture !== 'string' ||
      !plan.capture.trim() ||
      [plan.from, plan.to].includes(plan.capture)
    )
      blockers.push('NOT_APPROVED')
    else if (
      !Array.isArray(owner.queue) ||
      owner.queue.length > 100 ||
      !Array.isArray(owner.timers) ||
      owner.timers.length > 100 ||
      !Number.isSafeInteger(owner.applied) ||
      owner.applied < 0 ||
      !Number.isSafeInteger(owner.accepted) ||
      owner.accepted !== owner.applied + owner.queue.length
    )
      blockers.push('INPUT_GAP')
    else if (
      owner.transfer &&
      (!isDeepStrictEqual(owner.transfer.plan, plan) ||
        owner.transfer.boundary !== owner.applied ||
        owner.transfer.reviewed !== true)
    )
      blockers.push('INVALID_BARRIER')
    let review
    if (
      matches &&
      owner &&
      !blockers.some((b) => b !== 'INCOMPATIBLE_WRITERS')
    ) {
      if (
        !isDeepStrictEqual(owner.baseline, baseline(row)) ||
        owner.drift?.length
      )
        blockers.push('CONFIG_DRIFT')
      if (
        forward ?
          Object.hasOwn(row, 'alarmOwnership')
        : !isDeepStrictEqual(row.alarmOwnership, { generation, epoch })
      )
        blockers.push('PROJECTION_MISMATCH')
      try {
        const result = await inspect(db, owner, opts, false, new Date())
        const { controls } = result
        blockers.push(...controlBlockers(controls), ...result.blockers)
        review = {
          controls,
          counts: result.counts,
          boundary: result.boundary,
          applied: result.applied,
          accepted: result.accepted,
          sequence: owner.sequence,
          digest: result.digest,
        }
      } catch (err) {
        if (!['NO_RECEIPT', 'TRANSFER_LIMIT'].includes(err.message)) throw err
        blockers.push(err.message)
      }
    }
    // Do not discard returned, unacknowledged rows or active acknowledged
    // rows. A legacy obligation needs an explicit migration adapter.
    const open = await db
      .collection('alarmsData')
      .find(
        {
          pointKey: point,
          $or: [{ active: { $ne: false } }, { ack: { $ne: 1 } }],
        },
        {
          ...opts,
          projection: { group1: 1, active: 1, ack: 1, alarmOwnership: 1 },
        }
      )
      .sort({ _id: 1 })
      .limit(101)
      .toArray()
    if (open.length > 100) blockers.push('TRANSFER_LIMIT')
    if (
      open.some(
        (r) =>
          r.group1 !== group1 ||
          (forward ?
            Object.hasOwn(r, 'alarmOwnership')
          : !isDeepStrictEqual(r.alarmOwnership, { generation, epoch }))
      )
    )
      blockers.push('OCCURRENCE_MISMATCH')
    if (open.length || row?.alarmed === true)
      blockers.push('OUTSTANDING_PROJECTION')
    const digest = createHash('sha256')
      .update(
        BSON.serialize({
          scope,
          compatibility,
          point:
            matches ?
              {
                baseline: baseline(row),
                tag: row.tag,
                alarmed: row.alarmed,
                ownership: row.alarmOwnership,
              }
            : null,
          review,
          open,
          blockers,
        })
      )
      .digest('hex')
    return {
      compatibility,
      blockers: [...new Set(blockers)],
      review,
      digest,
      source:
        matches ?
          { _id: point, tag: row.tag, group1, pointGeneration: generation }
        : null,
      outstanding: open.length <= 100 ? open.length : null,
    }
  })
}
module.exports = { preflight }
