// The engineering register only observes realtimeData and alarmsData.
// Each accepted edit appends a complete snapshot in the head transaction.
'use strict'

const { alarmPrincipal } = require('./user-rights')
const { ObjectId } = require('mongodb')
const { createHash } = require('node:crypto')
const { check, text, period, canRead } = require('./alarm-issues')
const issues = require('./alarm-issue-repository')
const limits = [
  'lololoLimit',
  'loloLimit',
  'loLimit',
  'hiLimit',
  'hihiLimit',
  'hihihiLimit',
]
const ranges = [-3, -2, -1, 1, 2, 3]
const writes = new Set([
  'import',
  'save',
  'submit',
  'reject',
  'approve',
  'stage',
  'restore',
  'handoff',
  'policy',
])
const operations = ['policies', 'preview', 'get', 'assess', 'activationPreview', ...writes]
const hash = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

async function migrate(db) {
  for (const [name, indexes] of Object.entries(
    require('./alarm-indexes').register
  ))
    await db.collection(name).createIndexes(indexes)
}

const projection = {
  tag: 1,
  type: 1,
  unit: 1,
  priority: 1,
  pointGeneration: 1,
  alarmDisabled: 1,
  alarmState: 1,
  isEvent: 1,
  hysteresis: 1,
  ...Object.fromEntries(limits.map((key) => [key, 1])),
}
function settings(p) {
  const analog = p.type === 'analog'
  const diagnostics = []
  const conditions =
    analog ? limits.filter((k) => Number.isFinite(p[k])) : ['alarmState']
  if (!conditions.length) conditions.push('noLimit')
  if (p.alarmDisabled || (!analog && p.alarmState === -1))
    diagnostics.push('disabled')
  if (
    !p.tag ||
    !Number.isInteger(p.priority) ||
    p.priority < 0 ||
    p.priority > 9
  )
    diagnostics.push('invalid')
  if (analog) {
    if (typeof p.unit !== 'string' || !p.unit.trim()) diagnostics.push('units')
    const values = conditions.map((k) => p[k])
    if (
      conditions.includes('noLimit') ||
      limits.some((k) => p[k] != null && typeof p[k] !== 'number') ||
      values.some((v, i) => i > 0 && v < values[i - 1]) ||
      !Number.isFinite(p.hysteresis) ||
      p.hysteresis < 0
    )
      diagnostics.push('thresholds')
    if (new Set(values).size !== values.length) diagnostics.push('duplicate')
  } else if (![-1, 0, 1, 2, 3].includes(p.alarmState))
    diagnostics.push('invalid')
  return conditions.map((condition) => ({
    condition,
    diagnostics,
    source: {
      tag: p.tag ?? '',
      type: p.type,
      generation: p.pointGeneration ?? null,
      priority: p.priority ?? null,
      unit: analog ? p.unit || '' : '',
      threshold: Number.isFinite(p[condition]) ? p[condition] : null,
      hysteresis: analog ? (p.hysteresis ?? null) : null,
      disabled: !!p.alarmDisabled,
      isEvent: !!p.isEvent,
    },
  }))
}

function difference(binding, point, previous, siblings = []) {
  const current =
    point && settings(point).find((r) => r.condition === binding.condition)
  const source = current?.source ?? null
  const old = previous?.source
  const diagnostics = [...(current?.diagnostics || [])]
  if (!current) diagnostics.push('deleted')
  // A replacement may introduce different conditions. Never bind a new
  // condition to a key already associated with another generation.
  const identities = previous ? [previous] : siblings
  if (
    point &&
    identities.some(
      ({ source }) =>
        source.type !== point.type ||
        hash(source.generation) !== hash(point.pointGeneration ?? null) ||
        (source.generation == null && source.tag !== point.tag)
    )
  )
    diagnostics.push('reused')
  const changed =
    source && old ?
      Object.keys(source).filter((k) => hash(source[k]) !== hash(old[k]))
    : []
  const status =
    !current ? 'deleted'
    : !previous ? 'new'
    : changed.length || hash(diagnostics) !== hash(previous.diagnostics) ?
      'changed'
    : 'unchanged'
  const version = previous?.version || 0
  const token = hash([
    binding.group1,
    binding.pointKey,
    binding.condition,
    source,
    diagnostics,
    version,
  ])
  return {
    ...binding,
    definitionId: previous?._id,
    version,
    state: previous?.state,
    status,
    source,
    previous: old,
    diagnostics,
    changed,
    token,
    importable:
      !!source &&
      binding.condition !== 'noLimit' &&
      status !== 'unchanged' &&
      !diagnostics.includes('reused'),
  }
}

