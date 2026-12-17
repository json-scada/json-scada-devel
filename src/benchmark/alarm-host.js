'use strict'

// Linux benchmark preflight only. No databases are started here.
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { confirmHost, qualify } = require('./alarm-qualification')

function placement() {
  const docker = execFileSync(
    'docker',
    ['info', '--format', '{{.ID}} {{.DockerRootDir}}'],
    {
      encoding: 'utf8',
      timeout: 10000,
    },
  ).trim()
  if (!docker.includes(' ')) throw Error('Docker storage identity unavailable')
  const roots = ['TELEMETRY', 'EVIDENCE'].map((name) => {
    const root = process.env['ALARM_SHADOW_' + name + '_DIR']
    if (!root) return 'docker'
    const { dev, ino } = fs.statSync(root, { bigint: true })
    return [String(dev), String(ino)]
  })
  // Keep local identifiers and directory names out of the evidence.
  return createHash('sha256')
    .update(JSON.stringify(['L13', docker, roots]))
    .digest('hex')
}

// Only retain the measurements used in the replay, never a caller's file.
function prepare(report, fingerprint) {
  confirmHost(report, fingerprint)
  const {
    comparison,
    date,
    node,
    mongo,
    pairs,
    points,
    enrolled,
    bursts,
    timingVersion,
    storage,
  } = report
  const mark = ({ requestMs, responseMs, processed }) => ({
    requestMs,
    responseMs,
    processed,
  })
  const window = ({
    lang,
    pair,
    on,
    sent,
    processed,
    offered,
    rate,
    rateLow,
    rateHigh,
    backlogDelta,
    p50,
    p99,
    receiveP99,
    timing,
  }) => ({
    lang,
    pair,
    on,
    sent,
    processed,
    offered,
    rate,
    rateLow,
    rateHigh,
    backlogDelta,
    p50,
    p99,
    receiveP99,
    timing: {
      start: mark(timing.start),
      end: mark(timing.end),
      durationMs: timing.durationMs,
    },
  })
  const clean = {
    comparison,
    date,
    node,
    mongo,
    pairs,
    points,
    enrolled,
    bursts,
    timingVersion,
    storage: { telemetry: storage.telemetry, evidence: storage.evidence },
    placement: fingerprint,
    results: report.results.map(window),
    rejected: report.rejected.map(window),
  }
  return { ...clean, ...qualify(clean) }
}

if (require.main === module) {
  try {
    const file = process.env.ALARM_HOST_CONTROL
    if (!file)
      throw Error(
        'Set ALARM_HOST_CONTROL to the approved independent L13 control results.json',
      )
    const report = JSON.parse(fs.readFileSync(file, 'utf8'))
    const clean = prepare(report, placement())
    if (clean.node !== process.version) throw Error('Node version changed')
    console.log(JSON.stringify(clean))
  } catch (err) {
    console.error('Release preflight refused:', err.message.split('\n')[0])
    process.exitCode = 1
  }
}
module.exports = { placement, prepare }
