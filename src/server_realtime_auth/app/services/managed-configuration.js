'use strict'

// Only the isolated lab provisions owners. No validator, trigger or extra
// lookup runs on the telemetry path. Writers never supply a release document.
const { BSON, ObjectId } = require('mongodb')
const { isDeepStrictEqual: same } = require('node:util')
const { createHash, randomUUID } = require('node:crypto')
const enabled =
  process.env.NODE_ENV === 'test' &&
  process.env.JS_ALARM_MANAGED_TEST === 'true' &&
  process.env.JS_IP_BIND === '127.0.0.1'
const positive = (n) => Number.isSafeInteger(n) && n > 0
const properties = [
  'alarmDisabled',
  'hysteresis',
  'loLimit',
  'loloLimit',
  'lololoLimit',
  'hiLimit',
  'hihiLimit',
  'hihihiLimit',
]
const protectedFields = [
  ...properties,
  'tag',
  'group1',
  'pointGeneration',
  'origin',
  'type',
  'unit',
  'alarmState',
  'priority',
  'isEvent',
  'kconv1',
  'kconv2',
  'formula',
  'frozenDetectTimeout',
  'invalidDetectTimeout',
  'protocolSourcePublishingInterval',
  'protocolSourceSamplingInterval',
  'protocolSourceQueueSize',
  'protocolSourceDiscardOldest',
  'protocolSourceConnectionNumber',
  'protocolSourceCommonAddress',
  'protocolSourceObjectAddress',
  'protocolSourceASDU',
]
const baseline = (point) =>
  Object.fromEntries(
    protectedFields
      .filter((k) => Object.hasOwn(point, k))
      .map((k) => [k, point[k]])
  )

// Pin the exact stored approval and enrolled point at readiness. A later
// modification, even under the same version number, needs a new review.
function readiness(owner, approved) {
  const { _id, group1, generation, epoch, baseline } = owner
  return createHash('sha256')
    .update(
      BSON.serialize({ _id, group1, generation, epoch, baseline, approved })
    )
    .digest('hex')
}

async function locked(db, id, changes) {
  if (!enabled || db.databaseName !== 'alarm_test') return false
  if (changes && !properties.some((k) => Object.hasOwn(changes, k)))
    return false
  const query = id === undefined ? {} : { _id: Number(id) }
  return !!(await db.collection('managedAlarmOwners').findOne(query, {
    readPreference: 'primary',
    projection: { _id: 1 },
    maxTimeMS: 2000,
  }))
}

