'use strict'

// Phase H laboratory. Only the trusted fixture supplies policies, mode samples
// and pending qualifications. HTTP clients can request one versioned action.
const { randomUUID } = require('node:crypto')
const minute = 60000
const positive = (n) => Number.isSafeInteger(n) && n > 0
const fields = {
  shelve: ['minutes', 'reason'],
  unshelve: ['reason'],
  service: [
    'minutes',
    'reason',
    'workRef',
    'risk',
    'alternative',
    'coordination',
  ],
  test: ['passed', 'evidence'],
  restore: ['reason'],
  handover: ['reason'],
  accept: [],
}

function fresh(sample, now, age) {
  return (
    sample?.quality === 'good' &&
    sample.at instanceof Date &&
    sample.at <= now &&
    now - sample.at < age
  )
}

function evaluateMode(c, now) {
  const rule = c.policy.mode
  if (!rule) return 'off'
  const s = c.signal
  if (
    rule.approved !== true ||
    !positive(rule.version) ||
    typeof rule.equals !== 'string' ||
    !rule.equals ||
    !positive(rule.maxAgeMs) ||
    !positive(rule.stableMs) ||
    !fresh(s, now, rule.maxAgeMs) ||
    s.source !== rule.source ||
    typeof rule.source !== 'string' ||
    !rule.source ||
    typeof s.value !== 'string' ||
    !s.value ||
    s.conflict !== false ||
    s.oscillating !== false ||
    !(s.stableSince instanceof Date) ||
    !(s.at - s.stableSince >= rule.stableMs)
  )
    return 'uncertain'
  return s.value === rule.equals ? 'suppressed' : 'off'
}

function permissions(c, actor) {
  const operator =
    actor.rights.ackAlarms &&
    Array.isArray(c.policy.operators) &&
    c.policy.operators.includes(actor.id)
  const maintenance =
    Array.isArray(c.policy.maintainers) &&
    c.policy.maintainers.includes(actor.id)
  const can = []
  if (operator) {
    if (c.shelf) can.push('unshelve')
    else if (c.policy.shelvable === true && remaining(c) > 0) can.push('shelve')
    if (c.service?.test?.passed && c.service.test.by !== actor.id)
      can.push('restore')
    if (c.shelf || c.service || c.mode === 'suppressed' || c.pending) {
      can.push('handover')
      if (c.shift && !c.shift.accepted && c.shift.by !== actor.id)
        can.push('accept')
    }
  }
  if (maintenance) {
    if (c.service) can.push('test')
    else if (c.policy.maintainable === true) can.push('service')
  }
  return can
}

function remaining(c) {
  const { maxMinutes, budgetMinutes } = c.policy
  if (!positive(maxMinutes) || !positive(budgetMinutes)) return 0
  return Math.max(0, Math.min(maxMinutes, budgetMinutes - (c.usedMinutes ?? 0)))
}

function change(c, input, actor, now, check) {
  const { action } = input
  check(typeof action === 'string' && Object.hasOwn(fields, action))
  check(permissions(c, actor).includes(action), 'FORBIDDEN', 403)
  const allowed = ['id', 'version', 'epoch', 'action', ...fields[action]]
  check(Object.keys(input).every((k) => allowed.includes(k)))
  const details = { by: actor.id, name: actor.name, at: now }
  for (const k of fields[action]) {
    const value = input[k]
    if (k === 'minutes') {
      const max = action === 'shelve' ? remaining(c) : c.policy.reviewMinutes
      check(positive(max) && positive(value) && value <= max && value <= 525600)
      details.until = new Date(+now + value * minute)
    } else if (k === 'passed') {
      check(typeof value === 'boolean')
      details.passed = value
    } else {
      check(typeof value === 'string' && value.trim() && value.length <= 512)
      details[k] = value.trim()
    }
  }
  switch (action) {
    case 'shelve':
      c.usedMinutes = (c.usedMinutes ?? 0) + input.minutes
      c.shelf = details
      break
    case 'unshelve':
      c.shelf = null
      break
    case 'service':
      c.service = details
      break
    case 'test':
      c.service.test = details
      break
    case 'restore':
      c.service = null
      break
    case 'handover':
      c.shift = details
      break
    case 'accept':
      c.shift.accepted = details
      break
  }
  if (action !== 'accept' && action !== 'handover') c.shift = null
  return details
}

