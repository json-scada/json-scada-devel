'use strict'

// H6 fixture only. The operator gateway stays managed throughout. The writer
// field fences the two simulated producers of already-qualified transitions.
const { isDeepStrictEqual } = require('node:util')
const { fixtureCompatible } = require('./alarm-writers')
const { inspect, outstanding } = require('./transfer-review')
const positive = (n) => Number.isSafeInteger(n) && n > 0
function guard(ok, code = 'INVALID_TRANSFER') {
  if (!ok) throw new Error(code)
}

function fixture(db) {
  const hosts = db.client.options.hosts
  guard(
    process.env.NODE_TEST_CONTEXT &&
      db.databaseName === 'alarm_test' &&
      db.client.options.directConnection &&
      hosts.length === 1 &&
      hosts[0].host === '127.0.0.1',
    'LAB_ONLY'
  )
  const owners = db.collection('managedAlarmOwners')
  const occurrences = db.collection('managedAlarmOccurrences')
  const controls = db.collection('managedAlarmControls')
  const actions = db.collection('managedAlarmActions')

  // Every participating write locks the same point by replacing its
  // sequenced owner in a majority transaction, including buffer admission.
  async function run(token, op, event) {
    const { point, group1, generation, epoch, writer } = token
    guard(
      positive(point) &&
        positive(generation) &&
        positive(epoch) &&
        typeof group1 === 'string' &&
        group1 &&
        typeof writer === 'string' &&
        writer
    )
    const scope = { _id: point, group1, generation, mode: 'managed' }
    return db.client.withSession((session) =>
      session.withTransaction(
        async () => {
          const opts = { session, maxTimeMS: 3000 }
          const o = await owners.findOne(scope, opts)
          guard(o, 'STALE_OWNER')
          const plan = o.cutover
          guard(
            plan &&
              plan.approved === true &&
              typeof plan.id === 'string' &&
              /^[a-f0-9]{24}$/.test(plan.id) &&
              plan.id === token.id &&
              typeof plan.from === 'string' &&
              plan.from &&
              typeof plan.capture === 'string' &&
              plan.capture &&
              plan.capture !== plan.from &&
              plan.capture !== plan.to &&
              plan.from !== plan.to &&
              typeof plan.to === 'string' &&
              plan.to &&
              positive(plan.epoch) &&
              positive(plan.epoch + 1),
            'NOT_APPROVED'
          )
          const reviewed = op === 'checkpoint' || op === 'commit'
          const step =
            op === 'checkpoint' ? 'begin'
            : op === 'commit' ? 'finish'
            : op
          if (reviewed || op === 'preview' || op === 'reconcile')
            guard(
              (plan.from === 'legacy' && plan.to === 'engine') ||
                (plan.from === 'engine' && plan.to === 'legacy'),
              'UNKNOWN_WRITER'
            )
          if (plan.to === 'legacy' && (step === 'begin' || step === 'finish'))
            guard(reviewed, 'REVIEW_REQUIRED')
          const keyFor = (name) =>
            ['transfer', point, generation, plan.id, name].join('/')
          const key = keyFor(step)
          const capture =
            op === 'buffer' &&
            writer === plan.capture &&
            writer !== plan.from &&
            writer !== plan.to
          const old = (writer === plan.from || capture) && epoch === plan.epoch
          if (op === 'buffer') guard(capture, 'FENCED')
          const producer = capture ? plan.from : writer
          if (step === 'begin' || step === 'finish') {
            guard(old, 'STALE_OWNER')
            const receipt = await actions.findOne(
              { _id: key, group1, point, generation, epoch },
              opts
            )
            if (receipt) {
              if (reviewed)
                guard(
                  isDeepStrictEqual(receipt.review, event),
                  'REVIEW_CONFLICT'
                )
              return receipt.result
            }
          }
          guard(
            o.epoch === epoch &&
              o.writer === producer &&
              (old || (epoch === plan.epoch + 1 && writer === plan.to)),
            'STALE_OWNER'
          )
          guard(!o.drift?.length, 'CONFIG_DRIFT')
          const queue = (o.queue ??= [])
          const timers = (o.timers ??= [])
          guard(
            Number.isSafeInteger(o.applied) &&
              o.applied >= 0 &&
              Array.isArray(queue) &&
              queue.length <= 100 &&
              Array.isArray(timers) &&
              timers.length <= 100
          )
          // Keep the admission watermark separate from queue length so losing
          // the last buffered item cannot silently move the cutover boundary.
          guard(
            Number.isSafeInteger(o.accepted) &&
              o.accepted === o.applied + queue.length,
            'INPUT_GAP'
          )
          const transferring = !!o.transfer
          if (transferring)
            guard(
              old &&
                isDeepStrictEqual(o.transfer.plan, plan) &&
                o.transfer.boundary === o.applied,
              'STALE_OWNER'
            )
          guard(
            fixtureCompatible(plan, o.writerInventory),
            'INCOMPATIBLE_WRITER'
          )
          if (op === 'reconcile') {
            guard(
              !transferring && writer === plan.to && epoch === plan.epoch + 1,
              'STALE_OWNER'
            )
            const receipt = await actions.findOne(
              {
                _id: keyFor('finish'),
                point,
                group1,
                generation,
                epoch: plan.epoch,
              },
              opts
            )
            guard(receipt?.result.after, 'NO_RECEIPT')
            const current = await inspect(db, o, opts)
            return {
              current,
              receipt: receipt.result,
              matches:
                current.digest === receipt.result.after.digest &&
                !current.blockers.length,
            }
          }
          let before
          if (op === 'preview' || reviewed) {
            guard(old && !capture, 'STALE_OWNER')
            before = await inspect(db, o, opts)
            if (op === 'preview')
              return { ...before, next: transferring ? 'finish' : 'checkpoint' }
            if (reviewed)
              guard(event?.digest === before.digest, 'STALE_PREVIEW')
            guard(!before.blockers.length, 'UNREPRESENTABLE')
          }
          const rowScope = {
            group1,
            'raised.point': point,
            'raised.generation': generation,
          }
          function verify(r, expected) {
            const raised = r?.raised
            guard(
              raised &&
                r.group1 === group1 &&
                raised.point === point &&
                raised.generation === generation &&
                positive(r.version) &&
                r.epoch === expected &&
                positive(raised.qualifier) &&
                typeof raised.rule?.id === 'string' &&
                /^[a-f0-9]{24}$/.test(raised.rule.id) &&
                raised.occurrence === r._id &&
                r._id ===
                  [raised.rule.id, generation, raised.qualifier].join('/') &&
                typeof r.active === 'boolean' &&
                typeof r.acknowledged === 'boolean',
              'AMBIGUOUS_ROW'
            )
          }
          async function apply(e) {
            guard(e.offset === o.applied + 1, 'INPUT_GAP')
            if (e.kind === 'raise') {
              verify(e.row, o.epoch)
              guard(e.row.active && !e.row.acknowledged && e.row.version === 1)
              // Impaired definitions use H4's pending/quality path exclusively.
              guard(
                !(await controls.findOne({ _id: e.row.raised.rule.id }, opts)),
                'CONTROLLED_DEFINITION'
              )
              await occurrences.insertOne(
                { ...e.row, audioEpoch: o.epoch },
                opts
              )
            } else {
              guard(
                ['schedule', 'return', 'expire'].includes(e.kind) &&
                  typeof e.id === 'string' &&
                  e.at instanceof Date &&
                  Number.isFinite(+e.at)
              )
              const row = await occurrences.findOne(
                { ...rowScope, _id: e.id, epoch: o.epoch, active: true },
                opts
              )
              verify(row, o.epoch)
              const i = timers.findIndex((t) => t.id === e.id)
              if (e.kind === 'schedule') {
                guard(i < 0 && timers.length < 100)
                timers.push({ id: e.id, due: e.at, offset: e.offset })
              } else {
                if (e.kind === 'expire')
                  guard(
                    i >= 0 &&
                      e.timer === timers[i].offset &&
                      e.at >= timers[i].due,
                    'STALE_TIMER'
                  )
                if (i >= 0) timers.splice(i, 1)
                const write = await occurrences.updateOne(
                  { _id: e.id, epoch: o.epoch, version: row.version },
                  {
                    $set: { active: false, returnedAt: e.at },
                    $inc: { version: 1 },
                  },
                  opts
                )
                guard(write.matchedCount === 1, 'STALE_OWNER')
              }
            }
            o.applied = e.offset
          }
          async function drain() {
            for (const entry of queue) await apply(entry)
            o.queue = []
          }
          const result = { point, epoch, sequence: ++o.sequence }
          guard(positive(result.sequence))
          let auditKey = key
          switch (step) {
            case 'enqueue':
            case 'buffer': {
              guard((op === 'buffer') === transferring, 'FENCED')
              guard(
                event &&
                  positive(event.offset) &&
                  ['raise', 'schedule', 'return', 'expire'].includes(event.kind)
              )
              auditKey = ['input', point, generation, event.offset].join('/')
              const previous = await actions.findOne({ _id: auditKey }, opts)
              if (previous) {
                guard(
                  previous.epoch === epoch &&
                    previous.action === op &&
                    isDeepStrictEqual(previous.event, event),
                  'INPUT_CONFLICT'
                )
                return previous.result
              }
              guard(queue.length < 100, 'QUEUE_FULL')
              guard(event.offset === o.applied + queue.length + 1, 'INPUT_GAP')
              if (event.kind === 'raise') {
                verify(event.row, transferring ? epoch + 1 : epoch)
                guard(
                  event.row.active &&
                    !event.row.acknowledged &&
                    event.row.version === 1
                )
                guard(
                  !(await controls.findOne(
                    { _id: event.row.raised.rule.id },
                    opts
                  )),
                  'CONTROLLED_DEFINITION'
                )
              } else
                guard(
                  typeof event.id === 'string' &&
                    event.at instanceof Date &&
                    Number.isFinite(+event.at)
                )
              o.accepted = event.offset
              queue.push(event)
              result.offset = event.offset
              break
            }
            case 'flush':
              guard(!transferring, 'FENCED')
              await drain()
              auditKey += '/' + o.sequence
              break
            case 'begin':
              guard(old && !transferring, 'FENCED')
              await drain()
              o.transfer = { plan, boundary: o.applied, reviewed }
              result.boundary = o.applied
              break
            case 'finish': {
              guard(transferring, 'NO_BARRIER')
              guard(!!o.transfer.reviewed === reviewed, 'REVIEW_REQUIRED')
              const open = await occurrences
                .find(
                  {
                    'raised.point': point,
                    $or: outstanding,
                  },
                  opts
                )
                .limit(101)
                .toArray()
              const bindings = await controls
                .find({ point }, opts)
                .limit(101)
                .toArray()
              guard(
                open.length <= 100 && bindings.length <= 100,
                'TRANSFER_LIMIT'
              )
              guard(
                new Set(timers.map((t) => t.id)).size === timers.length,
                'STALE_TIMER'
              )
              for (const timer of timers)
                guard(
                  timer.due instanceof Date &&
                    Number.isFinite(+timer.due) &&
                    positive(timer.offset) &&
                    timer.offset <= o.applied &&
                    open.some((r) => r.active && r._id === timer.id),
                  'STALE_TIMER'
                )
              for (const row of open) {
                verify(row, epoch)
                const moved = await occurrences.updateOne(
                  { _id: row._id, epoch },
                  {
                    $set: {
                      epoch: epoch + 1,
                      audioEpoch: row.audioEpoch ?? epoch,
                    },
                  },
                  opts
                )
                guard(moved.matchedCount === 1, 'STALE_OWNER')
              }
              for (const c of bindings) {
                guard(
                  c.group1 === group1 &&
                    c.epoch === epoch &&
                    c.generation === generation &&
                    positive(c.version),
                  'STALE_OWNER'
                )
                if (c.pending) {
                  verify(c.pending, epoch)
                  guard(
                    c.pending.raised.rule.id === c._id &&
                      c.pending.raised.rule.revision === c.revision,
                    'AMBIGUOUS_ROW'
                  )
                  c.pending.epoch++
                }
                c.epoch++
                c.version++
                const moved = await controls.replaceOne(
                  { _id: c._id, epoch },
                  c,
                  opts
                )
                guard(moved.matchedCount === 1, 'STALE_OWNER')
              }
              result.boundary = o.transfer.boundary
              result.open = open.length
              result.controls = bindings.length
              result.replayed = queue.length
              o.writer = plan.to
              o.epoch++
              delete o.transfer
              await drain()
              break
            }
            default:
              throw new Error('INVALID_TRANSFER')
          }
          Object.assign(result, {
            applied: o.applied,
            writer: o.writer,
            currentEpoch: o.epoch,
            timers: timers.length,
          })
          if (reviewed) {
            const after = await inspect(db, o, opts, step === 'begin')
            guard(
              o.applied === o.accepted && !after.blockers.length,
              'RECONCILIATION_FAILED'
            )
            Object.assign(result, { before, after, review: event })
          }
          const saved = await owners.replaceOne(
            { ...scope, epoch, writer: producer, sequence: o.sequence - 1 },
            o,
            opts
          )
          guard(saved.matchedCount === 1, 'STALE_OWNER')
          await actions.insertOne(
            {
              _id: auditKey,
              action: step,
              point,
              group1,
              generation,
              epoch,
              writer,
              plan: plan.id,
              sequence: o.sequence,
              at: new Date(),
              result,
              ...(reviewed ? { review: event }
              : event ? { event }
              : {}),
            },
            opts
          )
          return result
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
          timeoutMS: 6000,
        }
      )
    )
  }
  return run
}
module.exports = { fixture }
