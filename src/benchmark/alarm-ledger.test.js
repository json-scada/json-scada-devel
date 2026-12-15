'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { expected, compare } = require('./alarm-ledger')

const sample = (at, value, invalid = false) => ({
  timeTagAtSource: new Date(at),
  valueAtSource: value,
  invalidAtSource: invalid,
  timeTagAtSourceOk: true,
})

test('legacy off edges and invalid samples remain distinct from shadow obligations', () => {
  const result = expected(
    [sample(10, 0), sample(11, 1, true), sample(12, 0), sample(13, 1)],
    'contact',
  )
  assert.deepEqual(result.alarms, [
    ['insert', 10, 1, 'ON', true, 0, 1],
    ['clear', 10, false],
    ['insert', 11, 0, 'OFF', false, 0, 1],
    ['insert', 12, 1, 'ON', true, 0, 1],
    ['clear', 12, false],
    ['insert', 13, 0, 'OFF', false, 0, 1],
  ])
  assert.deepEqual(result.soe, [
    [10, 'ON', false, 1],
    [11, 'OFF', true, 1],
    [12, 'ON', false, 1],
    [13, 'OFF', false, 1],
  ])
  assert.deepEqual(result.decisions, [
    [1, 1, 'raise', 'contact/1/1', 1, 3, 1, 1, 1, 'contact', 2],
    [2, 2, 'invalid', 'contact/1/1', 0, 3, 1, 1, 2, 'contact', 2],
    [3, 3, 'valid', 'contact/1/1', 1, 3, 1, 1, 3, 'contact', 2],
    [4, 4, 'return', 'contact/1/1', 0, 3, 1, 1, 4, 'contact', 2],
  ])
  assert.deepEqual(result.occurrences, [['contact/1/1', 1, 4, false, false]])
})

test('ledger detects lost pairs, duplicate tails, order changes and wrong identities', () => {
  const want = expected(
    [sample(1, 0), sample(2, 1), sample(3, 0), sample(4, 1)],
    'id',
  )
  const got = structuredClone(want)
  assert.deepEqual(compare(want, got), {})
  got.input.splice(1, 2)
  got.soe.push(got.soe.at(-1))
  got.alarms.reverse()
  got.occurrences[0][0] = 'wrong'
  got.decisions[1][2] = 'raise'
  got.captured[0][1]++
  const diff = compare(want, got)
  assert.deepEqual(Object.keys(diff), Object.keys(want))
  assert.equal(diff.soe.first.ordinal, 5)
  assert.equal(diff.input.first.ordinal, 2)
  assert.equal(diff.alarms.expectedLength, diff.alarms.actualLength)
  assert.equal(diff.decisions.count, 1)
})

test('queue checks input and both legacy outputs without inventing a shadow stream', () => {
  assert.deepEqual(Object.keys(expected([sample(1, 0)])), [
    'input',
    'soe',
    'alarms',
  ])
})

test('one invalid ON per eight edges suppresses only that shadow demand', () => {
  const samples = Array.from({ length: 8 }, (_, i) =>
    sample(100 + i, i % 2, i === 4),
  )
  const result = expected(samples, 'rule')
  assert.deepEqual(result.captured[4], [5, 1, 104, 0, true, true, 1, true])
  assert.deepEqual(result.decisions.slice(4, 6), [
    [5, 5, 'invalid', '', 1, 0, 1, 1, 5, '', 0],
    [6, 6, 'valid', '', 0, 0, 1, 1, 6, '', 0],
  ])
  assert.deepEqual(result.occurrences, [
    ['rule/1/1', 1, 2, false, false],
    ['rule/1/3', 3, 4, false, false],
    ['rule/1/7', 7, 8, false, false],
  ])
  assert.equal(result.alarms.length, 12)
  assert.equal(result.soe.length, 8)
  const got = structuredClone(result)
  got.decisions[6][5]++
  assert.equal(compare(result, got).decisions.first.ordinal, 7)
})
