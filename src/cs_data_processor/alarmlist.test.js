'use strict'

// Mirrors ../cs_data_processor-go/alarmlist_test.go; the expected values
// must stay identical in both.

const test = require('node:test')
const assert = require('node:assert')
const {
  digitalAlarmActive,
  digitalAlarmText,
  alarmDocument,
  alarmOps,
  alarmBatch,
  AlarmWriter,
} = require('./alarmlist')

test('digitalAlarmActive', () => {
  // [alarmState, value, active]
  const cases = [
    [0, 0, true],
    [0, 1, false],
    [1, 1, true],
    [1, 0, false],
    [2, 1, false],
    [-1, 0, false],
    [undefined, 1, false],
  ]
  for (const [st, v, w] of cases) assert.strictEqual(digitalAlarmActive(st, v), w, JSON.stringify([st, v]))
})

test('digitalAlarmText', () => {
  const fd = { eventTextTrue: 'TRIP', eventTextFalse: '' }
  assert.strictEqual(digitalAlarmText(fd, 1, 'ON'), 'TRIP')
  assert.strictEqual(digitalAlarmText(fd, 0, 'OFF'), 'OFF')
  assert.strictEqual(digitalAlarmText({}, 0, 'OFF [IV]'), 'OFF [IV]')
})

const t0 = new Date('2026-01-01T00:00:00Z')
const fdA = {
  _id: 202,
  tag: 'KAW2~TR1~MW',
  type: 'analog',
  group1: 'KAW2',
  group2: 'TR1',
  description: 'KAW2~TR1~MW',
  priority: 2,
}

test('alarmDocument analog', () => {
  const d = alarmDocument(fdA, {
    value: 61,
    valueString: '61 MW',
    alarmText: '61 MW ⤉ 🚩 HIHI',
    alarmRange: 2,
    active: true,
    timeTag: t0,
  })
  assert.deepStrictEqual(Object.keys(d), [
    'tag', 'pointKey', 'group1', 'group2', 'description', 'type', 'priority',
    'value', 'valueString', 'alarmText', 'timeTag', 'timeTagAtSource',
    'timeTagAtSourceOk', 'active', 'ack', 'timeTagAck', 'ackUser',
    'timeTagNormal', 'alarmRange',
  ])
  assert.strictEqual(d.pointKey, 202)
  assert.strictEqual(d.value.valueOf(), 61)
  assert.strictEqual(d.alarmRange.valueOf(), 2)
  assert.strictEqual(d.ack, 0)
  assert.strictEqual(d.active, true)
  assert.strictEqual(d.timeTagNormal, null)
  assert.strictEqual(d.timeTagAtSource, null)
})

test('alarmDocument digital inactive', () => {
  const d = alarmDocument(
    { ...fdA, type: 'digital' },
    { value: 1, valueString: 'ON', alarmText: 'ON', active: false, timeTag: t0 }
  )
  assert.strictEqual('alarmRange' in d, false)
  assert.strictEqual(d.timeTagNormal, t0)
})

test('alarmOps', () => {
  assert.deepStrictEqual(alarmOps(5, false, null, t0), [])
  const ops = alarmOps(5, true, { tag: 'x' }, t0)
  assert.strictEqual(ops.length, 2)
  const id = ops[1].updateOne.filter._id
  assert.strictEqual(id._bsontype, 'ObjectId')
  assert.deepStrictEqual(ops[0], {
    updateMany: {
      filter: { pointKey: 5, active: true, _id: { $ne: id } },
      update: { $set: { active: false, timeTagNormal: t0 } },
    },
  })
  assert.deepStrictEqual(ops[1], {
    updateOne: { filter: { _id: id }, update: { $setOnInsert: { tag: 'x' } }, upsert: true },
  })
  assert.deepStrictEqual(Object.keys(alarmOps(5, false, { tag: 'x' }, t0)[0]), ['updateOne'])
  assert.deepStrictEqual(alarmOps(5, true, null, t0)[0].updateMany.filter, { pointKey: 5, active: true })
})

test('full alarm queue waits, retries the same operations and keeps point order', async () => {
  const calls = []
  let connections = 0
  const writer = new AlarmWriter(() => {
    if (++connections === 1) return null
    return {
      writeConcern: { w: 0 },
      async bulkWrite(batch, options) {
        calls.push({ batch, options })
        if (calls.length === 1) throw new Error('lost reply')
      },
    }
  }, 3)
  writer.write(1, true, { tag: 'first' }, t0)
  writer.write(1, true, { tag: 'second' }, t0)
  writer.write(2, true, null, t0)
  writer.write(1, true, null, t0)
  assert.ok(writer.space)
  assert.strictEqual(writer.pending, 3)
  await writer.space
  await writer.flushing
  assert.strictEqual(writer.pending, 0)
  assert.strictEqual(writer.space, null)
  assert.strictEqual(calls.length, 3)
  assert.strictEqual(calls[0].batch, calls[1].batch)
  assert.deepStrictEqual(calls[0].options, { ordered: true, writeConcern: { w: 1 } })
  const batches = calls.map(c => c.batch)
  assert.deepStrictEqual(batches.map(b => b.length), [2, 2, 4])
  assert.strictEqual(batches[1][1].updateOne.update.$setOnInsert.tag, 'first')
  assert.strictEqual(batches[2][1].updateOne.update.$setOnInsert.tag, 'second')
  assert.strictEqual(batches[2][2].updateMany.filter.pointKey, 2)
  assert.deepStrictEqual(batches[2][3].updateOne.filter, { _id: batches[2][1].updateOne.filter._id, active: true })
})

test('first clear protects later inserts and subsequent clears keep return times', () => {
  const insert = { pointKey: 1, doc: { pointKey: 1 } }
  const clear = { pointKey: 1, deactivate: true, now: t0 }
  const later = { ...clear, now: new Date(+t0 + 1000) }
  const batch = alarmBatch([insert, clear, insert, insert, later, clear, { ...insert, ...later }])
  assert.strictEqual(batch.length, 7)
  const id = i => batch[i].updateOne.filter._id
  assert.deepStrictEqual(batch[1].updateMany.filter._id, { $nin: [id(2), id(3), id(6)] })
  for (const i of [4, 5]) {
    assert.deepStrictEqual(batch[i].updateOne, {
      filter: { _id: id(i - 2), active: true },
      update: { $set: { active: false, timeTagNormal: later.now } },
    })
  }
})

test('hot point batches yield after 64 changes and drain every occurrence', async () => {
  const sizes = []
  const writer = new AlarmWriter(() => ({
    async bulkWrite(batch) { sizes.push(batch.length) },
  }))
  // The first write starts immediately, leaving 130 changes queued.
  for (let i = 0; i < 131; i++) writer.write(1, true, { active: true }, t0)
  await writer.flushing
  assert.deepStrictEqual(sizes, [2, 128, 128, 4])
})
