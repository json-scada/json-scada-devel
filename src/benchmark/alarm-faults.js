'use strict'

// K3. Crash or pause the fault build of the shadow engine at each pipeline
// boundary. Recovery must reproduce the K2 oracle exactly: no duplicate
// effects, no silent gaps, no acknowledgement and no lost obligation.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync, execFileSync } = require('node:child_process')
const { setTimeout: sleep } = require('node:timers/promises')
const { expected, compare } = require('./alarm-ledger')

const CRASH = 86 // exit status of an injected crash, see fault.go

async function wait(label, check, ms = 30000) {
  const deadline = performance.now() + ms
  for (;;) {
    const result = await check()
    if (result) return result
    if (performance.now() > deadline)
      throw Error('Timeout waiting for ' + label)
    await sleep(100)
  }
}

async function journal(store) {
  const rows = (name, field) =>
    store
      .collection(name)
      .find()
      .sort({ [field]: 1 })
      .toArray()
  return {
    captured: (await rows('inputs', 'sequence')).map((r) => [
      r.sequence,
      r.point,
      +r.raw.timeTagAtSource,
      r.raw.valueAtSource,
      r.raw.invalidAtSource,
      r.raw.timeTagAtSourceOk,
      r.sample.value,
      r.sample.invalid,
    ]),
    decisions: (await rows('decisions', '_id')).map((r) => [
      r._id,
      r.sequence,
      r.kind,
      r.occurrence,
      r.value,
      r.rule.revision,
      r.point,
      r.generation,
      r.qualifier,
      r.rule.id,
      r.rule.policy,
    ]),
    occurrences: (await rows('occurrences', 'raised.sequence')).map((r) => [
      r._id,
      r.raised.sequence,
      r.returned?.sequence ?? null,
      r.active,
      r.acknowledged,
    ]),
  }
}