const narrative = [
  'philosophy',
  'cause',
  'consequence',
  'response',
  'rationale',
  'classification',
  'routing',
  'issueRef',
  'impact',
  'test',
  'restoration',
]
function contentOf(input) {
  const content = {}
  for (const k of [...narrative, 'exceptions'])
    content[k] =
      input[k] == null || input[k] === '' ?
        ''
      : text(input[k], k === 'issueRef' ? 80 : 2000)
  for (const k of ['seconds', 'testDays', 'priority']) {
    const n = input[k] ?? null
    check(
      n === null ||
        (Number.isSafeInteger(n) &&
          (k === 'priority' ? n >= 0 && n <= 9 : n > 0))
    )
    content[k] = n
  }
  check(input.suppression == null || typeof input.suppression === 'boolean')
  content.suppression = input.suppression ?? null
  content.expiresAt =
    input.expiresAt ? new Date(text(input.expiresAt, 40)) : null
  if (content.expiresAt)
    check(
      Number.isFinite(+content.expiresAt) &&
        /(Z|[+-]\d\d:\d\d)$/.test(input.expiresAt)
    )
  return content
}
function incomplete(head) {
  const missing = [...head.diagnostics]
  for (const field of [
    ...narrative,
    'seconds',
    'testDays',
    'priority',
    'suppression',
  ])
    if (head.content[field] == null || head.content[field] === '')
      missing.push(field)
  if (head.content.exceptions) missing.push('exceptions')
  if (head.content.expiresAt && head.content.expiresAt <= new Date())
    missing.push('expiresAt')
  return missing
}
function allowed(head, actor) {
  const result = []
  const { id, rights: r } = actor
  const independent = !head.authors.includes(id)
  if (r.editAlarmRegister) {
    result.push('save', 'restore')
    if (head.state === 'draft' && !incomplete(head).length)
      result.push('submit')
  }
  if (head.state === 'draft' && independent && r.approveAlarmRegister)
    result.push('reject')
  if (head.state === 'review' && independent && r.approveAlarmRegister)
    result.push('approve', 'reject')
  if (
    head.state === 'approved' &&
    independent &&
    head.reviewer !== id &&
    r.stageAlarmRegister
  )
    result.push('stage')
  return result
}

async function assess(db, opts, head, input) {
  const window = period(input)
  check(window.end <= new Date())
  const { group1, pointKey, condition, source } = head
  const filter = {
    group1,
    pointKey,
    tag: source.tag,
    type: source.type,
    pointGeneration: source.generation,
    timeTag: { $gte: window.begin, $lt: window.end },
  }
  if (source.type === 'analog')
    filter.alarmRange = ranges[limits.indexOf(condition)]
  // A demand already standing at the start must not increase the start
  // count or recurrence rate. Match it only if it persisted to the end.
  const carry = await db.collection('alarmsData').countDocuments(
    {
      ...filter,
      timeTag: { $lt: window.begin },
      $or: [
        { timeTagNormal: { $gte: window.end } },
        { active: true, timeTagNormal: null },
      ],
    },
    opts
  )
  const rows = await db
    .collection('alarmsData')
    .find(filter, {
      ...opts,
      projection: { timeTag: 1, timeTagNormal: 1, active: 1 },
    })
    .sort({ timeTag: 1, _id: 1 })
    .limit(5001)
    .toArray()
  check(rows.length <= 5000, 'NARROW_WINDOW')
  const { briefSeconds, repeatSeconds } = input
  for (const seconds of [briefSeconds, repeatSeconds])
    check(Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400)
  let fleeting = 0,
    recurring = 0,
    standing = carry,
    unknown = 0
  rows.forEach((row, i) => {
    const returned = row.timeTagNormal
    if (returned instanceof Date && returned >= row.timeTag) {
      if (returned >= window.end) standing++
      else if (returned - row.timeTag <= briefSeconds * 1000) fleeting++
    } else if (row.active === true) standing++
    else unknown++
    if (i && row.timeTag - rows[i - 1].timeTag <= repeatSeconds * 1000)
      recurring++
  })
  return {
    definitionId: head._id,
    version: head.version,
    group1,
    ...window,
    source: 'alarmsData',
    coverage: 'retainedOnly',
    perHour: Number(
      ((rows.length * 3600000) / (window.end - window.begin)).toFixed(4)
    ),
    briefSeconds,
    repeatSeconds,
    count: rows.length,
    carry,
    standing,
    fleeting,
    recurring,
    unknown,
    occurrenceId: rows.at(-1)?._id ?? null,
  }
}

