'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const {
  mkdtempSync,
  copyFileSync,
  writeFileSync,
  rmSync,
  readFileSync,
} = require('node:fs')
const { execFileSync } = require('node:child_process')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { qualify, decision } = require('./alarm-qualification')
const { stageSamples } = require('./alarm-evidence')

function fixture(control = false) {
  const results = []
  for (const lang of ['go', 'node'])
    for (let pair = 0; pair < 15; pair++)
      for (const on of pair % 2 ? [true, false] : [false, true])
        results.push({
          lang,
          pair,
          on,
          offered: 2000,
          sent: 8000,
          processed: 8000,
          rate: 2000,
          p50: 50,
          p99: 100,
          receiveP99: 100,
        })
  return {
    comparison: control ? 'A/A control without shadow' : 'shadow off vs on',
    pairs: 15,
    points: 100,
    bursts: 80,
    results,
    rejected: [],
  }
}
const evaluated = (report) => ({ ...report, ...qualify(report) })

test('paired budgets use the adverse bound and unrounded changes', () => {
  const r = fixture()
  assert.equal(qualify(r).status, 'pass')
  for (const row of r.results.filter((r) => r.on)) {
    row.p99 = 120
    row.rate = 1960
  }
  assert.equal(qualify(r).status, 'pass')
  for (const row of r.results.filter((r) => r.on)) row.p99 = 120.000001
  assert.equal(qualify(r).status, 'fail')
  for (const row of r.results.filter((r) => r.on))
    row.p99 = row.pair % 2 ? 90 : 140
  assert.equal(qualify(r).status, 'inconclusive')
  for (const row of r.results) row.rate = row.on ? 1960 : 2010
  assert.equal(qualify(r).status, 'fail')
})

test('one low sustained window blocks release and a failed control invalidates inference', () => {
  const control = fixture(true),
    shadow = fixture()
  const decide = () =>
    decision(evaluated(control), evaluated(shadow), { failures: [] }).status
  assert.equal(decide(), 'pass')
  shadow.results[1].rate = 1959
  assert.equal(decide(), 'fail')
  control.results[2].rate = 1959
  assert.equal(decide(), 'inconclusive')
  const forged = evaluated(shadow)
  forged.status = 'pass'
  assert.throws(() => decision(evaluated(control), forged, { failures: [] }))
})

test('reject incomplete, invalid and selectively discarded pairs', () => {
  for (const change of [
    (r) => r.results.pop(),
    (r) => r.results[1].pair++,
    (r) => (r.results[1].on = false),
    (r) => r.results[2].processed--,
    (r) => (r.results[1].p50 = NaN),
    (r) => r.rejected.push(...r.results.slice(0, 2)),
    (r) => (r.pairs = 14),
  ]) {
    const r = fixture()
    change(r)
    assert.throws(() => qualify(r))
  }
  const r = fixture()
  r.rejected.push({ ...r.results[0], offered: 1979 }, r.results[1])
  assert.equal(qualify(r).status, 'pass')
})

test('replay rc.3 with the L8 gate and reproduce pooled timings from numeric evidence', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'alarm-evidence-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const old = require('../../docs/isa18-2/evidence/phase-k5-rc3.json')
  const replay = require('../../docs/isa18-2/evidence/phase-l8-replay.json')
  const write = (name, value) =>
    writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value))
  for (const key of ['shadow', 'control']) {
    assert.deepEqual(qualify(old[key]), replay[key])
    write(key, evaluated(old[key]))
  }
  assert.equal(replay.qualification.status, 'inconclusive')
  assert.equal(replay.shadow.misses.length, 2)
  write('qualification', replay.qualification)
  write('comparison', old.comparison)
  write('alarm-benchmark', require('../../docs/isa18-2/evidence/alarm-benchmark.json'))
  for (const [key, value] of Object.entries(replay.samples)) write(key, value)
  const api = structuredClone(replay.samples.api)
  api.legacy[0].sensitive = 'must not be copied'
  write('api', api)
  stageSamples(dir, dir)
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(dir, 'api.json'))),
    replay.samples.api,
  )
  for (const file of [
    './alarm-qualification.js',
    '../AdminUI/tools/compare-alarms.mjs',
  ])
    copyFileSync(
      path.resolve(__dirname, file),
      path.join(dir, path.basename(file)),
    )
  const run = (...args) =>
    execFileSync(process.execPath, args, { cwd: dir, stdio: 'pipe' })
  run('alarm-qualification.js')
  run('compare-alarms.mjs', '--replay')
  api.legacy[0].readMs.samples.pop()
  write('api', api)
  assert.throws(() => run('compare-alarms.mjs', '--replay'))
  write('qualification', { status: 'pass', failures: [] })
  assert.throws(() => run('alarm-qualification.js'))
})

