'use strict'
// Run: JS_TEST_MONGO_URI=mongodb://... node --test app/services/history-thin.test.js
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { MongoClient } = require('mongodb')
const { thinnedSamples } = require('./history-thin')

const uri = process.env.JS_TEST_MONGO_URI

test('long intervals are thinned, keeping ends and peaks', { skip: !uri && 'JS_TEST_MONGO_URI not set' }, async () => {
  const client = await MongoClient.connect(uri)
  const db = client.db('js_test_history_thin_' + process.pid)
  try {
    await db.createCollection('hist', {
      timeseries: { timeField: 'timeTag', metaField: 'tag', bucketMaxSpanSeconds: 3600, bucketRoundingSeconds: 3600 },
    })
    const hist = db.collection('hist')
    const start = new Date('2026-12-20T12:00:00Z')
    const at = (s) => new Date(start.getTime() + s * 1000)
    const docs = Array.from({ length: 1000 }, (_, i) => ({ tag: 'a', timeTag: at(i), value: i % 10 }))
    docs[333].value = 100
    docs[666].value = -100
    await hist.insertMany(docs)

    const raw = await thinnedSamples(hist, 'a', start, at(999), 1000)
    assert.equal(raw.length, 1000)

    const thin = await thinnedSamples(hist, 'a', start, at(999), 100)
    assert.ok(thin.length <= 100 && thin.length > 50, 'got ' + thin.length)
    assert.equal(thin[0].timeTag.getTime(), start.getTime())
    assert.equal(thin.at(-1).timeTag.getTime(), at(999).getTime())
    assert.ok(thin.some((s) => s.value === 100) && thin.some((s) => s.value === -100))
    assert.ok(thin.every((s, i) => i === 0 || s.timeTag > thin[i - 1].timeTag))
  } finally {
    await db.dropDatabase()
    await client.close()
  }
})