async function execute(db, token, op, input, session) {
  const opts = { session, readPreference: 'primary', maxTimeMS: 2000 }
  const actor = await alarmPrincipal(db, token, session)
  check(actor, 'FORBIDDEN')
  const { id, rights: r } = actor
  check(
    r.editAlarmRegister ||
      r.approveAlarmRegister ||
      r.stageAlarmRegister ||
      r.auditAlarmIssues,
    'FORBIDDEN'
  )
  const group1 = text(input.group1, 256)
  check(!r.group1List.length || r.group1List.includes(group1), 'FORBIDDEN')
  const policies = db.collection('alarmPhilosophies')
  const approvedPolicy = () =>
    policies.findOne(
      { group1, state: 'approved' },
      { ...opts, sort: { version: -1 } }
    )
  // Each decision appends to the station stream. Concurrent proposals and
  // decisions contend on the same unique station/version index.
  if (op === 'policies' || op === 'policy') {
    const latest = await policies.findOne(
      { group1 },
      { ...opts, sort: { version: -1 } }
    )
    const version = latest?.version ?? 0
    const actions = []
    if (r.editAlarmRegister) actions.push('submit')
    if (
      latest?.state === 'review' &&
      latest.author !== id &&
      r.approveAlarmRegister
    )
      actions.push('approve', 'reject')
    if (op === 'policies') {
      const before = input.before ?? version + 1
      check(Number.isSafeInteger(before) && before > 0)
      const history = await policies
        .find({ group1, version: { $lt: before } }, opts)
        .sort({ version: -1 })
        .limit(10)
        .toArray()
      return {
        version,
        history,
        allowed: actions,
        approved: await approvedPolicy(),
      }
    }
    check(input.version === version, 'CONFLICT')
    check(actions.includes(input.action), 'ACTION_NOT_ALLOWED')
    const proposing = input.action === 'submit'
    const entry = {
      group1,
      version: version + 1,
      at: new Date(),
      reason: text(input.reason),
      actor: id,
      actorName: actor.name,
      author: proposing ? id : latest.author,
      proposal: proposing ? version + 1 : latest.version,
      policy: proposing ? text(input.policy) : latest.policy,
      state:
        proposing ? 'review'
        : input.action === 'approve' ? 'approved'
        : 'rejected',
    }
    await policies.insertOne(entry, opts)
    return entry
  }
  const definitions = db.collection('alarmDefinitions')
  const revisions = db.collection('alarmDefinitionRevisions')
  const points = db.collection('realtimeData')
  const scope = {
    group1,
    type: { $in: ['analog', 'digital'] },
    origin: { $ne: 'command' },
  }
  if (op === 'preview') {
    const after = input.after ?? 0
    check(Number.isSafeInteger(after) && after >= 0)
    const live = await points
      .find({ ...scope, _id: { $gt: after } }, { ...opts, projection })
      .sort({ _id: 1 })
      .limit(21)
      .toArray()
    const saved = await definitions
      .find(
        { group1, pointKey: { $gt: after } },
        {
          ...opts,
          projection: {
            pointKey: 1,
            condition: 1,
            version: 1,
            state: 1,
            source: 1,
            diagnostics: 1,
          },
        }
      )
      .sort({ pointKey: 1, condition: 1 })
      .limit(141)
      .toArray()
    // At most six analog conditions and one digital condition per key.
    const keys = [
      ...new Set([...live.map((p) => p._id), ...saved.map((d) => d.pointKey)]),
    ].sort((a, b) => a - b)
    const items = []
    for (const pointKey of keys.slice(0, 20)) {
      const point = live.find((p) => p._id === pointKey)
      const old = saved.filter((d) => d.pointKey === pointKey)
      const conditions = new Set(
        [...(point ? settings(point) : []), ...old].map((row) => row.condition)
      )
      for (const condition of conditions)
        items.push(
          difference(
            { group1, pointKey, condition },
            point,
            old.find((d) => d.condition === condition),
            old
          )
        )
    }
    return { items, next: keys.length > 20 ? keys[19] : null }
  }
  const importing = op === 'import'
  if (importing) check(r.editAlarmRegister, 'FORBIDDEN')
  const binding =
    importing ?
      { group1, pointKey: input.pointKey, condition: text(input.condition, 32) }
    : null
  if (importing)
    check(Number.isSafeInteger(binding.pointKey) && binding.pointKey > 0)
  const previous = await definitions.findOne(
    binding || { group1, _id: issues.oid(input.definitionId) },
    opts
  )
  check(previous || importing, 'NOT_FOUND')
  const head = previous || {
    ...binding,
    _id: new ObjectId(),
    version: 0,
    approvedVersion: null,
    stagedVersion: null,
    effectiveVersion: null,
    authors: [],
  }
  const definitionId = head._id
  const findRevision = (version) =>
    revisions.findOne({ definitionId, group1, version }, opts)
  if (op === 'get') {
    if (input.compare != null)
      check(
        Number.isSafeInteger(input.compare) &&
          input.compare > 0 &&
          input.compare <= head.version
      )
    const before = input.before ?? head.version + 1
    check(Number.isSafeInteger(before) && before > 0)
    const history = await revisions
      .find({ definitionId, group1, version: { $lt: before } }, opts)
      .sort({ version: -1 })
      .limit(10)
      .toArray()
    return {
      head,
      history,
      policy: await approvedPolicy(),
      compared: input.compare ? await findRevision(input.compare) : null,
      allowed: allowed(head, actor),
      missing: incomplete(head),
      staged:
        head.stagedVersion ? await findRevision(head.stagedVersion) : null,
      approved:
        head.approvedVersion ? await findRevision(head.approvedVersion) : null,
      effective:
        head.effectiveVersion ?
          await findRevision(head.effectiveVersion)
        : null,
    }
  }
  if (op === 'activationPreview') {
    // Informational only. A preview is never authority to write a live point.
    const point = await db.collection('realtimeData').findOne(
      { _id: head.pointKey, group1 },
      { ...opts, projection }
    )
    const diff = difference({ group1, pointKey: head.pointKey, condition: head.condition }, point, head)
    const approved = head.approvedVersion ? await findRevision(head.approvedVersion) : null
    const staged = head.stagedVersion ? await findRevision(head.version) : null
    const policy = await approvedPolicy()
    const inventory = await require('./alarm-writers').readInventory(db, opts)
    const blockers = ['PRODUCTION_ACTIVATION_UNAVAILABLE']
    if (!inventory.compatible) blockers.push('INCOMPATIBLE_WRITERS')
    if (head.state !== 'staged' || !approved || !staged ||
        head.stagedVersion !== head.approvedVersion ||
        approved.state !== 'approved' || staged.state !== 'staged')
      blockers.push('NOT_STAGED')
    if (diff.status !== 'unchanged') blockers.push('SOURCE_DRIFT')
    if (incomplete(head).length) blockers.push('INCOMPLETE_DEFINITION')
    if (!policy || policy.version !== head.philosophyVersion ||
        policy.policy !== head.content.philosophy)
      blockers.push('POLICY_CHANGED')
    if (!r.stageAlarmRegister || head.authors.includes(id) || head.reviewer === id)
      blockers.push('INDEPENDENT_STAGER_REQUIRED')
    return {
      definitionId: String(definitionId),
      version: head.version,
      stagedVersion: head.stagedVersion,
      sourceStatus: diff.status,
      writerCompatibility: { compatible: inventory.compatible, blockers: inventory.blockers },
      missing: incomplete(head),
      blockers,
      canActivate: false,
    }
  }
  if (op === 'assess') {
    const finding = await assess(db, opts, head, input)
    return { ...finding, digest: hash(finding) }
  }
  check(input.version === head.version, 'CONFLICT')
  if (op === 'handoff') {
    check(r.reportAlarmIssues && canRead(r), 'FORBIDDEN')
    const window = period(input)
    const key = hash([
      definitionId,
      head.version,
      window,
      input.briefSeconds,
      input.repeatSeconds,
    ])
    const findings = db.collection('alarmAssessments')
    const existing = await findings.findOne({ _id: key, group1 }, opts)
    if (existing) {
      check(existing.digest === input.digest, 'CONFLICT')
      return existing.receipt
    }
    const finding = await assess(db, opts, head, input)
    check(finding.occurrenceId, 'INCOMPLETE_EVIDENCE')
    check(hash(finding) === input.digest, 'CONFLICT')
    const receipt = await issues.execute(
      db,
      token,
      'report',
      {
        submissionKey: 'assessment-' + key,
        category: 'repeat',
        note: head.source.tag + ' · ' + head.condition + ' · v' + head.version,
        occurrenceId: String(finding.occurrenceId),
        begin: input.begin,
        end: input.end,
      },
      session,
      finding
    )
    await findings.insertOne(
      {
        _id: key,
        ...finding,
        digest: input.digest,
        at: new Date(),
        actor: id,
        receipt,
      },
      opts
    )
    return receipt
  }
  const reason = text(input.reason)
  const point = await points.findOne(
    { ...scope, _id: head.pointKey },
    { ...opts, projection }
  )
  const diff = difference(
    { group1, pointKey: head.pointKey, condition: head.condition },
    point,
    previous,
    importing && !previous ?
      await definitions
        .find(
          { group1, pointKey: head.pointKey },
          { ...opts, projection: { source: 1 } }
        )
        .limit(7)
        .toArray()
    : []
  )
  const next = { ...head, version: head.version + 1, updatedAt: new Date() }
  if (importing) {
    check(diff.token === input.token && diff.importable, 'CONFLICT')
    next.source = diff.source
    next.diagnostics = diff.diagnostics
    next.content =
      head.content ||
      contentOf({
        priority:
          (
            Number.isInteger(point.priority) &&
            point.priority >= 0 &&
            point.priority <= 9
          ) ?
            point.priority
          : null,
      })
  } else {
    check(allowed(head, actor).includes(op), 'ACTION_NOT_ALLOWED')
    if (op === 'save') {
      check(
        input.content &&
          typeof input.content === 'object' &&
          !Array.isArray(input.content)
      )
      const version = input.content.philosophyVersion ?? null
      check(version === null || Number.isSafeInteger(version))
      const policy =
        version === null ? null : (
          await policies.findOne({ group1, version, state: 'approved' }, opts)
        )
      check(version === null || policy, 'INVALID_INPUT')
      next.philosophyVersion = version
      next.content = contentOf({ ...input.content, philosophy: policy?.policy })
    }
    if (op === 'restore') {
      check(
        Number.isSafeInteger(input.restoreVersion) &&
          input.restoreVersion < head.version
      )
      const revision = await findRevision(input.restoreVersion)
      check(revision, 'NOT_FOUND')
      next.philosophyVersion = revision.philosophyVersion ?? null
      next.source = revision.source
      next.content = revision.content
      next.diagnostics = revision.diagnostics
    }
  }
  if (['save', 'import', 'restore'].includes(op)) {
    next.state = 'draft'
    next.changeVersion = null
    next.responseVersion =
      next.content.response === head.content?.response ?
        head.responseVersion
      : next.version
    next.approvedVersion = null
    next.reviewer = null
    next.authors = [
      ...new Set([
        ...(['staged', 'rejected'].includes(head.state) ? [] : head.authors),
        id,
      ]),
    ]
  } else if (op === 'reject') {
    next.state = 'rejected'
    next.reviewer = id
  } else {
    check(
      diff.status === 'unchanged' && !incomplete(next).length,
      'INCOMPLETE_EVIDENCE'
    )
    const currentPolicy = await approvedPolicy()
    check(
      currentPolicy &&
        currentPolicy.version === head.philosophyVersion &&
        currentPolicy.policy === head.content.philosophy,
      'CONFLICT'
    )
    const origin = await db
      .collection('alarmIssues')
      .findOne(
        { group1, ref: next.content.issueRef },
        { ...opts, projection: { _id: 1 } }
      )
    check(origin, 'NOT_FOUND')
    if (op === 'submit') {
      next.authors = [...new Set([...head.authors, id])]
      next.state = 'review'
      next.issueId = origin._id
      // Immutable change proposal identity. Decisions refer to this version.
      next.changeVersion = next.version
    }
    if (op !== 'submit') check(head.issueId?.equals(origin._id), 'CONFLICT')
    if (op === 'approve') {
      next.state = 'approved'
      next.approvedVersion = next.version
      next.reviewer = id
    }
    if (op === 'stage') {
      next.state = 'staged'
      next.stagedVersion = next.approvedVersion
    }
  }
  if (['import', 'save', 'restore'].includes(op)) next.issueId = null
  const snapshot = {
    ...next,
    definitionId,
    actor: id,
    actorName: actor.name,
    action: op,
    reason,
  }
  delete snapshot._id
  if (op === 'restore') snapshot.restoredFrom = input.restoreVersion
  await revisions.insertOne(snapshot, opts)
  if (previous) {
    const result = await definitions.replaceOne(
      { _id: definitionId, group1, version: head.version },
      next,
      opts
    )
    check(result.matchedCount === 1, 'CONFLICT')
  } else await definitions.insertOne(next, opts)
  return { definitionId, version: next.version, state: next.state }
}

module.exports = { execute, migrate, operations, writes, settings, incomplete }
