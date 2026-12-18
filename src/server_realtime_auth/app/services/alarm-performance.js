'use strict'

const { alarmPrincipal } = require('./user-rights')

const { MongoClient } = require('mongodb')
const { createHash } = require('node:crypto')
const issues = require('./alarm-issue-repository')
const { check, text } = require('./alarm-issues')
const { DATABASE, reportingStore } = require('./alarm-reporting-store')

// JS_ALARM_PERFORMANCE_URI selects a separate reporting replica set, the
// recommended option. Otherwise JS_ALARM_PERFORMANCE=true reads the
// alarm_reporting database on the JSON-SCADA server. "false" disables both.
const uri = process.env.JS_ALARM_PERFORMANCE_URI
const switched = process.env.JS_ALARM_PERFORMANCE
const enabled = switched !== 'false' && (Boolean(uri) || switched === 'true')
const read = {
  maxTimeMS: 2000,
  readConcern: { level: 'majority' },
  readPreference: 'primary',
}
let client
function reporting() {
  if (!client) {
    check(enabled, 'DISABLED')
    const store = reportingStore(uri)
    const candidate = new MongoClient(store.uri, {
      ...store.options,
      maxPoolSize: 2,
      serverSelectionTimeoutMS: 2000,
      waitQueueTimeoutMS: 2000,
      socketTimeoutMS: 3000,
    })
    check(candidate.db().databaseName === DATABASE, 'UNAVAILABLE')
    client = candidate
  }
  return client.db()
}

function csvCell(value) {
  let s = value instanceof Date ? value.toISOString() : String(value ?? '')
  if (/^\s*[=+@\-＝＋－＠]|^[\t\r\n]/u.test(s)) s = "'" + s
  return '"' + s.replaceAll('"', '""') + '"'
}

// Export the complete aligned series, including ineligible intervals.
function exportWindows(c) {
  const metadata = {
    calculationId: c._id,
    version: c.version,
    ...c.watermark,
    group1: c.group1,
    position: c.position,
    begin: c.begin,
    end: c.end,
    ...c.coverage,
    ...c.policy,
    ...c.rules,
    eligibleIntervals: c.workload.tenMinutes.count,
    highPercent: c.workload.highPercent,
    floodPercent: c.workload.floodPercent,
    ...c.cycles,
    unmatchedOccurrences: c.unmatchedOccurrences,
    ackDelayP95Ms: c.acknowledgement.delayMs.p95,
    ackUnknown: c.acknowledgement.unknown,
    impairmentPercent: c.impairments.percent,
  }
  const rows = [
    ['field', 'value'],
    ...Object.entries(metadata),
    [],
    ['intervalBeginUTC', 'status', 'demands'],
    ...c.workload.windows.map((w) => [w.begin, w.status, w.demands]),
  ]
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

const projection = {
  group1: 1,
  position: 1,
  begin: 1,
  end: 1,
  version: 1,
  watermark: 1,
  coverage: 1,
  cycles: 1,
  acknowledgement: 1,
  impairments: 1,
  unmatchedOccurrences: 1,
  'workload.highPercent': 1,
  'workload.floodPercent': 1,
  'workload.tenMinutes': 1,
}
async function execute(db, token, op, input, session) {
  const actor = await alarmPrincipal(db, token, session)
  check(actor?.rights.auditAlarmIssues, 'FORBIDDEN')
  const { rights } = actor
  if (op === 'handoff') check(rights.reportAlarmIssues, 'FORBIDDEN')
  const stations = rights.group1List
  const filter = stations.length ? { group1: { $in: stations } } : {}
  const store = reporting()
  const calculations = store.collection('reportCalculations')
  const { calculationId, offset, skip = 0, limit = 20 } = input
  check(
    Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= 100 &&
      Number.isInteger(skip) &&
      skip >= 0 &&
      skip <= 50000
  )
  if (op === 'summary') {
    for (const key of ['group1', 'position']) {
      if (input[key] === undefined) continue
      const value = text(input[key], 256)
      if (key === 'group1')
        check(!stations.length || stations.includes(value), 'NOT_FOUND')
      filter[key] = value
    }
    const items = await calculations
      .find(filter, { ...read, projection })
      .sort({ end: -1, 'watermark.offset': -1, _id: 1 })
      .skip(skip)
      .limit(limit + 1)
      .toArray()
    return { items: items.slice(0, limit), more: items.length > limit }
  }
  check(
    typeof calculationId === 'string' && /^[a-f0-9]{64}$/.test(calculationId)
  )
  const c = await calculations.findOne(
    { ...filter, _id: calculationId },
    {
      ...read,
      projection: {
        ...projection,
        policy: 1,
        rules: 1,
        ...(op === 'export' ? { 'workload.windows': 1 } : {}),
      },
    }
  )
  check(c, 'NOT_FOUND')
  if (op === 'export') return { csv: exportWindows(c) }
  const mark = c.watermark
  const cp = await store.collection('reportCheckpoints').findOne(
    {
      _id: mark.projection,
      stream: mark.stream,
      offset: { $gte: mark.offset },
    },
    read
  )
  const source = await store
    .collection('reportSource')
    .findOne(
      { _id: 'committed', stream: mark.stream, through: { $gte: mark.offset } },
      read
    )
  check(cp && source, 'INCOMPLETE_EVIDENCE')
  if (op === 'audit')
    return require('./alarm-audit').bundle(db, store, c, session, read)
  const match = {
    version: mark.projection,
    offset: { $lte: mark.offset },
    'fact.group1': c.group1,
    'fact.position': c.position,
    'fact.kind': 'presentation',
    'fact.at': { $gte: c.begin, $lt: c.end },
  }
  const facts = store.collection('reportFacts')
  const opts = {
    ...read,
    projection: {
      _id: 0,
      offset: 1,
      'fact.at': 1,
      'fact.occurrence': 1,
      'fact.generation': 1,
    },
  }
  if (op === 'detail') {
    const items = await facts
      .find(match, opts)
      .sort({ 'fact.at': 1, offset: 1 })
      .skip(skip)
      .limit(limit + 1)
      .toArray()
    return {
      calculation: c,
      items: items.slice(0, limit),
      more: items.length > limit,
    }
  }
  check(
    op === 'handoff' &&
      Number.isSafeInteger(offset) &&
      offset > 0 &&
      offset <= mark.offset
  )
  const row = await facts.findOne({ ...match, offset }, opts)
  check(row, 'NOT_FOUND')
  const key = createHash('sha256')
    .update(JSON.stringify([calculationId, offset]))
    .digest('hex')
  return issues.execute(
    db,
    token,
    'report',
    {
      submissionKey: 'performance-' + key,
      category: 'performance',
      note: input.note,
      begin: c.begin.toISOString(),
      end: c.end.toISOString(),
    },
    session,
    undefined,
    { ...c, presentation: row }
  )
}
module.exports = {
  enabled,
  operations: ['summary', 'detail', 'export', 'audit', 'handoff'],
  writes: new Set(['handoff']),
  migrate: issues.migrate,
  execute,
}
