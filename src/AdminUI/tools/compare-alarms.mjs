// Usage from AdminUI: node tools/compare-alarms.mjs api.json timing.json heap.json interaction.json
// The grid harness writes samples in argument order (legacy, candidate).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
// The extracted archive can replay numeric evidence with Node alone.
const replay = process.argv[2] === '--replay'
const adjacent = (name) => new URL('./' + name + '.json', import.meta.url)
const saved = replay ? read(adjacent('comparison')) : null
const { comparison, reference } = read(
  replay ?
    adjacent('alarm-benchmark')
  : new URL('../../../docs/isa18-2/evidence/alarm-benchmark.json', import.meta.url)
)
const [api, timing, heap, interaction] = (
  replay ?
    ['api', 'viewer', 'heap', 'interaction'].map(adjacent)
  : process.argv.slice(2)).map(read)
if (replay) {
  assert.equal(api.legacy.length, 10)
  assert.equal(api.candidate.length, 10)
  assert.equal(timing[0].length, 7)
  assert.equal(heap[0].length, 3)
  assert.equal(interaction[0].length, 1)
}
const first = api.legacy[0]
const results = {}
const failures = []
const round = (n) => Number(n.toFixed(2))
function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return (sorted[mid] + sorted.at(-mid - 1)) / 2
}
function compare(name, sets, metric, limitKey = name) {
  assert.equal(sets.length, 2)
  assert.equal(sets[0].length, sets[1].length)
  assert(sets[0].length >= comparison.minimumPairedRuns)
  const samples = sets.map((rows) =>
    rows.map((row) => {
      const n = metric(row)
      assert(Number.isFinite(n) && n > 0, name)
      return n
    })
  )
  const [legacy, candidate] = samples.map(median)
  const change = 100 * (candidate / legacy - 1)
  const tolerance = comparison.medianMaxIncreasePercent[limitKey]
  assert(Number.isFinite(tolerance))
  if (change > tolerance) failures.push(name)
  results[name] = {
    legacy: round(legacy),
    candidate: round(candidate),
    changePercent: round(change),
    tolerance,
    samples: samples.map((series) => series.map(round)),
  }
}

const pair = [api.legacy, api.candidate]
for (const row of pair.flat()) {
  for (const key of [
    'node',
    'mongo',
    'cpu',
    'cores',
    'memoryGiB',
    'documents',
    'winningPlan',
    'lookup',
  ])
    assert.deepEqual(row[key], first[key], key)
  assert.equal(row.documents, reference.server.alarmDocuments)
  for (const name of ['readMs', 'ackMs'])
    assert.equal(row[name].requests, reference.server[name].requests)
}
// A median of per-round p99 over 100 requests tracks each round's second
// slowest request. Pool all requests per side and take the percentile once.
function pooled(name, q, limitKey) {
  const [legacy, candidate] = pair.map((rows) => {
    const all = rows.flatMap((row) => {
      assert(Array.isArray(row[limitKey].samples), 'regenerate ' + limitKey)
      assert.equal(row[limitKey].samples.length, row[limitKey].requests)
      const samples = row[limitKey].samples
      assert(
        samples.every((n) => Number.isFinite(n) && n > 0),
        limitKey
      )
      const ordered = [...samples].sort((a, b) => a - b)
      for (const p of [95, 99])
        assert(
          Math.abs(
            ordered[Math.ceil((ordered.length * p) / 100) - 1] -
              row[limitKey]['p' + p]
          ) <= 0.000501,
          limitKey
        )
      return samples
    })
    all.sort((a, b) => a - b)
    return all[Math.ceil(all.length * q) - 1]
  })
  assert(legacy > 0 && candidate > 0, name)
  const change = 100 * (candidate / legacy - 1)
  const tolerance = comparison.medianMaxIncreasePercent[limitKey]
  assert(Number.isFinite(tolerance))
  if (change > tolerance) failures.push(name)
  results[name] = {
    legacy: round(legacy),
    candidate: round(candidate),
    changePercent: round(change),
    tolerance,
    pooled: pair.map((rows) => rows.length * rows[0][limitKey].requests),
    samples: pair.map((rows) =>
      rows.map((row) => round(row[limitKey]['p' + Math.round(q * 100)]))
    ),
  }
}
for (const name of ['readMs', 'ackMs'])
  for (const q of [0.95, 0.99])
    pooled(name + '.p' + Math.round(q * 100), q, name)
for (const name of ['scanned', 'docsExamined'])
  compare(name, pair, (row) => row[name])
for (const name of [
  'firstFrameMs',
  'repeatMs',
  'updateMs',
  'scrollMs',
  'aggregateMs',
  'historyMs',
])
  compare(name, timing, (row) => row[name])
compare('heapMiB', heap, (row) => row.heapMiB)
assert.equal(interaction.length, 1)
assert(interaction[0].length)
for (const run of interaction[0]) {
  assert.equal(run.writes, reference.viewer.interactionRun.writes)
  assert(run.issueRequests <= comparison.maxExtraLegacyIssueRequests)
}
if (replay) {
  assert.equal(saved.reference, reference.baseCommit)
  assert.deepEqual(saved.results, results)
  assert.deepEqual(saved.failures, failures)
  assert.deepEqual(saved.interaction, interaction[0])
  console.log('Verified API and viewer comparison')
} else {
  const { node, mongo, cpu, cores, memoryGiB, documents, winningPlan, lookup } =
    first
  console.log(
    JSON.stringify(
      {
        reference: reference.baseCommit,
        environment: {
          node,
          mongo,
          cpu,
          cores,
          memoryGiB: round(memoryGiB),
          documents,
          chromium: execFileSync(
            process.env.CHROMIUM || '/usr/bin/chromium',
            ['--version'],
            { encoding: 'utf8' }
          ).trim(),
          playwright: createRequire(import.meta.url)(
            'playwright-core/package.json'
          ).version,
        },
        plan: winningPlan,
        lookup,
        interaction: interaction[0],
        results,
        failures,
      },
      null,
      2
    )
  )
  if (failures.length) process.exitCode = 1
}