function validSample(c, now) {
  return (
    fresh(c.sample, now, c.policy.sampleAgeMs) &&
    c.sample.occurrence === c.pending._id &&
    typeof c.sample.active === 'boolean'
  )
}

function state(c, actor, now) {
  const {
    _id: id,
    tag,
    group1,
    position,
    revision,
    epoch,
    version,
    shelf,
    service,
    mode,
    shift,
  } = c
  return {
    id,
    tag,
    group1,
    position,
    revision,
    epoch,
    version,
    shelf,
    service,
    mode,
    shift,
    source: c.policy.mode?.source,
    modeRevision: c.policy.mode?.version,
    pending: !!c.pending,
    uncertain: !!c.pending && !validSample(c, now),
    overdue: !!service && service.until <= now,
    remaining: remaining(c),
    reviewMinutes: c.policy.reviewMinutes,
    allowed: permissions(c, actor),
  }
}

// The offline ownership review and the worker use the same clock rules.
// This evaluation never changes a binding or publishes an occurrence.
function evaluate(c, now) {
  const { _id, group1, epoch, version, point, generation, revision } = c
  if (!(
    typeof _id === 'string' &&
    /^[a-f0-9]{24}$/.test(_id) &&
    typeof group1 === 'string' &&
    group1.trim() &&
    typeof c.position === 'string' &&
    c.position.trim() &&
    positive(generation) &&
    positive(point) &&
    positive(epoch) &&
    positive(version) &&
    positive(revision) &&
    c.policy?.approved === true &&
    c.policy.revision === revision &&
    positive(c.policy.sampleAgeMs)
  ))
    return { error: 'STALE' }
  for (const item of [c.shelf, c.service]) {
    if (
      item != null &&
      (!(item.until instanceof Date) || !Number.isFinite(+item.until))
    )
      return { error: 'INVALID_DEADLINE' }
  }
  if (c.pending) {
    const row = c.pending
    const raised = row.raised
    if (!(
      raised?.rule?.id === _id &&
      raised.rule.revision === revision &&
      raised.point === point &&
      raised.generation === generation &&
      row.group1 === group1 &&
      row.epoch === epoch &&
      row.position === c.position &&
      row._id === raised.occurrence &&
      positive(raised.qualifier) &&
      row._id === [_id, generation, raised.qualifier].join('/') &&
      row.acknowledged === false
    ))
      return { error: 'STALE' }
  }
  return {
    expire: !!c.shelf && c.shelf.until <= now,
    overdue: !!c.service && !c.service.overdue && c.service.until <= now,
    mode: evaluateMode(c, now),
    valid: !!c.pending && validSample(c, now),
  }
}

function readiness(bindings, now) {
  const counts = {
    invalid: 0,
    shelved: 0,
    outOfService: 0,
    suppressed: 0,
    expired: 0,
    overdue: 0,
    modeChanges: 0,
    uncertain: 0,
    held: 0,
    pendingRelease: 0,
  }
  for (const c of bindings) {
    const due = evaluate(c, now)
    if (due.error) {
      counts.invalid++
      continue
    }
    if (c.shelf) counts.shelved++
    if (c.service) counts.outOfService++
    if (c.mode === 'suppressed') counts.suppressed++
    if (due.expire) counts.expired++
    if (c.service && c.service.until <= now) counts.overdue++
    if (due.mode !== c.mode) counts.modeChanges++
    if (due.mode === 'uncertain' || (c.pending && !due.valid))
      counts.uncertain++
    if (due.valid) {
      if (
        c.sample.active &&
        ((c.shelf && !due.expire) || c.service || due.mode === 'suppressed')
      )
        counts.held++
      else counts.pendingRelease++
    }
  }
  return counts
}

function controlBlockers(controls) {
  const blockers = []
  if (controls.invalid) blockers.push('INVALID_CONTROL')
  if (controls.expired || controls.modeChanges || controls.pendingRelease)
    blockers.push('CONTROL_RECONCILIATION_DUE')
  if (controls.overdue) blockers.push('SERVICE_OVERDUE')
  if (controls.uncertain) blockers.push('CONTROL_UNCERTAIN')
  return blockers
}

