// Usage from AdminUI: node tools/compare-alarms.mjs api.json timing.json heap.json interaction.json
// The grid harness writes samples in argument order (legacy, candidate).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const { comparison, reference } = read(
  new URL('../../../isa18-2_plan/alarm-benchmark.json', import.meta.url)
)
const [api, timing, heap, interaction] = process.argv.slice(2).map(read)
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
for (const name of ['readMs', 'ackMs'])
  for (const q of ['p95', 'p99'])
    compare(name + '.' + q, pair, (row) => row[name][q], name)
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
