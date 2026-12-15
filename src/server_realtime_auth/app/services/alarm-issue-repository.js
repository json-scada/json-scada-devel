'use strict'

const { ObjectId } = require('mongodb')
const { createHash } = require('node:crypto')
const {
  check,
  text,
  change,
  allowed,
  canRead,
  period,
} = require('./alarm-issues')
const { combineRights } = require('./user-rights')

function oid(value) {
  check(typeof value === 'string' && /^[a-f0-9]{24}$/.test(value))
  return new ObjectId(value)
}
function page(input) {
  const { limit = 30, skip = 0 } = input
  check(Number.isInteger(limit) && limit > 0 && limit <= 100)
  check(Number.isInteger(skip) && skip >= 0 && skip <= 10000)
  return { limit, skip }
}
function version(input) {
  check(Number.isSafeInteger(input.version) && input.version >= 1)
  return input.version
}
function scope(rights) {
  return rights.group1List.length ? { group1: { $in: rights.group1List } } : {}
}

const writes = new Set([
  'report',
  'assign',
  'link',
  'comment',
  'transition',
  'readNotification',
])
const operations = [
  ...writes,
  'get',
  'list',
  'candidates',
  'receipt',
  'evidence',
  'history',
  'notifications',
  'health',
]

async function loadPrincipal(db, opts, id) {
  const user = await db.collection('users').findOne(
    { _id: oid(id) },
    {
      ...opts,
      projection: { username: 1, roles: 1, tokenVersion: 1 },
    }
  )
  check(user && Array.isArray(user.roles), 'INVALID_PRINCIPAL')
  const roles = await db
    .collection('roles')
    .find({ _id: { $in: user.roles } }, opts)
    .toArray()
  return {
    id,
    name: user.username,
    rights: combineRights(roles).rights,
    tv: Number(user.tokenVersion) || 0,
  }
}

