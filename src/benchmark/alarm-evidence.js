'use strict'

// Only numeric measurements are needed for replay. Environment, query plan
// and lookup metadata are already in comparison.json. Never archive logs.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

function stageSamples(out, dest) {
  const read = (name) =>
    JSON.parse(fs.readFileSync(path.join(out, name + '.json'), 'utf8'))
  const save = (name, data) =>
    fs.writeFileSync(
      path.join(dest, name + '.json'),
      JSON.stringify(data) + '\n',
    )
  const values = (row, keys) =>
    Object.fromEntries(
      keys.map((key) => {
        assert(Number.isFinite(row[key]), key)
        return [key, row[key]]
      }),
    )
  const api = read('api')
  const samples = {}
  for (const side of ['legacy', 'candidate']) {
    samples[side] = api[side].map((row) => {
      const data = values(row, ['documents', 'scanned', 'docsExamined'])
      for (const name of ['readMs', 'ackMs']) {
        const metric = row[name]
        assert(
          Array.isArray(metric.samples) &&
            metric.samples.every(Number.isFinite),
        )
        data[name] = {
          ...values(metric, ['requests', 'p95', 'p99']),
          samples: metric.samples,
        }
      }
      return data
    })
  }
  save('api', samples)
  const common = ['firstFrameMs', 'firstLoadTaskMs', 'initialJs']
  for (const [name, keys] of Object.entries({
    viewer: ['repeatMs', 'updateMs', 'scrollMs', 'aggregateMs', 'historyMs'],
    heap: ['heapMiB'],
    interaction: [
      'writes',
      'issueRequests',
      'managedRequests',
      'performanceRequests',
    ],
  }))
    save(
      name,
      read(name).map((leg) =>
        leg.map((row) => values(row, [...common, ...keys])),
      ),
    )
}
module.exports = { stageSamples }