// Reconcile at the server clock before a projection or operator change.
// Deadlines survive restarts. No timer, listener or write touches live data.
async function reconcile(db, scope, opts, actor, check, input) {
  const controls = db.collection('managedAlarmControls')
  if (input)
    check(
      typeof input.id === 'string' &&
        /^[a-f0-9]{24}$/.test(input.id) &&
        positive(input.version) &&
        positive(input.epoch)
    )
  const bindings = await controls
    .find({ ...scope, ...(input ? { _id: input.id } : {}) }, opts)
    .sort({ _id: 1 })
    .limit(101)
    .toArray()
  check(bindings.length <= 100, 'CONTROL_LIMIT', 503)
  if (input) check(bindings.length === 1, 'STALE', 409)
  const now = new Date()
  const result = []
  for (const c of bindings) {
    const { _id, group1, epoch, version, point, generation, revision } = c
    const due = evaluate(c, now)
    check(!due.error, due.error, 409)
    if (input)
      check(input.version === version && input.epoch === epoch, 'STALE', 409)
    const events = []
    if (due.expire) {
      events.push({ action: 'expired', shelf: c.shelf })
      c.shelf = null
    }
    const mode = due.mode
    if (mode !== c.mode) {
      events.push({
        action: 'mode',
        from: c.mode,
        mode,
        rule: c.policy.mode,
        signal: c.signal,
      })
      c.mode = mode
    }
    if (due.overdue) {
      c.service.overdue = true
      events.push({ action: 'overdue', workRef: c.service.workRef })
    }
    if (events.length) c.shift = null
    if (input) {
      // A newly expired shelf or changed mode must be reviewed first.
      check(!events.length, 'STALE', 409)
      const details = change(c, input, actor, now, check)
      events.push({ action: input.action, details })
    }
    if (c.pending) {
      const row = c.pending
      const raised = row.raised
      const valid = due.valid
      const blocked = !!(c.shelf || c.service || c.mode === 'suppressed')
      if (!valid || (blocked && c.sample.active)) {
        const waiting = valid ? 'held' : 'uncertain'
        if (c.waiting !== waiting || c.waitingId !== row._id) {
          c.shift = null
          events.push({
            action: waiting,
            occurrence: row._id,
            raised,
            sample: c.sample,
          })
          c.waiting = waiting
          c.waitingId = row._id
        }
      } else {
        let action = 'cleared'
        if (c.sample.active) {
          // Preserve an existing demand and its acknowledgement, even after
          // replay. A conflicting identity must abort the whole transaction.
          const publication = await db
            .collection('managedAlarmOccurrences')
            .updateOne(
              {
                _id: row._id,
                group1,
                epoch,
                position: c.position,
                'raised.point': point,
                'raised.generation': generation,
                'raised.occurrence': row._id,
                'raised.rule.id': _id,
                'raised.rule.revision': revision,
              },
              { $setOnInsert: { ...row, active: true, presentedAt: now } },
              { ...opts, upsert: true }
            )
          action = publication.upsertedCount ? 'presented' : 'covered'
        }
        events.push({ action, occurrence: row._id, raised, sample: c.sample })
        c.shift = null
        c.pending = null
        c.waiting = null
        c.waitingId = null
      }
    }
    if (events.length) {
      const owner = await db
        .collection('managedAlarmOwners')
        .findOneAndUpdate(
          {
            _id: point,
            group1,
            epoch,
            generation,
            mode: 'managed',
            transfer: null,
            'drift.0': { $exists: false },
          },
          { $inc: { sequence: 1 } },
          { ...opts, returnDocument: 'after' }
        )
      check(owner, 'STALE_OWNER', 409)
      c.version++
      const changed = await controls.replaceOne(
        { _id, version, epoch },
        c,
        opts
      )
      check(changed.matchedCount === 1, 'STALE', 409)
      await db.collection('managedAlarmActions').insertOne(
        {
          _id: randomUUID(),
          action: 'control',
          group1,
          definition: _id,
          revision,
          epoch,
          version: c.version,
          sequence: owner.sequence,
          at: now,
          events,
        },
        opts
      )
    }
    result.push(actor ? state(c, actor, now) : events.length > 0)
  }
  return result
}
module.exports = { reconcile, readiness, controlBlockers }