test('L10 recovery cannot clear an inconclusive performance decision', () => {
  const { review } = require('./alarm-review')
  const result = review()
  assert.equal(result.archive, 'not supplied')
  assert.equal(result.recovery, 'passed')
  assert.equal(result.comparisons, 13)
  assert.equal(result.performance, 'inconclusive')
  assert.equal(result.status, 'blocked')
  const report = structuredClone(
    require('../../docs/isa18-2/evidence/phase-l8-rc4.json'),
  )
  const rehearsal = structuredClone(
    require('../../docs/isa18-2/evidence/phase-l9-results.json'),
  )
  report.status = rehearsal.releaseStatus = 'local candidate for assessment'
  assert.throws(() => review(report, rehearsal), /performance gate/)
  report.status = rehearsal.releaseStatus = 'blocked'
  report.samples.api.candidate[0].ackMs.samples.pop()
  assert.throws(() => review(report, rehearsal))
})

test('L10 rejects incomplete or mismatched recovery evidence', () => {
  const { verifyRecovery } = require('./alarm-review')
  const report = require('../../docs/isa18-2/evidence/phase-l8-rc4.json')
  for (const alter of [
    (r) => r.runs.pop(),
    (r) => (r.runs[0].sha256 = '0'.repeat(64)),
    (r) => r.runs[1].stages.pop(),
    (r) => (r.runs[0].viewer = false),
    (r) => (r.runs[1].issues.restored = 'AM-2'),
    (r) => (r.runs[0].receiptMs = 1),
    (r) => (r.runs[0].outcome = 'failed'),
    (r) => (r.base = 'other'),
  ]) {
    const rehearsal = structuredClone(
      require('../../docs/isa18-2/evidence/phase-l9-results.json'),
    )
    alter(rehearsal)
    assert.throws(() => verifyRecovery(report, rehearsal))
  }
})

test('L10 CLI distinguishes blocked evidence from an invalid archive', () => {
  const run = (...args) =>
    require('node:child_process').spawnSync(
      process.execPath,
      [path.join(__dirname, 'alarm-review.js'), ...args],
      { encoding: 'utf8' },
    )
  const blocked = run()
  assert.equal(blocked.status, 2)
  assert.equal(JSON.parse(blocked.stdout).status, 'blocked')
  const invalid = run('--archive', __filename)
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /archive digest/)
})

test('L11 retains sub-unit rate misses and accounts for probe duration', () => {
  const { windowRates } = require('./alarm-qualification')
  const run = fixture()
  run.timingVersion = 1
  for (const row of run.results) {
    row.timing = {
      start: { requestMs: 1000, responseMs: 1000.1, processed: 1900 },
      end: { requestMs: 4000, responseMs: 4000.1, processed: 7900 },
      durationMs: 4001,
    }
    Object.assign(row, windowRates(row.timing, row.sent))
  }
  assert.equal(qualify(run).status, 'pass')
  const leg = run.results[1]
  leg.timing.end.processed = 7779
  const refresh = () => Object.assign(leg, windowRates(leg.timing, leg.sent))
  refresh()
  assert.equal(Math.round(leg.rate), 1960)
  assert.equal(leg.backlogDelta, 121)
  assert(leg.rateHigh < 1960)
  assert.equal(qualify(run).status, 'fail')
  leg.timing.start.responseMs = 1002
  refresh()
  assert.equal(qualify(run).status, 'inconclusive')
  assert.equal(qualify(run).uncertainWindows.length, 1)
  leg.timing.end.processed = 7781
  leg.timing.end.responseMs = leg.timing.durationMs = 4002
  refresh()
  assert(leg.rate > 1960 && leg.rateLow < 1960)
  assert.equal(qualify(run).status, 'inconclusive')
  leg.rate = 2000
  assert.throws(() => qualify(run), /inconsistent rate/)
  delete leg.timing
  assert.throws(() => qualify(run), /missing window timing/)
})

