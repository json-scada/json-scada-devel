'use strict'

/*
 * Alarm list (alarmsData collection): one document per alarm occurrence.
 * {json:scada} - Copyright (c) 2020-2026 - Ricardo L. Olsen
 *
 * Port of ../cs_data_processor-go/alarmlist.go: change both together and
 * keep alarmlist.test.js and alarmlist_test.go with the same expected values.
 * Contract in docs/schema.md (alarmsData).
 *
 * An alarm is "active" while its condition lasts (analog out of the range
 * that raised it, digital in its alarm state) and "unacknowledged" (ack 0)
 * until an operator acknowledges it; server_realtime_auth acknowledges.
 * A new condition of a point (range or state change) makes its earlier
 * active alarms inactive, then the new alarm (if any) is inserted, in this
 * order, through one ordered queue so the alarms of a point never swap.
 */

const { Double, ObjectId } = require('mongodb')
const { setTimeout: sleep } = require('node:timers/promises')
const Queue = require('queue-fifo')
const { idKey } = require('./rtcoalesce')
const { M, Counter } = require('./metrics')
const Log = require('./simple-logger')

const MaxPending = 20000 // alarm writes waiting for the database

// A digital alarm is active while the value is in the alarm state
// (alarmState 0 or 1); other alarm states alarm on any change, never active.
function digitalAlarmActive(alarmState, value) {
  if (alarmState === 0 || alarmState === 1) return value === alarmState
  return false
}

// the alarm text of a digital point: its event text, else the value text
function digitalAlarmText(fd, value, valueString) {
  const t = value !== 0 ? fd?.eventTextTrue : fd?.eventTextFalse
  return typeof t === 'string' && t.trim() !== '' ? t : valueString
}

// alarmsData document of a new alarm
function alarmDocument(fd, a) {
  const doc = {
    tag: fd.tag,
    pointKey: fd._id,
    group1: fd.group1,
    group2: fd.group2,
    description: fd.description,
    type: fd.type,
    priority: fd.priority,
    value: new Double(a.value),
    valueString: a.valueString,
    alarmText: a.alarmText,
    timeTag: a.timeTag,
    timeTagAtSource: a.timeTagAtSource ?? null,
    timeTagAtSourceOk: a.timeTagAtSourceOk ?? null,
    active: a.active,
    ack: 0,
    timeTagAck: null,
    ackUser: null,
    timeTagNormal: a.active ? null : a.timeTag,
  }
  if (fd.type === 'analog') doc.alarmRange = new Double(a.alarmRange)
  return doc
}

// Only the first clear per point needs to search pre-existing alarms.
// Exclude every later insert from that search, even after a lost reply.
// Subsequent clears only target IDs inserted since the preceding clear.
function alarmBatch(changes) {
  const points = new Map()
  const batch = []
  for (const { pointKey, deactivate, doc, now } of changes) {
    const key = idKey(pointKey)
    let point = points.get(key)
    if (deactivate) {
      const update = { $set: { active: false, timeTagNormal: now } }
      if (!point) {
        const filter = { pointKey, active: true }
        point = { filter, ids: [], cleared: 0 }
        points.set(key, point)
        batch.push({ updateMany: { filter, update } })
      } else {
        while (point.cleared < point.ids.length) {
          const filter = { _id: point.ids[point.cleared++], active: true }
          batch.push({ updateOne: { filter, update } })
        }
      }
    }
    if (doc) {
      const id = new ObjectId()
      if (point) point.ids.push(id)
      batch.push({
        updateOne: { filter: { _id: id }, update: { $setOnInsert: doc }, upsert: true },
      })
    }
  }
  for (const { filter, ids } of points.values()) {
    if (ids.length) filter._id = ids.length === 1 ? { $ne: ids[0] } : { $nin: ids }
  }
  return batch
}

function alarmOps(pointKey, deactivate, doc, now) {
  return alarmBatch([{ pointKey, deactivate, doc, now }])
}

// One ordered writer. Readers wait for space before admitting more changes.
class AlarmWriter {
  constructor(getCollection, maxPending = MaxPending) {
    this.getCollection = getCollection
    this.maxPending = maxPending
    this.queue = new Queue()
    this.flushing = null
    this.space = null
  }

  get pending() {
    return this.queue.size()
  }

  write(pointKey, deactivate, doc, now) {
    if (!deactivate && !doc) return
    this.queue.enqueue({ pointKey, deactivate, doc, now })
    if (this.pending >= this.maxPending && !this.space)
      this.space = new Promise((resolve) => { this.resume = resolve })
    if (!this.flushing) this.flushing = this.flush()
  }

  async flush() {
    while (this.pending) {
      const changes = []
      // Limit consecutive work on a hot point so telemetry gets frequent turns.
      const counts = new Map()
      while (this.pending && changes.length < 500) {
        const change = this.queue.dequeue()
        changes.push(change)
        const key = idKey(change.pointKey)
        const count = (counts.get(key) || 0) + 1
        if (count === 64) break
        counts.set(key, count)
      }
      const batch = alarmBatch(changes)
      if (this.space && this.pending < this.maxPending) {
        this.resume()
        this.space = this.resume = null
      }
      for (let delay = 100; ; delay = Math.min(delay * 2, 5000)) {
        try {
          const coll = this.getCollection()
          if (!coll) throw new Error('database disconnected')
          const options = { ordered: true }
          if (coll.writeConcern?.w === 0) options.writeConcern = { w: 1 }
          await coll.bulkWrite(batch, options)
          break
        } catch (err) {
          M.inc(Counter.Errors)
          Log.log('Alarm list - retrying ' + changes.length + ' changes in ' + delay + 'ms: ' + err, Log.levelMin)
          await sleep(delay)
        }
      }
    }
    this.flushing = null
  }
}

module.exports = {
  digitalAlarmActive,
  digitalAlarmText,
  alarmDocument,
  alarmOps,
  alarmBatch,
  AlarmWriter,
}
