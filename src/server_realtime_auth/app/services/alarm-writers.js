'use strict'

// Never infer mixed-mode support from an active process's version string,
// a heartbeat, or a client-supplied flag. No released writer is qualified yet.
const required = 'alarm-ownership-v1'
const qualified = new Map()
function inventory(instances) {
  const writers = [],
    blockers = []
  for (const instance of instances) {
    const {
      processName,
      processInstanceNumber,
      activeNodeName,
      nodeNames,
      softwareVersion,
      enabled,
    } = instance
    const id = processName + '/' + processInstanceNumber
    const nodes = Array.isArray(nodeNames) ? nodeNames : []
    if (!nodes.length) blockers.push(id + ':UNRESTRICTED_NODES')
    if (!activeNodeName) blockers.push(id + ':NO_ACTIVE_NODE')
    else if (nodes.length && !nodes.includes(activeNodeName))
      blockers.push(id + ':ACTIVE_OUTSIDE_ROSTER')
    for (const node of new Set([
      ...nodes,
      ...(activeNodeName ? [activeNodeName] : []),
    ])) {
      const active = node === activeNodeName
      const version =
        active && typeof softwareVersion === 'string' ? softwareVersion : null
      const supported =
        !!version && qualified.get(processName + '/' + version) === required
      writers.push({
        processName,
        processInstanceNumber,
        enabled,
        node,
        role: active ? 'active' : 'standby',
        version,
        supported,
      })
      if (!supported)
        blockers.push(
          id + '/' + node + (version ? ':UNQUALIFIED_BUILD' : ':UNKNOWN_BUILD')
        )
    }
  }
  for (const name of [
    'CS_DATA_PROCESSOR',
    'SERVER_REALTIME',
    'ALARM_PROCESSOR',
    'ALARM_BEEP',
  ])
    if (!instances.some((i) => i.enabled === true && i.processName === name))
      blockers.push(name + ':NO_ENABLED_INSTANCE')
  return { required, writers, blockers, compatible: !blockers.length }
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
module.exports = { inventory, fixtureCompatible }