async function configuration(db, scope, opts, actor, check, op, input) {
  const activate = op === 'activate'
  const keys =
    activate ?
      ['point', 'epoch', 'definitionId', 'version', 'previous', 'reason']
    : ['point']
  check(
    positive(input.point) && Object.keys(input).every((k) => keys.includes(k))
  )
  const r = actor.rights
  check(
    r.stageAlarmRegister ||
      (!activate && (r.editAlarmRegister || r.approveAlarmRegister)),
    'FORBIDDEN',
    403
  )
  const owners = db.collection('managedAlarmOwners')
  const owner = await owners.findOne(
    { ...scope, _id: input.point, mode: 'managed' },
    opts
  )
  check(
    owner &&
      positive(owner.epoch) &&
      positive(owner.generation) &&
      owner.baseline?.pointGeneration === owner.generation &&
      owner.baseline.group1 === owner.group1,
    'STALE_OWNER',
    409
  )
  const { _id: point, group1, generation, epoch } = owner
  const fence = { _id: point, group1, generation, epoch, mode: 'managed' }
  const live = await db.collection('realtimeData').findOne(
    { _id: point, group1 },
    {
      ...opts,
      projection: Object.fromEntries(protectedFields.map((k) => [k, 1])),
    }
  )
  const drift =
    live ?
      protectedFields.filter((k) => !same(live[k], owner.baseline[k]))
    : ['missing']
  // A newer draft is legitimate. Only a change to the pinned approved
  // snapshot itself is drift. One bounded query covers all conditions.
  const releases = Object.values(owner.releases || {})
  const revisions = db.collection('alarmDefinitionRevisions')
  if (releases.length) {
    check(releases.length <= 7, 'STALE_OWNER', 409)
    const saved = await revisions
      .find(
        {
          group1,
          pointKey: point,
          $or: releases.map(({ definitionId, version }) => ({
            definitionId: new ObjectId(definitionId),
            version,
          })),
        },
        opts
      )
      .limit(8)
      .toArray()
    if (
      saved.length !== releases.length ||
      releases.some((release) => {
        const row = saved.find(
          (r) =>
            String(r.definitionId) === release.definitionId &&
            r.version === release.version
        )
        return (
          !row ||
          readiness({ ...owner, epoch: release.epoch ?? owner.epoch }, row) !==
            release.digest
        )
      })
    )
      drift.push('revision')
  }
  async function commit(action, changes, details) {
    const saved = await owners.findOneAndUpdate(
      fence,
      { $set: changes, $inc: { sequence: 1 } },
      { ...opts, returnDocument: 'after' }
    )
    check(saved, 'STALE_OWNER', 409)
    await db.collection('managedAlarmActions').insertOne(
      {
        _id: randomUUID(),
        action,
        point,
        group1,
        generation,
        epoch,
        sequence: saved.sequence,
        at: new Date(),
        actor: actor.id,
        ...details,
      },
      opts
    )
    return saved.sequence
  }
  if (!activate) {
    if (!same(drift, owner.drift ?? []))
      await commit('drift', { drift }, { drift, previous: owner.drift ?? [] })
    return {
      point,
      epoch,
      drift,
      quarantined: drift.length > 0,
      effective: releases.map(({ definitionId, version, sequence }) => ({
        definitionId,
        version,
        sequence,
      })),
    }
  }
  check(
    process.env.JS_ALARM_REGISTER === 'true' &&
      process.env.JS_ALARM_ISSUE_READ_ONLY !== 'true' &&
      Array.isArray(owner.deployers) &&
      owner.deployers.includes(actor.id),
    'FORBIDDEN',
    403
  )
  const { definitionId, version, previous, reason } = input
  check(
    typeof definitionId === 'string' &&
      /^[a-f0-9]{24}$/.test(definitionId) &&
      positive(version) &&
      (previous === null || positive(previous)) &&
      typeof reason === 'string' &&
      reason.trim() &&
      reason.length <= 512
  )
  check(input.epoch === epoch && !owner.transfer, 'STALE_OWNER', 409)
  check(!drift.length && !owner.drift?.length, 'CONFIG_DRIFT', 409)
  const current = owner.releases?.[definitionId]
  if (
    current?.version === version &&
    current.actor === actor.id &&
    current.previous === previous &&
    current.reason === reason.trim()
  )
    return current
  check(
    (current?.version ?? null) === previous && version > (previous ?? 0),
    'STALE',
    409
  )
  check(current || releases.length < 7, 'STALE_OWNER', 409)
  const id = new ObjectId(definitionId)
  const head = await db.collection('alarmDefinitions').findOne(
    {
      _id: id,
      pointKey: point,
      group1,
      state: 'staged',
      approvedVersion: version,
      stagedVersion: version,
    },
    opts
  )
  check(
    head &&
      head.version === version + 1 &&
      head.source.generation === generation,
    'NOT_STAGED',
    409
  )
  const match = {
    definitionId: id,
    group1,
    pointKey: point,
    condition: head.condition,
  }
  const approved = await revisions.findOne(
    { ...match, version, action: 'approve', state: 'approved' },
    opts
  )
  const stage = await revisions.findOne(
    { ...match, version: head.version, action: 'stage', state: 'staged' },
    opts
  )
  const policy = await db
    .collection('alarmPhilosophies')
    .findOne({ group1, state: 'approved' }, { ...opts, sort: { version: -1 } })
  const { settings, incomplete } = require('./alarm-register')
  const source = settings(live).find((s) => s.condition === head.condition)
  check(
    approved &&
      stage &&
      approved.actor === approved.reviewer &&
      !approved.authors.includes(approved.actor) &&
      !approved.authors.includes(stage.actor) &&
      stage.actor !== approved.actor &&
      !approved.authors.includes(actor.id) &&
      approved.actor !== actor.id,
    'NOT_APPROVED',
    409
  )
  check(
    source &&
      !source.diagnostics.length &&
      same(source.source, approved.source) &&
      !incomplete(approved).length &&
      policy &&
      policy.version === approved.philosophyVersion &&
      policy.policy === approved.content.philosophy &&
      [stage, head].every(
        (row) =>
          row.stagedVersion === version &&
          row.approvedVersion === version &&
          same(row.content, approved.content) &&
          same(row.source, approved.source) &&
          row.issueId.equals(approved.issueId) &&
          row.changeVersion === approved.changeVersion
      ),
    'STALE',
    409
  )
  // The fixture pins readiness to one approved version and the reviewed
  // baseline. Taking the sequence also serializes competing releases.
  const digest = readiness(owner, approved)
  check(owner.ready?.[definitionId] === digest, 'NOT_READY', 409)
  const release = {
    epoch,
    definitionId,
    version,
    previous,
    actor: actor.id,
    digest,
    reason: reason.trim(),
    sequence: owner.sequence + 1,
  }
  check(positive(release.sequence), 'STALE_OWNER', 409)
  await commit(
    'activate',
    { ['releases.' + definitionId]: release },
    {
      release,
      source: approved.source,
      content: approved.content,
      policyVersion: policy.version,
      reviewer: approved.actor,
      stagedBy: stage.actor,
    }
  )
  return release
}
module.exports = { enabled, locked, configuration, baseline, readiness }
