'use strict'

// Dependency-free so the extracted evidence can be checked without a build.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const budgets = { rate: -2, p50: 20, p99: 20, receiveP99: 20 }
const languages = ['go', 'node']
// Simultaneous two-sided intervals for four metrics on each processor.
const alpha = 0.05 / (2 * languages.length * Object.keys(budgets).length)
const percent = (x) => +(100 * Math.expm1(x)).toFixed(4) || 0

function criticalIndex(n) {
  let distribution = [1]
  for (let k = 1; k <= n; k++) {
    const next = Array(distribution.length + k).fill(0)
    distribution.forEach((v, i) => {
      next[i] += v / 2
      next[i + k] += v / 2
    })
    distribution = next
  }
  let tail = 0
  return distribution.findIndex((p) => (tail += p) > alpha)
}

function interval(off, on, critical) {
  const ratios = off.map((v, i) => Math.log(on[i] / v))
  const walsh = []
  for (let i = 0; i < ratios.length; i++)
    for (let j = i; j < ratios.length; j++)
      walsh.push((ratios[i] + ratios[j]) / 2)
  walsh.sort((a, b) => a - b)
  const mid = Math.floor(walsh.length / 2)
  return {
    estimate: (walsh[mid] + walsh.at(-mid - 1)) / 2,
    low: walsh[critical - 1],
    high: walsh[walsh.length - critical],
  }
}

// The remote counter is sampled somewhere between request and response.
// Keep the original request-to-request estimator, plus the full time range.
function windowRates({ start, end, durationMs }, sent) {
  for (const mark of [start, end]) {
    assert(Number.isFinite(mark.requestMs) && mark.requestMs >= 0)
    assert(
      Number.isFinite(mark.responseMs) && mark.responseMs >= mark.requestMs,
    )
    assert(Number.isSafeInteger(mark.processed) && mark.processed >= 0)
  }
  assert(Number.isFinite(durationMs) && durationMs >= end.responseMs)
  assert(end.requestMs > start.responseMs)
  assert(start.processed <= 2000 && end.processed <= sent)
  const processed = end.processed - start.processed
  assert(processed > 0)
  return {
    offered: (sent * 1000) / durationMs,
    rate: (processed * 1000) / (end.requestMs - start.requestMs),
    rateLow: (processed * 1000) / (end.responseMs - start.requestMs),
    rateHigh: (processed * 1000) / (end.requestMs - start.responseMs),
    backlogDelta: sent - 2000 - processed,
  }
}

function qualify({ results, rejected, pairs, points, bursts, timingVersion }) {
  assert(
    timingVersion === undefined || timingVersion === 1,
    'unknown timing format',
  )
  const uncertainWindows = []
  assert(
    Number.isSafeInteger(pairs) && pairs >= 15 && pairs <= 100,
    'require 15–100 pairs',
  )
  assert.equal(points, 100)
  assert([80, 160, 260].includes(bursts))
  assert.equal(results.length, 4 * pairs)
  const critical = criticalIndex(pairs)
  const summary = [],
    misses = []
  const median = (values) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
  function validate(r, lang, pair, on) {
    assert.equal(r.lang, lang)
    assert.equal(r.pair, pair)
    assert.equal(r.on, on)
    assert.equal(r.sent, points * bursts)
    assert.equal(r.processed, r.sent)
    if (timingVersion === 1) {
      assert(r.timing, 'missing window timing')
      for (const [key, value] of Object.entries(windowRates(r.timing, r.sent)))
        assert.equal(r[key], value, 'inconsistent ' + key)
    } else assert(!r.timing, 'missing timing version')
    for (const key of ['offered', ...Object.keys(budgets)])
      assert(Number.isFinite(r[key]) && r[key] > 0, key)
  }
  assert(
    Array.isArray(rejected) &&
      rejected.length % 2 === 0 &&
      rejected.length <= 12,
  )
  const repeats = { go: 0, node: 0 }
  for (let i = 0; i < rejected.length; i += 2) {
    const { lang, pair } = rejected[i]
    assert(languages.includes(lang) && ++repeats[lang] <= 3)
    assert(Number.isInteger(pair) && pair >= 0 && pair < pairs)
    validate(rejected[i], lang, pair, !!(pair % 2))
    validate(rejected[i + 1], lang, pair, !(pair % 2))
    assert(
      Math.min(rejected[i].offered, rejected[i + 1].offered) < 1980,
      'unjustified rejection',
    )
  }
  for (const lang of languages) {
    const rows = results.filter((r) => r.lang === lang)
    assert.equal(rows.length, 2 * pairs)
    rows.forEach((r, i) => {
      const pair = Math.floor(i / 2)
      validate(r, lang, pair, !!((pair + i) % 2))
      assert(r.offered >= 1980, 'underfed pair must be repeated')
      const window = { lang, pair, on: r.on, rate: r.rate }
      if (timingVersion && r.rateLow < 1960 && r.rateHigh >= 1960)
        uncertainWindows.push(window)
      else if (r.rate < 1960) misses.push(window)
    })
    for (const key of ['offered', ...Object.keys(budgets)]) {
      const leg = (on) => rows.filter((r) => r.on === on).map((r) => r[key])
      const off = leg(false),
        on = leg(true)
      const { estimate, low, high } = interval(off, on, critical)
      const row = {
        lang,
        key,
        off: median(off),
        on: median(on),
        estimate: percent(estimate),
      }
      if (Object.hasOwn(budgets, key)) {
        const limit = Math.log(1 + budgets[key] / 100)
        const pass = key === 'rate' ? low >= limit : high <= limit
        const fail = key === 'rate' ? high < limit : low > limit
        Object.assign(row, {
          low: percent(low),
          high: percent(high),
          budget: budgets[key],
          status: pass ? 'pass' : fail ? 'fail' : 'inconclusive',
        })
      }
      summary.push(row)
    }
  }
  const status =
    misses.length || summary.some((r) => r.status === 'fail')
      ? 'fail'
      : uncertainWindows.length ||
          summary.some((r) => r.status === 'inconclusive')
        ? 'inconclusive'
        : 'pass'
  return {
    alpha,
    summary,
    misses,
    status,
    ...(timingVersion ? { uncertainWindows } : {}),
  }
}

