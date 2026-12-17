'use strict'

// Never infer mixed-mode support from an active process's version string,
// a heartbeat, or a client-supplied flag. No released writer is qualified yet.
const required = 'alarm-ownership-v1'
const qualified = new Map()
const legacyOnly = { alarmOwnership: { $exists: false } }
const requiredProcesses = [
  'CS_DATA_PROCESSOR',
  'SERVER_REALTIME',
  'ALARM_PROCESSOR',
  'ALARM_BEEP',
]
const processes = [...requiredProcesses, 'CS_CUSTOM_PROCESSOR', 'MONGOWR']
const label = (v) =>
  typeof v === 'string' && v.trim() === v && v.length > 0 && v.length <= 128
const evidenceId = (name, number, node) => JSON.stringify([name, number, node])
const fresh = (date, now) =>
  date instanceof Date && date <= now && now - date <= 60000

// A standby has its own installed artifact. Never borrow the leader's version.
// Only a release catalog entry can qualify a digest. The deployment inventory
// is read-only to application writers and contains no executable policy.
function inventory(instances, evidence = [], now = new Date()) {
  const writers = [],
    blockers = []
  const records = new Map(evidence.map((e) => [e._id, e]))
  const seen = new Set()
  for (const instance of instances) {
    const {
      processName,
      processInstanceNumber,
      activeNodeName,
      nodeNames,
      softwareVersion,
      enabled,
      activeNodeKeepAliveTimeTag,
    } = instance
    if (enabled === false) continue
    const id = processName + '/' + processInstanceNumber
    if (seen.has(id)) blockers.push(id + ':DUPLICATE_INSTANCE')
    seen.add(id)
    if (
      enabled !== true ||
      !Number.isSafeInteger(processInstanceNumber) ||
      processInstanceNumber < 1
    )
      blockers.push(id + ':INVALID_INSTANCE')
    const nodes = Array.isArray(nodeNames) ? nodeNames.filter(label) : []
    if (!nodes.length) blockers.push(id + ':UNRESTRICTED_NODES')
    if (new Set(nodes).size !== nodeNames?.length)
      blockers.push(id + ':INVALID_ROSTER')
    if (!label(activeNodeName)) blockers.push(id + ':NO_ACTIVE_NODE')
    else if (!nodes.includes(activeNodeName))
      blockers.push(id + ':ACTIVE_OUTSIDE_ROSTER')
    if (!fresh(activeNodeKeepAliveTimeTag, now))
      blockers.push(id + ':STALE_LEADER')
    for (const node of new Set([
      ...nodes,
      ...(label(activeNodeName) ? [activeNodeName] : []),
    ])) {
      const active = node === activeNodeName
      const record = records.get(
        evidenceId(processName, processInstanceNumber, node)
      )
      const version = active ? softwareVersion : record?.version
      const issues = []
      if (!label(version)) issues.push('UNKNOWN_BUILD')
      if (!record) issues.push('MISSING_EVIDENCE')
      else {
        if (!fresh(record.observedAt, now)) issues.push('STALE_EVIDENCE')
        if (version !== record.version) issues.push('VERSION_MISMATCH')
        if (
          typeof record.sha256 !== 'string' ||
          !/^[a-f0-9]{64}$/.test(record.sha256)
        )
          issues.push('INVALID_DIGEST')
      }
      const build = qualified.get(record?.sha256)
      if (
        !build ||
        build.processName !== processName ||
        build.version !== version ||
        build.capability !== required
      )
        issues.push('UNQUALIFIED_BUILD')
      writers.push({
        processName,
        processInstanceNumber,
        enabled,
        node,
        role: active ? 'active' : 'standby',
        version: label(version) ? version : null,
        sha256:
          record && !issues.includes('INVALID_DIGEST') ? record.sha256 : null,
        supported: issues.length === 0,
      })
      for (const issue of issues) blockers.push(id + '/' + node + ':' + issue)
    }
  }
  for (const name of requiredProcesses)
    if (!instances.some((i) => i.enabled === true && i.processName === name))
      blockers.push(name + ':NO_ENABLED_INSTANCE')
  return { required, writers, blockers, compatible: !blockers.length }
}

async function readInventory(db, opts) {
  const instances = await db
    .collection('processInstances')
    .find(
      { processName: { $in: processes } },
      {
        ...opts,
        projection: {
          processName: 1,
          processInstanceNumber: 1,
          enabled: 1,
          nodeNames: 1,
          activeNodeName: 1,
          softwareVersion: 1,
          activeNodeKeepAliveTimeTag: 1,
        },
      }
    )
    .sort({ processName: 1, processInstanceNumber: 1 })
    .limit(257)
    .toArray()
  const ids = []
  let rosterSize = 0
  for (const i of instances) {
    if (i.enabled === false || !Array.isArray(i.nodeNames)) continue
    rosterSize += i.nodeNames.length
    if (rosterSize >= 2048 || instances.length > 256) break
    for (const node of i.nodeNames) {
      if (label(node))
        ids.push(evidenceId(i.processName, i.processInstanceNumber, node))
    }
  }
  if (instances.length > 256 || rosterSize >= 2048)
    return {
      required,
      writers: [],
      blockers: ['INVENTORY_LIMIT'],
      compatible: false,
    }
  const records = await db
    .collection('alarmWriterEvidence')
    .find(
      { _id: { $in: ids } },
      { ...opts, projection: { version: 1, observedAt: 1, sha256: 1 } }
    )
    .toArray()
  return inventory(instances, records)
}

// This capability exists only inside the H6 simulator. Bind all participants
// to the approved point document, never to the request or production roster.
function fixtureCompatible(plan, roster) {
  return (
    Array.isArray(roster) &&
    roster.length === 3 &&
    [plan.from, plan.to, plan.capture].every((name) =>
      roster.some(
        (row) =>
          row?.name === name &&
          row.build === 'h6-fixture-v1' &&
          row.capability === required
      )
    )
  )
}
module.exports = { inventory, readInventory, fixtureCompatible, legacyOnly }