test('L11 rejects impossible probe order and counter discontinuities', () => {
  const { windowRates } = require('./alarm-qualification')
  for (const change of [
    (t) => (t.start.processed = 2001),
    (t) => (t.start.responseMs = t.end.requestMs),
    (t) => (t.end.processed = 8001),
    (t) => (t.end.processed = 100),
    (t) => (t.end.responseMs = NaN),
    (t) => (t.durationMs = 3999),
  ]) {
    const timing = {
      start: { requestMs: 1000, responseMs: 1001, processed: 1900 },
      end: { requestMs: 4000, responseMs: 4001, processed: 7900 },
      durationMs: 4001,
    }
    change(timing)
    assert.throws(() => windowRates(timing, 8000))
  }
})

test('L11 replays the recorded timing runs and places every floor miss outside reader activity', () => {
  const {
    control,
    shadow,
  } = require('../../docs/isa18-2/evidence/phase-l11-results.json')
  const readerOff = []
  for (const report of [control, shadow]) {
    const computed = qualify(report)
    for (const key of Object.keys(computed))
      assert.deepEqual(report[key], computed[key], key)
    assert.equal(computed.status, 'fail')
    assert.equal(computed.uncertainWindows.length, 0)
    for (const miss of computed.misses)
      readerOff.push(report === control || !miss.on)
  }
  // The control never starts the reader, so its "on" label is a placebo.
  assert.deepEqual(readerOff, [true, true, true, true])
})

test('L12 memory-backed telemetry never qualifies a release', () => {
  const run = (comparison, storage) => {
    const report = { ...fixture(), comparison, bursts: 80, storage }
    return Object.assign(report, qualify(report))
  }
  const decide = (a, b) =>
    decision(run('A/A control without shadow', a), run('shadow off vs on', b), {
      failures: [],
    })
  const disk = { telemetry: 'directory', evidence: 'docker' }
  const memory = { telemetry: 'memory', evidence: 'docker' }
  assert.equal(decide(disk, disk).status, 'pass')
  assert.throws(() => decide(memory, memory), /diagnostic only/)
  assert.throws(
    () => decide(disk, { telemetry: 'docker', evidence: 'docker' }),
    /storage placement/,
  )
})

test('L12 floor misses match window tail latency and lose no updates', () => {
  const { runs, order } = require('../../docs/isa18-2/evidence/phase-l12-results.json')
  assert.deepEqual(
    runs.map((r) => r.storage.telemetry),
    order,
  )
  let misses = 0
  for (const run of runs) {
    const computed = qualify(run)
    for (const key of Object.keys(computed))
      assert.deepEqual(run[key], computed[key], key)
    for (const row of run.results.filter((r) => r.rateHigh < 1960)) {
      misses++
      // Outstanding updates at 2,000/s, expressed as milliseconds of lag.
      const lag = (row.sent - row.timing.end.processed) / 2
      // The largest excess is 140 ms against a 134 ms receive p99.
      assert(lag < Math.max(row.p99, row.receiveP99) * 1.05)
      assert.equal(row.processed, row.sent)
    }
  }
  assert.equal(misses, 6)
})

test('L13 timed reports need the 12 second window and still catch capacity loss', () => {
  const { windowRates } = require('./alarm-qualification')
  // lag: updates in flight at the last probe. loss: share never keeping up.
  const run = (comparison, bursts, lag = 0, loss = 0) => {
    const sent = bursts * 100
    const report = { ...fixture(), comparison, bursts, timingVersion: 1 }
    report.results.forEach((row, i) => {
      const steady = (sent - 2000) * (i ? 1 : 1 - loss)
      row.sent = row.processed = sent
      row.timing = {
        start: { requestMs: 1000, responseMs: 1002, processed: 2000 },
        end: {
          requestMs: bursts * 50,
          responseMs: bursts * 50 + 2,
          processed: 2000 + Math.round(steady) - (i ? 0 : lag),
        },
        durationMs: bursts * 50 + 3,
      }
      Object.assign(row, windowRates(row.timing, sent))
    })
    return Object.assign(report, qualify(report))
  }
  const decide = (bursts, ...rest) =>
    decision(
      run('A/A control without shadow', bursts),
      run('shadow off vs on', bursts, ...rest),
      { failures: [] },
    ).status
  assert.throws(() => decide(80), /window length/)
  assert.equal(decide(260), 'pass')
  // The L12 in-memory Go miss: 280 updates, 140 ms of lag.
  assert.equal(qualify(run('', 80, 280)).status, 'fail')
  assert.equal(decide(260, 280), 'pass')
  assert.equal(decide(260, 0, 0.025), 'fail')
})

