'use strict'

// L10 replays recorded evidence only. It never starts a service or runs
// executable files supplied by a release archive.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { decision } = require('./alarm-qualification')
const baseline = require('../../docs/isa18-2/evidence/alarm-benchmark.json')
const release = require('../../docs/isa18-2/evidence/phase-l8-rc4.json')
const recovery = require('../../docs/isa18-2/evidence/phase-l9-results.json')

const stages = [
  'legacy baseline',
  'idempotent upgrade with optional features off',
  'primary crash and same-session receipt replay',
  'rejoin and write freeze',
  'clean restore and sequential issue recovery',
  'legacy rollback preserves station scope, schema and receipts',
]

function verifyRecovery(report, rehearsal) {
  assert.equal(rehearsal.phase, 'L9')
  assert.equal(rehearsal.base, report.revision, 'base revision')
  assert.equal(rehearsal.releaseStatus, report.status, 'release status')
  assert.equal(rehearsal.runs.length, 2)
  for (const candidate of [report.candidate, 'checkout']) {
    const run = rehearsal.runs.find((r) => r.candidate === candidate)
    assert(run, 'missing recovery run ' + candidate)
    assert.equal(run.reference, report.comparison.reference)
    assert.equal(run.outcome, 'passed')
    assert.equal(run.viewer, true, 'viewer coverage')
    assert.deepEqual(run.issues, {
      before: 'AM-1',
      degraded: 'AM-2',
      restored: 'AM-3',
    })
    assert(Number.isSafeInteger(run.electionMs) && run.electionMs > 0)
    assert(
      Number.isSafeInteger(run.receiptMs) && run.receiptMs >= run.electionMs,
    )
    if (candidate === 'checkout') {
      assert.deepEqual(run.stages, stages)
    } else {
      assert.match(report.sha256, /^[a-f0-9]{64}$/)
      assert.equal(run.sha256, report.sha256, 'recovery archive digest')
      assert.deepEqual(run.stages, ['verified archive', ...stages])
    }
  }
}

function verifyArchive(file, report, inputs, dir) {
  const bytes = fs.readFileSync(file)
  // Check the repository pin before unpacking, using the same bytes for both.
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    release.sha256,
    'archive digest',
  )
  execFileSync('tar', ['-xzf', '-', '-C', dir], { input: bytes })
  const cwd = path.join(dir, release.candidate)
  execFileSync('sha256sum', ['--check', '--quiet', 'SHA256SUMS'], { cwd })
  const read = (name) =>
    JSON.parse(fs.readFileSync(path.join(cwd, name + '.json'), 'utf8'))
  const manifest = read('manifest')
  assert.equal(manifest.version, report.candidate)
  assert.equal(manifest.revision, report.revision)
  assert.equal(manifest.reference, report.comparison.reference)
  assert.equal(manifest.status, report.status)
  assert.equal(manifest.performanceStatus, report.qualification.status)
  assert.deepEqual(manifest.performanceFailures, report.qualification.failures)
  assert.equal(manifest.liveOwner, 'legacy')
  assert.equal(manifest.managedActivation, false)
  assert.equal(manifest.shadowAutostart, false)
  for (const [name, expected] of Object.entries(inputs))
    assert.deepEqual(
      read('evidence/' + name),
      expected,
      'archive evidence: ' + name,
    )
}

function review(report = release, rehearsal = recovery, archive) {
  verifyRecovery(report, rehearsal)
  const { control, shadow, comparison, qualification, samples } = report
  assert.deepEqual(
    decision(control, shadow, comparison),
    qualification,
    'performance decision',
  )
  const status =
    qualification.status === 'pass'
      ? 'local candidate for assessment'
      : 'blocked'
  assert.equal(report.status, status, 'performance gate')
  const inputs = {
    control,
    shadow,
    comparison,
    qualification,
    'alarm-benchmark': baseline,
    api: samples.api,
    viewer: samples.viewer,
    heap: samples.heap,
    interaction: samples.interaction,
  }
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'alarm-review-'))
  try {
    for (const [name, data] of Object.entries(inputs))
      fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(data))
    const script = 'compare-alarms.mjs'
    fs.copyFileSync(
      path.resolve(__dirname, '../AdminUI/tools', script),
      path.join(dir, script),
    )
    execFileSync(process.execPath, [script, '--replay'], {
      cwd: dir,
      stdio: 'pipe',
    })
    if (archive) verifyArchive(archive, report, inputs, dir)
    return {
      candidate: report.candidate,
      status,
      performance: qualification.status,
      findings: qualification.failures,
      comparisons: Object.keys(comparison.results).length,
      recovery: 'passed',
      archive: archive ? 'verified' : 'not supplied',
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2)
    assert(
      !args.length || (args.length === 2 && args[0] === '--archive' && args[1]),
      'usage: node alarm-review.js [--archive FILE]',
    )
    const result = review(release, recovery, args[1])
    console.log(JSON.stringify(result, null, 2))
    if (result.status === 'blocked') process.exitCode = 2
  } catch (err) {
    console.error('Evidence verification failed:', err.message.split('\n')[0])
    process.exitCode = 1
  }
}
module.exports = { review, verifyRecovery }
