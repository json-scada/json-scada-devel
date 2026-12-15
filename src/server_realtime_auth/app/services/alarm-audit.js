'use strict'

const { createHash } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { ObjectId } = require('mongodb')
const { check } = require('./alarm-issues')

// A single, verifiable download. Fail the whole request before returning a
// partial record set. Bound cursor batches as well as the serialized result.
const maxBytes = 2 * 1024 * 1024
const maxRecords = 5000
function differences(before, after) {
  const changes = []
  for (const section of ['source', 'content']) {
    const a = before?.[section] || {},
      b = after[section] || {}
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!isDeepStrictEqual(a[key], b[key]))
        changes.push({
          field: section + '.' + key,
          before: a[key] ?? null,
          after: b[key] ?? null,
        })
    }
  }
  return changes
}

async function bundle(db, store, calculation, session, read) {
  const { group1, position, begin, end, watermark } = calculation
  const deadline = Date.now() + 8000
  let bytes = 0,
    count = 0
  const payload = {
    format: 'alarm-audit-v1',
    exportedAt: new Date(),
    calculation,
    registerSnapshot: session.snapshotTime?.toString(),
    timeline: [],
    policies: [],
    configurations: [],
    decisions: [],
    issues: [],
    history: [],
    gaps: [],
  }
  function charge(row) {
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1
    check(++count <= maxRecords && bytes <= maxBytes, 'AUDIT_LIMIT')
  }
  charge(payload)
  function add(section, row) {
    charge(row)
    payload[section].push(row)
  }
  function scan(collection, filter, sort, projection, report = false) {
    check(Date.now() < deadline, 'UNAVAILABLE')
    const opts = report ? read : { session, readPreference: 'primary' }
    return (report ? store : db)
      .collection(collection)
      .find(filter, {
        ...opts,
        projection,
        sort,
        batchSize: 16,
        maxTimeMS: Math.min(2000, Math.max(1, deadline - Date.now())),
      })
      .limit(maxRecords + 1)
  }
  const prefix = {
    version: watermark.projection,
    offset: { $lte: watermark.offset },
    'fact.group1': group1,
  }
  // Never return journal keys, browser sessions or attempt identifiers.
  const projection = {
    _id: 0,
    offset: 1,
    ...Object.fromEntries(
      [
        'kind',
        'at',
        'end',
        'occurrence',
        'generation',
        'success',
        'definition',
        'reason',
        'staffed',
        'momentary',
      ].map((k) => ['fact.' + k, 1])
    ),
  }
  const occurrences = new Set(),
    definitions = new Set(),
    delivery = new Map()
  const key = (f) => JSON.stringify([f.occurrence, f.generation])
  const filter = {
    ...prefix,
    'fact.position': position,
    'fact.at': { $lt: end },
    $or: [{ 'fact.at': { $gte: begin } }, { 'fact.end': { $gt: begin } }],
  }
  for await (const row of scan(
    'reportFacts',
    filter,
    undefined,
    projection,
    true
  )) {
    const f = row.fact
    if (f.occurrence) occurrences.add(f.occurrence)
    if (f.definition) definitions.add(f.definition)
    if (f.kind === 'delivery') {
      const status = delivery.get(key(f)) || { successes: 0, failures: 0 }
      status[f.success ? 'successes' : 'failures']++
      delivery.set(key(f), status)
    }
    add('timeline', row)
  }
  // Qualification and return have no position. Join only identities observed
  // at this position, including an onset before the selected window.
  if (occurrences.size) {
    const ids = [...occurrences].flatMap((id) =>
      ['occurrence', 'return'].map((kind) =>
        JSON.stringify([watermark.projection, kind, id])
      )
    )
    for await (const row of scan(
      'reportFacts',
      { ...prefix, _id: { $in: ids }, 'fact.at': { $lt: end } },
      undefined,
      projection,
      true
    )) {
      if (row.fact.kind === 'occurrence') {
        occurrences.delete(row.fact.occurrence)
        if (!row.fact.definition)
          add('gaps', {
            section: 'definition',
            occurrence: row.fact.occurrence,
          })
      }
      if (row.fact.definition) definitions.add(row.fact.definition)
      add('timeline', row)
    }
  }
  for (const occurrence of occurrences)
    add('gaps', { section: 'qualification', occurrence })
  payload.timeline.sort((a, b) => a.fact.at - b.fact.at || a.offset - b.offset)
  for (const row of payload.timeline) {
    if (row.fact.kind !== 'presentation') continue
    const counts = delivery.get(key(row.fact))
    row.delivery =
      counts ?
        { ...counts, status: counts.successes ? 'delivered' : 'failedAttempts' }
      : { status: 'unknown' }
  }

  const issueIds = new Set()
  for await (const link of scan(
    'alarmIssueEvidence',
    { group1, source: 'reportFacts', 'performance._id': calculation._id },
    undefined,
    { issueId: 1 }
  )) {
    charge(link)
    issueIds.add(String(link.issueId))
  }
  const ids = (set) => [...set].map((id) => new ObjectId(id))
  if (issueIds.size) {
    for await (const link of scan(
      'alarmDefinitionRevisions',
      { group1, issueId: { $in: ids(issueIds) } },
      undefined,
      { definitionId: 1 }
    )) {
      charge(link)
      definitions.add(String(link.definitionId))
    }
  }
  const wanted = new Set(
    [...definitions].filter((id) => /^[a-f0-9]{24}$/.test(id))
  )
  const policyVersions = new Set()
  const previous = new Map()
  const revisions = new Map()
  if (wanted.size) {
    for await (const revision of scan(
      'alarmDefinitionRevisions',
      { group1, definitionId: { $in: ids(wanted) } },
      { definitionId: 1, version: 1 }
    )) {
      const id = String(revision.definitionId),
        prior = previous.get(id)
      if (revision.version !== (prior?.version || 0) + 1)
        add('gaps', {
          section: 'decisions',
          definition: id,
          beforeVersion: revision.version,
        })
      if (revision.philosophyVersion)
        policyVersions.add(revision.philosophyVersion)
      if (revision.issueId) issueIds.add(String(revision.issueId))
      add('decisions', { ...revision, changes: differences(prior, revision) })
      previous.set(id, revision)
      revisions.set(id + '/' + revision.version, revision)
    }
    for await (const head of scan(
      'alarmDefinitions',
      { group1, _id: { $in: ids(wanted) } },
      { _id: 1 }
    )) {
      const id = String(head._id)
      definitions.delete(id)
      const revision = (version) => revisions.get(id + '/' + version)
      const approved = revision(head.approvedVersion),
        effective = revision(head.effectiveVersion)
      if (
        previous.get(id)?.version !== head.version ||
        (head.approvedVersion && !approved) ||
        (head.effectiveVersion && !effective)
      )
        add('gaps', { section: 'revisions', definition: id })
      if (!effective)
        add('gaps', { section: 'effectiveVersion', definition: id })
      add('configurations', {
        definition: id,
        pointKey: head.pointKey,
        condition: head.condition,
        version: head.version,
        approvedVersion: head.approvedVersion,
        stagedVersion: head.stagedVersion,
        effectiveVersion: head.effectiveVersion,
        effectiveToApproved:
          approved && effective ? differences(effective, approved) : null,
      })
    }
  }
  for (const definition of definitions)
    add('gaps', { section: 'register', definition })
  // Station philosophy is a review-time reference, never inferred to have
  // governed a past occurrence merely because it is currently approved.
  const current = await db.collection('alarmPhilosophies').findOne(
    { group1, state: 'approved' },
    {
      session,
      readPreference: 'primary',
      sort: { version: -1 },
      maxTimeMS: 2000,
    }
  )
  payload.currentApprovedPolicy = current?.version ?? null
  if (current) policyVersions.add(current.version)
  else add('gaps', { section: 'currentApprovedPolicy' })
  for await (const policy of scan(
    'alarmPhilosophies',
    { group1, version: { $in: [...policyVersions] } },
    { version: 1 }
  )) {
    policyVersions.delete(policy.version)
    add('policies', policy)
  }
  for (const version of policyVersions)
    add('gaps', { section: 'policies', version })
  if (issueIds.size) {
    const versions = new Map()
    for await (const issue of scan(
      'alarmIssues',
      { group1, _id: { $in: ids(issueIds) } },
      { _id: 1 }
    )) {
      const id = String(issue._id)
      issueIds.delete(id)
      versions.set(id, 0)
      add('issues', issue)
    }
    for (const id of issueIds) add('gaps', { section: 'issues', id })
    for await (const event of scan(
      'alarmIssueHistory',
      { group1, issueId: { $in: ids(versions.keys()) } },
      { issueId: 1, version: 1 }
    )) {
      const id = String(event.issueId)
      if (event.version !== versions.get(id) + 1)
        add('gaps', { section: 'history', id, beforeVersion: event.version })
      versions.set(id, event.version)
      add('history', event)
    }
    for (const issue of payload.issues)
      if (versions.get(String(issue._id)) !== issue.version)
        add('gaps', { section: 'history', id: String(issue._id) })
  }
  const json = JSON.stringify(payload)
  check(Buffer.byteLength(json) <= maxBytes, 'AUDIT_LIMIT')
  const counts = Object.fromEntries(
    Object.entries(payload)
      .filter(([, v]) => Array.isArray(v))
      .map(([k, v]) => [k, v.length])
  )
  return {
    manifest: {
      counts,
      sha256: createHash('sha256').update(json).digest('hex'),
    },
    payload,
  }
}
module.exports = { bundle }
