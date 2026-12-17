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
  const old = require('../../isa18-2_plan/phase-k5-rc3.json')
  const replay = require('../../isa18-2_plan/phase-l8-replay.json')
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
  write('alarm-benchmark', require('../../isa18-2_plan/alarm-benchmark.json'))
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