async function exercise(lab, lang, report) {
  const db = lab.primary.client.db('faults_' + lang)
  await lab.seed(db)
  const { cwd, manifest, proc, stats } = await lab.processor(
    lab.primary,
    db,
    lang,
    'faults-' + lang,
  )
  const store = lab.sink.client.db('alarmShadow', {
    writeConcern: { w: 'majority' },
  })
  const rule = lab.definitionId
  const release = path.join(cwd, 'release')
  let serial = 0
  const shadows = new Set()
  const start = (fault, file = manifest) => {
    const child = lab.launch(
      `fault-${lang}-${++serial}`,
      lab.shadowBin,
      [file],
      cwd,
      {
        SHADOW_SOURCE_URI: lab.uri(lab.replica.p),
        SHADOW_STORE_URI: lab.uri(lab.sink.p),
        ...(fault && { SHADOW_FAULT: fault, SHADOW_FAULT_RELEASE: release }),
      },
    )
    shadows.add(child)
    return child
  }
  const ready = (child, ms) =>
    wait(
      'shadow ready',
      async () => {
        if (child.read().includes('shadow ready')) return true
        child.check()
      },
      ms,
    )
  const checkpoint = () =>
    store
      .collection('checkpoint')
      .findOne({ _id: 'shadow' }, { readConcern: { level: 'snapshot' } })
  const caughtUp = (child, inputs) =>
    wait('projection', async () => {
      child.check()
      const c = await checkpoint()
      return c?.inputs === inputs && c.delivered === c.engine.serial && c
    })
  const exited = async (child) => {
    await wait('shadow exit', async () => !lab.children.has(child))
    return child.done
  }
  const diagnostics = () => {
    const r = spawnSync(lab.shadowBin, ['--diagnostics', 'evidence'], {
      env: { SHADOW_STORE_URI: lab.uri(lab.sink.p) },
      encoding: 'utf8',
      timeout: 8000,
    })
    return JSON.parse(r.stdout)
  }
  // Majority time on the reader drives quiet deadlines. Advance it with a
  // write outside the enrolled point, never with host time.
  const passMajority = async (ms) => {
    await wait(
      'majority after deadline',
      async () => {
        await db
          .collection('realtimeData')
          .updateOne({ _id: 2 }, { $set: { k3Heartbeat: new Date() } })
        const h = await lab.replica.admin.command({ hello: 1 })
        return h.lastWrite.majorityOpTime.ts.getHighBits() * 1000 >= ms
      },
      20000,
    )
  }
  const verify = async (samples, row) => {
    const want = expected(samples, rule)
    const got = await journal(store)
    row.mismatches = compare(
      {
        captured: want.captured,
        decisions: want.decisions,
        occurrences: want.occurrences,
      },
      got,
    )
    row.inputs = got.captured.length
    row.decisions = got.decisions.length
    row.occurrences = got.occurrences.length
    assert.deepEqual(row.mismatches, {})
    assert.ok(got.occurrences.every((o) => o[4] === false))
  }
  // Commit eight inputs cleanly, stop, then run the faulted leader.
  const prefix = async (samples) => {
    const clean = start()
    await ready(clean)
    await lab.feed(db, false, samples.slice(0, 8))
    await caughtUp(clean, 8)
    await clean.stop()
  }

  // A crash at one boundary. Only the durable cursor may survive it.
  async function crash(point, row) {
    const samples = lab.trace(16)
    await prefix(samples)
    const faulty = start(point + '@1')
    await ready(faulty)
    await lab.feed(db, false, samples.slice(8))
    row.exit = await exited(faulty)
    assert.equal(row.exit, CRASH, faulty.read().slice(-600))
    assert.match(faulty.read(), new RegExp('fault injected at ' + point))
    const c = await checkpoint()
    row.afterCrash = {
      inputs: c.inputs,
      serial: c.engine.serial,
      delivered: c.delivered,
    }
    if (point === 'publish') {
      // At least one batch is durable and the projection is visibly behind.
      assert.ok(c.inputs > 8)
      assert.ok(c.delivered < c.engine.serial)
      row.diagnostics = diagnostics().reason
      assert.equal(row.diagnostics, 'PENDING_DELIVERY')
    } else {
      // Nothing from the lost batch is visible.
      assert.equal(c.inputs, 8)
      assert.equal(c.delivered, c.engine.serial)
      assert.equal(await store.collection('inputs').countDocuments(), 8)
    }
    // An open journal transaction holds the checkpoint until MongoDB aborts
    // it. The successor waits for that abort instead of overtaking it.
    const begin = performance.now()
    const next = start()
    await ready(next, 90000)
    row.recoveryMs = Math.round(performance.now() - begin)
    await caughtUp(next, 16)
    await next.stop()
    await verify(samples, row)
    // SIGKILL leaves the checkpoint running and fresh, as after a crash.
    row.final = diagnostics().reason
    assert.equal(row.final, 'OK')
  }

  // A successor acquires while the old leader is held at a boundary. The
  // old leader resumes against a fenced checkpoint and must write nothing.
  async function handover(point, row) {
    const samples = lab.trace(16)
    await prefix(samples)
    fs.rmSync(release, { force: true })
    const old = start(point + '@1:pause')
    await ready(old)
    await lab.feed(db, false, samples.slice(8))
    await wait('paused leader', async () => {
      old.check()
      return old.read().includes('fault paused at ' + point)
    })
    const before = await checkpoint()
    row.pausedAt = { inputs: before.inputs, epoch: before.epoch }
    const successor = start()
    await ready(successor)
    const c = await caughtUp(successor, 16)
    assert.equal(c.epoch, before.epoch + 1)
    const journalBefore = await journal(store)
    fs.writeFileSync(release, '')
    row.exit = await exited(old)
    assert.notEqual(row.exit, 0)
    assert.notEqual(row.exit, CRASH)
    assert.match(old.read(), /fault released at/)
    assert.match(old.read(), /superseded/)
    // The successor keeps running and the store is unchanged by the old leader.
    await sleep(1500)
    successor.check()
    assert.deepEqual(await journal(store), journalBefore)
    row.final = diagnostics().reason
    assert.equal(row.final, 'OK')
    await successor.stop()
    await verify(samples, row)
  }

  // A delayed qualification survives a crash while pending and a crash at
  // maturity. It fires once, at its event-time deadline.
  async function timer(row) {
    const delayed = path.join(cwd, 'manifest-timer.json')
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    m.bindings[0].onMS = 5000
    m.bindings[0].offMS = 5000
    fs.writeFileSync(delayed, JSON.stringify(m))
    const samples = lab.trace(2) // alarm, then normal
    const first = start(null, delayed)
    await ready(first)
    await lab.feed(db, false, samples.slice(0, 1))
    const pending = await wait('pending deadline', async () => {
      const c = await checkpoint()
      return c?.inputs === 1 && c.engine.points['1']?.due > 0 && c
    })
    const due = pending.engine.points['1'].due
    assert.equal(pending.engine.serial, 0)
    await first.stop() // lost process, pending obligation in the checkpoint
    await passMajority(due)
    const faulty = start('timer@1', delayed)
    row.exit = await exited(faulty)
    assert.equal(row.exit, CRASH, faulty.read().slice(-600))
    const held = await checkpoint()
    assert.equal(held.engine.serial, 0)
    assert.equal(held.engine.points['1'].due, due)
    const next = start(null, delayed)
    await ready(next)
    await wait('matured raise', async () => {
      const c = await checkpoint()
      return c.engine.serial === 1 && c.delivered === 1
    })
    await lab.feed(db, false, samples.slice(1))
    const returning = await wait('pending return', async () => {
      const c = await checkpoint()
      return c.inputs === 2 && c.engine.points['1'].due > 0 && c
    })
    const due2 = returning.engine.points['1'].due
    await passMajority(due2)
    await wait('matured return', async () => {
      next.check()
      const c = await checkpoint()
      return c.engine.serial === 2 && c.delivered === 2
    })
    await next.stop()
    const got = await journal(store)
    const id = rule + '/1/1'
    const raw = await store.collection('decisions').find().toArray()
    row.decisions = raw.map((d) => [
      d._id,
      d.kind,
      d.at - (d._id === 1 ? due : due2),
    ])
    assert.deepEqual(
      got.decisions.map((d) => d.slice(0, 4)),
      [
        [1, 1, 'raise', id],
        [2, 2, 'return', id],
      ],
    )
    assert.deepEqual(
      raw.map((d) => d.at),
      [due, due2],
    )
    assert.deepEqual(got.occurrences, [[id, 1, 2, false, false]])
    row.mismatches = {}
  }

  // Restore conflicting journal and checkpoint boundaries with no writer
  // running. Only leadership and failed-attempt metadata may change.
  async function inconsistentRestore(row) {
    const samples = lab.trace(8)
    await prefix(samples)
    const original = await checkpoint()
    const serial = original.engine.serial
    assert.ok(serial > 0)
    const decisions = store.collection('decisions')
    const setCursor = (delivered, end = serial) =>
      store.collection('checkpoint').updateOne(
        { _id: 'shadow' },
        { $set: { delivered, 'engine.serial': end } },
      )
    const evidence = () =>
      Promise.all(
        ['inputs', 'decisions', 'occurrences'].map((name) =>
          store.collection(name).find().sort({ _id: 1 }).toArray(),
        ),
      )
    row.refused = []
    const refuse = async (name, reason = 'JOURNAL_GAP') => {
      const before = await checkpoint()
      const contents = await evidence()
      assert.equal(diagnostics().reason, reason)
      const child = start()
      assert.equal(await exited(child), 1)
      assert.match(child.read(), /journal inconsistent with checkpoint/)
      assert.doesNotMatch(child.read(), /shadow ready/)
      const after = await checkpoint()
      for (const key of ['version', 'delivered', 'engine', 'token', 'inputs'])
        assert.deepEqual(after[key], before[key], key)
      assert.equal(after.deliveryfailures, before.deliveryfailures + 1)
      assert.equal(after.running, false)
      assert.deepEqual(await evidence(), contents)
      row.refused.push(name)
    }
    const extra = {
      ...(await decisions.findOne({ _id: serial })),
      _id: serial + 1,
      kind: 'raise',
      occurrence: 'outside-checkpoint',
      at: Date.now(),
    }
    await decisions.insertOne(extra)
    await refuse('drained with extra decision')
    await store.collection('occurrences').deleteMany({})
    await setCursor(0)
    await refuse('pending with extra decision')
    await decisions.deleteOne({ _id: extra._id })
    await setCursor(-1)
    await refuse('negative delivery')
    await setCursor(serial + 1)
    await refuse('delivery beyond commit')
    await setCursor(0, serial + 1)
    await refuse('missing tail')
    // The bounded diagnostic checks the head and high-water mark. Startup
    // must also catch a hole beyond the first full batch before writing.
    await decisions.insertMany(
      Array.from({ length: 258 }, (_, i) => ({
        ...extra,
        _id: serial + i + 1,
        occurrence: 'restore-' + i,
      })).filter((d) => d._id !== serial + 257),
    )
    await setCursor(0, serial + 258)
    await refuse('late hole', 'STOPPED')
    await decisions.deleteMany({ _id: { $gt: serial } })
    await setCursor(0)
    const next = start()
    await ready(next)
    await caughtUp(next, samples.length)
    await next.stop()
    await verify(samples, row)
    assert.equal(diagnostics().reason, 'OK')
  }

  const scenarios = [
    ['inconsistent-restore', inconsistentRestore],
    ['capture', (row) => crash('capture', row)],
    ['commit', (row) => crash('commit', row)],
    ['journal', (row) => crash('journal', row)],
    ['publish', (row) => crash('publish', row)],
    ['handover-commit', (row) => handover('commit', row)],
    ['handover-publish', (row) => handover('publish', row)],
    ['timer', timer],
  ]
  for (const [name, fn] of scenarios) {
    await store.dropDatabase()
    const row = { lang, scenario: name, passed: false }
    report.runs.push(row)
    try {
      await fn(row)
      row.passed = true
    } catch (err) {
      row.error = err.message
    }
    // A surviving stale leader must not leak into the next scenario.
    await Promise.allSettled([...shadows].map((c) => c.stop()))
    shadows.clear()
    console.log(lang, name, row.passed, row.error || '')
    // K1 replay trace: the scenario order and outcome only.
    if (process.env.ALARM_TEST_TRACE)
      fs.appendFileSync(
        process.env.ALARM_TEST_TRACE,
        JSON.stringify({
          processor: lang,
          phase: 'fault ' + name,
          passed: row.passed,
        }) + '\n',
      )
    fs.writeFileSync(
      path.join(lab.work, 'faults.json'),
      JSON.stringify(report, null, 2) + '\n',
    )
  }
  // The processor never sees the shadow reader. Its counters stay clean.
  const m = await stats()
  report.processors[lang] = {
    processed: m.counters.changesProcessed,
    errors: m.counters.errors,
    dropped: m.counters.droppedOnBackpressure,
  }
  assert.equal(m.counters.errors, 0)
  assert.equal(m.counters.droppedOnBackpressure, 0)
  await proc.stop()
}

async function run(lab) {
  // Abort an orphaned journal transaction within seconds on this disposable
  // evidence replica set. The default is 60 seconds.
  await lab.sink.admin.command({
    setParameter: 1,
    transactionLifetimeLimitSeconds: 5,
  })
  const report = {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: __dirname,
      encoding: 'utf8',
    }).trim(),
    dirty: Boolean(
      execFileSync('git', ['status', '--porcelain'], {
        cwd: __dirname,
        encoding: 'utf8',
      }).trim(),
    ),
    date: new Date(),
    build: 'alarm-management-go -tags shadowfault',
    node: process.version,
    go: execFileSync('go', ['version'], { encoding: 'utf8' }).trim(),
    mongo: (await lab.primary.admin.command({ buildInfo: 1 })).version,
    transactionLifetimeLimitSeconds: 5,
    runs: [],
    processors: {},
  }
  for (const lang of ['go', 'node']) await exercise(lab, lang, report)
  fs.writeFileSync(
    path.join(lab.work, 'faults.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  if (!report.runs.every((r) => r.passed))
    throw Error('fault injection check failed')
}
module.exports = { run }