test('L13 control replays as unconfirmed, with both misses beyond 240 ms of lag', () => {
  const {
    run,
    confirmed,
  } = require('../../docs/isa18-2/evidence/phase-l13-control.json')
  const computed = qualify(run)
  for (const key of Object.keys(computed))
    assert.deepEqual(run[key], computed[key], key)
  assert.equal(confirmed, false)
  assert.equal(run.bursts, 260)
  const lag = (r) => (r.sent - r.timing.end.processed) / 2
  const late = run.results.filter((r) => lag(r) > 240)
  assert.equal(computed.misses.length, 2)
  assert.deepEqual(
    late.map(({ lang, pair, on, rate }) => ({ lang, pair, on, rate })),
    computed.misses,
  )
})

test('L13 control on a separate SSD fails with six multi-second stalls', () => {
  const {
    run,
    confirmed,
  } = require('../../docs/isa18-2/evidence/phase-l13-control-ssd.json')
  const computed = qualify(run)
  for (const key of Object.keys(computed))
    assert.deepEqual(run[key], computed[key], key)
  assert.equal(confirmed, false)
  assert.equal(computed.status, 'fail')
  assert.deepEqual(run.storage, { telemetry: 'directory', evidence: 'docker' })
  assert.equal(computed.misses.length, 3)
  const stalled = run.results.filter((r) => r.receiveP99 > 1000)
  assert.equal(stalled.length, 6)
  // The stalled windows are also the six with the most host I/O stall time.
  const worst = [...run.results]
    .sort((a, b) => b.resources.ioStall - a.resources.ioStall)
    .slice(0, 6)
  assert.deepEqual(new Set(stalled), new Set(worst))
})

test('L13 preflight rejects both historical controls and binds confirmation to the host', () => {
  const { prepare } = require('./alarm-host')
  const { confirmHost, windowRates } = require('./alarm-qualification')
  const fingerprint = 'a'.repeat(64)
  const original = require('../../docs/isa18-2/evidence/phase-l13-control.json').run
  const ssd = require('../../docs/isa18-2/evidence/phase-l13-control-ssd.json').run
  for (const failed of [original, ssd])
    assert.throws(() => prepare(failed, fingerprint), /missed throughput floor/)

  // Synthetic rates remove only the floor misses. Retain noisy latency.
  const synthetic = structuredClone(original)
  synthetic.placement = fingerprint
  synthetic.privateNote = 'do not archive'
  for (const row of synthetic.results) {
    row.timing.start.processed = 1900
    row.timing.end.processed = 25900
    Object.assign(row, windowRates(row.timing, row.sent))
  }
  Object.assign(synthetic, qualify(synthetic))
  const approved = prepare(synthetic, fingerprint)
  assert(!Object.hasOwn(approved, 'privateNote'))
  assert(!Object.hasOwn(approved.results[0], 'resources'))
  assert(approved.summary.some((r) => r.status === 'inconclusive'))
  const later = {
    ...approved,
    date: new Date(Date.parse(approved.date) + 1000).toISOString(),
  }
  confirmHost(approved, fingerprint, later)
  assert.throws(
    () => confirmHost(approved, fingerprint, approved),
    /separate earlier/,
  )
  assert.throws(() => prepare(approved, 'b'.repeat(64)), /host or storage/)
  assert.throws(
    () =>
      confirmHost(approved, fingerprint, { ...later, storage: ssd.storage }),
    /mismatch/,
  )
  assert.throws(
    () =>
      prepare({ ...approved, storage: { telemetry: 'memory' } }, fingerprint),
    /persistent/,
  )
  assert.throws(() =>
    prepare({ ...approved, comparison: 'shadow off vs on' }, fingerprint),
  )
  const first = synthetic.results[0]
  first.timing.end.processed = first.timing.start.processed + 23520
  first.timing.start.requestMs = 1000
  first.timing.start.responseMs = 1002
  first.timing.end.requestMs = 13000
  first.timing.end.responseMs = 13002
  first.timing.durationMs = 13003
  Object.assign(first, windowRates(first.timing, first.sent))
  assert.throws(() => prepare(synthetic, fingerprint), /straddled/)
})