// All database writes below target only the alarm issue collections.
// Only the register service supplies a server-computed finding. Request
// bodies cannot assert assessment provenance.
async function execute(db, token, op, input, session, finding) {
  const opts = { session, maxTimeMS: 2000, readPreference: 'primary' }
  const issues = db.collection('alarmIssues')
  const reports = db.collection('alarmIssueReports')
  const evidence = db.collection('alarmIssueEvidence')
  const notifications = db.collection('alarmIssueNotifications')
  const history = db.collection('alarmIssueHistory')
  const principal = (id) => loadPrincipal(db, opts, id)
  const actor = await principal(token.id)
  check(actor.tv === (Number(token.tv) || 0), 'FORBIDDEN')
  const { rights, id } = actor
  const stations = scope(rights)
  const view = (issue) => ({ ...issue, allowed: allowed(issue, actor) })
  const now = new Date()

  // Equal-width bins describe retained occurrences only. No rows cannot
  // establish coverage, especially after routine alarm retention.
  async function observe(group1, source, window) {
    if (!window || !source?.tag || source.pointKey == null) return null
    const { begin, end } = window
    const width = (end - begin) / 24
    const match = {
      group1,
      tag: source.tag,
      pointKey: source.pointKey,
      pointGeneration: source.pointGeneration ?? null,
      timeTag: { $gte: begin, $lt: end },
    }
    const bins = Array(24).fill(0)
    const rows = await db
      .collection('alarmsData')
      .aggregate(
        [
          { $match: match },
          {
            $group: {
              _id: {
                $floor: {
                  $divide: [{ $subtract: ['$timeTag', begin] }, width],
                },
              },
              n: { $sum: 1 },
            },
          },
        ],
        opts
      )
      .toArray()
    for (const row of rows) bins[row._id] = row.n
    return { begin, end, bins, total: bins.reduce((a, b) => a + b, 0) }
  }

  async function load(issueId) {
    const issue = await issues.findOne({ _id: oid(issueId), ...stations }, opts)
    check(issue, 'NOT_FOUND')
    return issue
  }

  async function commit(issue, action, fields, reason) {
    const next = {
      ...issue,
      ...fields,
      updatedAt: now,
      version: issue.version + 1,
    }
    if (!issue.version) await issues.insertOne(next, opts)
    else {
      const result = await issues.updateOne(
        { _id: issue._id, version: issue.version, ...stations },
        { $set: { ...fields, updatedAt: now }, $inc: { version: 1 } },
        opts
      )
      check(result.matchedCount, 'CONFLICT')
    }
    const event = {
      issueId: issue._id,
      group1: issue.group1,
      version: next.version,
      actor: id,
      actorName: actor.name,
      action,
      reason,
      fields,
      from: issue.status || null,
      to: next.status,
      at: now,
    }
    const { insertedId } = await history.insertOne(event, opts)
    for (const recipient of new Set([next.owner, next.reviewer])) {
      if (!recipient || recipient === id) continue
      // Only publish to an authorized in-app inbox. Recheck scope again on read.
      const target = await principal(recipient).catch((err) => {
        if (err.message !== 'INVALID_PRINCIPAL') throw err
      })
      const eligible =
        target &&
        canRead(target.rights) &&
        (!target.rights.group1List.length ||
          target.rights.group1List.includes(next.group1))
      await notifications.insertOne(
        {
          recipient,
          historyId: insertedId,
          issueId: issue._id,
          group1: next.group1,
          at: now,
          state: eligible ? 'pending' : 'failed',
          attempts: 0,
        },
        opts
      )
    }
    return next
  }

  if (op === 'report' || op === 'receipt') {
    check(rights.reportAlarmIssues, 'FORBIDDEN')
    const key = { actor: id, submissionKey: text(input.submissionKey, 128) }
    const existing = await reports.findOne({ ...key, ...stations }, opts)
    if (op === 'receipt') {
      check(existing, 'NOT_FOUND')
      return existing.receipt
    }
    const occurrenceId = oid(input.occurrenceId)
    const category = text(input.category, 80)
    const note = input.note == null || input.note === '' ? '' : text(input.note)
    const targetId = input.issueId === undefined ? null : oid(input.issueId)
    const window =
      input.begin === undefined && input.end === undefined ?
        null
      : period(input)
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          occurrenceId,
          category,
          note,
          targetId,
          targetId && version(input),
          window,
          ...(finding ? [finding] : []),
        ])
      )
      .digest('hex')
    if (existing) {
      check(existing.fingerprint === fingerprint, 'KEY_REUSED')
      return existing.receipt
    }
    const alarm = await db
      .collection('alarmsData')
      .findOne({ _id: occurrenceId, ...stations }, opts)
    check(
      alarm &&
        typeof alarm.group1 === 'string' &&
        alarm.timeTag instanceof Date,
      'NOT_FOUND'
    )
    const group1 = alarm.group1
    if (window)
      check(window.begin <= alarm.timeTag && alarm.timeTag < window.end)
    const issueId = targetId || new ObjectId()
    let issue
    if (targetId) {
      check(canRead(rights), 'FORBIDDEN')
      issue = await load(input.issueId)
      check(issue.group1 === group1, 'NOT_FOUND')
      check(issue.version === input.version, 'CONFLICT')
      check(!['linked', 'closed'].includes(issue.status), 'ACTION_NOT_ALLOWED')
    } else {
      // Allocate only for a new case. A failed report rolls the increment
      // back with its receipt, and competing writers retry the transaction.
      const counter = await db
        .collection('alarmIssueCounters')
        .findOneAndUpdate(
          { _id: 'AM' },
          { $inc: { last: 1 } },
          { ...opts, returnDocument: 'after' }
        )
      check(
        Number.isSafeInteger(counter?.last) && counter.last > 0,
        'UNAVAILABLE'
      )
      issue = {
        _id: issueId,
        number: counter.last,
        ref: 'AM-' + counter.last,
        group1,
        createdAt: now,
        version: 0,
      }
    }
    const snapshot = {}
    for (const field of [
      'tag',
      'pointKey',
      'pointGeneration',
      'alarmId',
      'revision',
      'priority',
      'alarmText',
      'value',
      'valueString',
      'quality',
      'timeTag',
      'timeTagAtSource',
      'timeTagAtSourceOk',
      'active',
      'ack',
    ]) {
      const value = alarm[field]
      if (typeof value === 'string') snapshot[field] = value.slice(0, 512)
      else if (
        value instanceof Date ||
        value instanceof ObjectId ||
        ['number', 'boolean'].includes(typeof value)
      )
        snapshot[field] = value
    }
    const receipt = { issueId, ref: issue.ref, receivedAt: now }
    await reports.insertOne(
      {
        ...key,
        group1,
        issueId,
        occurrenceId,
        category,
        note,
        fingerprint,
        receipt,
      },
      opts
    )
    const { insertedId } = await evidence.insertOne(
      {
        issueId,
        group1,
        occurrenceId,
        category,
        snapshot,
        observedAt: alarm.timeTag,
        capturedAt: now,
        window,
        ...(finding ?
          { assessment: finding }
        : { observation: await observe(group1, snapshot, window) }),
        source: 'alarmsData',
        coverage: 'singleOccurrence',
      },
      opts
    )
    const fields =
      targetId ?
        {}
      : {
          status: 'new',
          category,
          tag: snapshot.tag,
          sourceEvidenceId: insertedId,
        }
    await commit(
      issue,
      'report',
      {
        ...fields,
        lastEvidenceId: insertedId,
        evidenceCount: (issue.evidenceCount || 0) + 1,
      },
      note
    )
    return receipt
  }

  check(canRead(rights), 'FORBIDDEN')
  if (op === 'readNotification') {
    const result = await notifications.updateOne(
      {
        _id: oid(input.notificationId),
        recipient: id,
        ...stations,
        state: 'pending',
      },
      { $set: { state: 'read', readAt: now } },
      opts
    )
    return { changed: result.modifiedCount === 1 }
  }
  if (op === 'notifications') {
    const { skip, limit } = page(input)
    const items = await notifications
      .find({ ...stations, recipient: id, state: 'pending' }, opts)
      .sort({ at: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray()
    return { items }
  }
  if (op === 'health') {
    check(rights.auditAlarmIssues, 'FORBIDDEN')
    const count = (state) =>
      notifications.countDocuments({ ...stations, state }, opts)
    const oldest = await notifications.findOne(
      { ...stations, state: 'pending' },
      { ...opts, sort: { at: 1 } }
    )
    return {
      global: !rights.group1List.length,
      pending: await count('pending'),
      failed: await count('failed'),
      oldestPendingNotificationMs: oldest ? now - oldest.at : 0,
    }
  }
  if (op === 'candidates') {
    check(rights.triageAlarmIssues, 'FORBIDDEN')
    const issue = await load(input.issueId)
    const eligible = await db
      .collection('roles')
      .find(
        {
          $or: [{ investigateAlarmIssues: true }, { reviewAlarmIssues: true }],
        },
        opts
      )
      .toArray()
    const query = { roles: { $in: eligible.map((r) => r._id) } }
    if (input.username) query.username = text(input.username, 128)
    // Resolve all roles together so unrestricted and restricted grants compose
    // exactly as they do at assignment time.
    const users = await db
      .collection('users')
      .aggregate(
        [
          { $match: query },
          {
            $lookup: {
              from: 'roles',
              localField: 'roles',
              foreignField: '_id',
              as: 'grants',
            },
          },
          {
            $match: {
              $or: [
                { 'grants.group1List': issue.group1 },
                {
                  grants: {
                    $elemMatch: { 'group1List.0': { $exists: false } },
                  },
                },
              ],
            },
          },
          { $sort: { username: 1 } },
          { $limit: 100 },
          { $project: { username: 1, grants: 1 } },
        ],
        opts
      )
      .toArray()
    return {
      items: users.map((user) => {
        const { rights: r } = combineRights(user.grants)
        return {
          id: user._id,
          username: user.username,
          owner: r.investigateAlarmIssues,
          reviewer: r.reviewAlarmIssues,
        }
      }),
    }
  }
  if (op === 'list') {
    const filter = { ...stations }
    for (const field of [
      'status',
      'category',
      'tag',
      'ref',
      'owner',
      'reviewer',
    ]) {
      if (input[field] !== undefined) filter[field] = text(input[field], 512)
    }
    if (input.group1 !== undefined) {
      const group = text(input.group1, 256)
      if (rights.group1List.length && !rights.group1List.includes(group))
        return { items: [], total: 0 }
      filter.group1 = group
    }
    if (input.openOnly === true) filter.status = { $nin: ['linked', 'closed'] }
    if (input.view !== undefined) {
      const open = { status: { $nin: ['linked', 'closed'] } }
      const views = {
        open,
        unassigned: { status: 'new' },
        mine: { ...open, owner: id },
        overdue: { ...open, dueAt: { $lt: now } },
        verifying: { status: 'verifying' },
        all: {},
      }
      check(typeof input.view === 'string' && Object.hasOwn(views, input.view))
      const counts = {}
      for (const [name, criteria] of Object.entries(views))
        counts[name] = await issues.countDocuments(
          { $and: [filter, criteria] },
          opts
        )
      const query = { $and: [filter, views[input.view]] }
      const { limit } = page(input)
      if (input.cursor) {
        const { at, key } = input.cursor
        check(typeof at === 'string' && Number.isFinite(Date.parse(at)))
        query.$and.push({
          $or: [
            { updatedAt: { $lt: new Date(at) } },
            { updatedAt: new Date(at), _id: { $lt: oid(key) } },
          ],
        })
      }
      const items = await issues
        .find(query, opts)
        .sort({ updatedAt: -1, _id: -1 })
        .limit(limit + 1)
        .toArray()
      const last = items[limit - 1]
      return {
        items: items.slice(0, limit).map(view),
        counts,
        at: now,
        next:
          items.length > limit ? { at: last.updatedAt, key: last._id } : null,
      }
    }
    const sort = input.sort || 'updatedAt'
    check(['updatedAt', 'dueAt', 'createdAt', 'ref'].includes(sort))
    const { skip, limit } = page(input)
    const direction = input.ascending === true ? 1 : -1
    const items = await issues
      .find(filter, opts)
      .sort(
        sort === 'ref' ?
          { number: direction, ref: direction, _id: direction }
        : { [sort]: direction, _id: direction }
      )
      .skip(skip)
      .limit(limit)
      .toArray()
    return {
      items: items.map(view),
      total: await issues.countDocuments(filter, opts),
    }
  }
  const issue = await load(input.issueId)
  if (op === 'get') return view(issue)
  if (op === 'history' || op === 'evidence') {
    const isHistory = op === 'history'
    const filter = { issueId: issue._id, group1: issue.group1 }
    const time = isHistory ? 'at' : 'observedAt'
    if (input.begin !== undefined || input.end !== undefined) {
      const { begin, end } = period(input)
      filter[time] = { $gte: begin, $lt: end }
    }
    const { skip, limit } = page(input)
    const items = await (isHistory ? history : evidence)
      .find(filter, opts)
      .sort({ [isHistory ? 'version' : time]: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .toArray()
    const total = await (isHistory ? history : evidence).countDocuments(
      filter,
      opts
    )
    return isHistory ?
        { items, total }
      : {
          items,
          total,
          coverage:
            (
              total &&
              (input.begin !== undefined || total === issue.evidenceCount)
            ) ?
              'singleOccurrence'
            : 'incomplete',
        }
  }
  check(issue.version === version(input), 'CONFLICT')
  const action = op === 'transition' ? text(input.action, 32) : op
  if (op === 'transition')
    check(!['assign', 'comment', 'link'].includes(action))
  const { fields, reason } = change(issue, actor, action, input)
  if (fields.owner) {
    for (const [user, permission] of [
      [fields.owner, 'investigateAlarmIssues'],
      [fields.reviewer, 'reviewAlarmIssues'],
    ]) {
      const target = await principal(user)
      fields[user === fields.owner ? 'ownerName' : 'reviewerName'] = target.name
      check(
        target.rights[permission] &&
          (!target.rights.group1List.length ||
            target.rights.group1List.includes(issue.group1)),
        'INVALID_PRINCIPAL'
      )
    }
  }
  if (action === 'link') {
    const parent = await load(fields.parentId)
    check(
      parent.group1 === issue.group1 &&
        !parent._id.equals(issue._id) &&
        !['linked', 'closed'].includes(parent.status),
      'INVALID_PARENT'
    )
    // Touch both versions so concurrent opposite links cannot form a cycle.
    await commit(parent, 'duplicateAdded', { hasDuplicates: true }, issue.ref)
  }
  if (action === 'complete') {
    const original = await evidence.findOne(
      { _id: issue.sourceEvidenceId, issueId: issue._id, group1: issue.group1 },
      opts
    )
    const { begin, end } = fields.comparison
    const beforeEnd =
      input.beforeEnd ? new Date(text(input.beforeEnd, 40)) : begin
    check(beforeEnd <= begin && end <= now)
    fields.before = await observe(issue.group1, original?.snapshot, {
      begin: new Date(+beforeEnd - (end - begin)),
      end: beforeEnd,
    })
    fields.after = await observe(
      issue.group1,
      original?.snapshot,
      fields.comparison
    )
  }
  if (action === 'close' && fields.disposition === 'verified') {
    check(
      issue.before?.total > 0 && issue.after && issue.reviewAt <= now,
      'INCOMPLETE_EVIDENCE'
    )
    check(
      (await evidence.countDocuments(
        { issueId: issue._id, group1: issue.group1 },
        opts
      )) === issue.evidenceCount,
      'INCOMPLETE_EVIDENCE'
    )
    check(
      await evidence.findOne(
        { _id: issue.lastEvidenceId, issueId: issue._id, group1: issue.group1 },
        opts
      ),
      'INCOMPLETE_EVIDENCE'
    )
  }
  return view(await commit(issue, action, fields, reason))
}

// Same indexes as both mongosh seeds. Do not accept writes before these exist.
async function migrate(db) {
  // Create the singleton outside the report transaction, including on
  // upgrades from ObjectId references. Never reset an existing sequence.
  await db
    .collection('alarmIssueCounters')
    .updateOne({ _id: 'AM' }, { $setOnInsert: { last: 0 } }, { upsert: true })
  await db
    .collection('alarmIssues')
    .createIndexes([
      { key: { ref: 1 }, unique: true },
      { key: { group1: 1, status: 1, dueAt: 1 } },
      { key: { owner: 1, status: 1 } },
      { key: { group1: 1, updatedAt: 1, _id: 1 } },
    ])
  await db
    .collection('alarmIssueReports')
    .createIndexes([
      { key: { actor: 1, submissionKey: 1 }, unique: true },
      { key: { issueId: 1 } },
    ])
  await db
    .collection('alarmIssueEvidence')
    .createIndexes([
      { key: { issueId: 1, observedAt: 1, _id: 1 } },
      { key: { occurrenceId: 1 } },
    ])
  await db
    .collection('alarmIssueHistory')
    .createIndexes([{ key: { issueId: 1, version: 1 }, unique: true }])
  await db
    .collection('alarmIssueNotifications')
    .createIndexes([
      { key: { recipient: 1, historyId: 1 }, unique: true },
      { key: { recipient: 1, state: 1, at: 1, _id: 1 } },
      { key: { group1: 1, state: 1 } },
    ])
}

module.exports = { oid, loadPrincipal, execute, operations, writes, migrate }