// Independent A/A confirmation tests the floor only. Release comparisons
// must still meet all latency and throughput budgets in decision().
function confirmHost(report, fingerprint, ...runs) {
  assert.equal(report.comparison, 'A/A control without shadow')
  assert.equal(report.bursts, 260)
  assert.equal(report.pairs, 15)
  assert.equal(report.timingVersion, 1)
  assert.equal(report.enrolled, 1)
  assert(
    ['docker', 'directory'].includes(report.storage.telemetry),
    'persistent telemetry required',
  )
  assert(['docker', 'directory', 'memory'].includes(report.storage.evidence))
  const replay = qualify(report)
  assert.equal(replay.misses.length, 0, 'control missed throughput floor')
  assert.equal(
    replay.uncertainWindows.length,
    0,
    'control straddled throughput floor',
  )
  for (const key of Object.keys(replay))
    assert.deepEqual(report[key], replay[key], 'control ' + key)
  assert.match(fingerprint, /^[a-f0-9]{64}$/)
  assert.equal(report.placement, fingerprint, 'host or storage changed')
  assert.match(report.node, /^v[0-9.]+$/)
  assert.match(report.mongo, /^[0-9.]+$/)
  assert.equal(new Date(report.date).toISOString(), report.date)
  for (const run of runs) {
    for (const key of [
      'placement',
      'storage',
      'node',
      'mongo',
      'pairs',
      'enrolled',
    ])
      assert.deepEqual(run[key], report[key], 'confirmation mismatch: ' + key)
    assert(
      Date.parse(run.date) > Date.parse(report.date),
      'a separate earlier control is required',
    )
  }
}

function decision(control, shadow, comparison) {
  const failures = [...comparison.failures]
  for (const [label, report] of Object.entries({ control, shadow })) {
    assert.equal(
      report.comparison,
      label === 'control' ? 'A/A control without shadow' : 'shadow off vs on',
    )
    // Timed records need the L13 window. Reports before rc.5 keep theirs.
    assert.equal(
      report.bursts,
      report.timingVersion ? 260 : 80,
      'window length',
    )
    assert.notEqual(
      report.storage?.telemetry,
      'memory',
      'memory-backed telemetry is diagnostic only',
    )
    const computed = qualify(report)
    for (const key of Object.keys(computed))
      assert.deepEqual(report[key], computed[key], label + ' ' + key)
    for (const row of computed.summary)
      if (row.status && row.status !== 'pass')
        failures.push([label, row.lang, row.key, row.status].join(' '))
    for (const r of computed.uncertainWindows || [])
      failures.push(
        [
          label,
          r.lang,
          r.pair,
          r.on ? 'on' : 'off',
          'rate inconclusive',
          r.rate,
        ].join(' '),
      )
    for (const r of computed.misses)
      failures.push(
        [label, r.lang, r.pair, r.on ? 'on' : 'off', 'rate', r.rate].join(' '),
      )
  }
  for (const key of ['node', 'mongo', 'pairs', 'enrolled', 'timingVersion'])
    assert.equal(control[key], shadow[key], key)
  assert.deepEqual(control.storage, shadow.storage, 'storage placement')
  const status = comparison.failures.length
    ? 'fail'
    : control.status !== 'pass'
      ? 'inconclusive'
      : shadow.status
  return { status, failures }
}

if (require.main === module) {
  const read = (name) =>
    JSON.parse(fs.readFileSync(path.join(__dirname, name + '.json'), 'utf8'))
  const control = read('control'),
    shadow = read('shadow')
  if (control.timingVersion || shadow.timingVersion)
    confirmHost(read('host-control'), control.placement, control, shadow)
  const result = decision(control, shadow, read('comparison'))
  assert.deepEqual(result, read('qualification'))
  console.log('Verified performance decision:', result.status)
}
module.exports = { qualify, decision, windowRates, confirmHost }
