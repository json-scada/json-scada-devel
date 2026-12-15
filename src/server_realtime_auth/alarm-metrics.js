'use strict'

// Pure event-time calculations. The caller supplies one station and position
// from a single immutable projection prefix. All ranges are half open.
const { createHash } = require('node:crypto')
const minute = 60000
const width = 10 * minute
const day = 144 * width
const version = 'performance-v1'
const defaults = {
  highAbove: 10,
  enterAbove: 10,
  enterWindows: 2,
  exitAtMost: 5,
  exitWindows: 2,
  repeatMs: minute,
  fleetingMs: 10000,
  staleMs: day,
}
const rules = {
  time: 'UTC [begin,end), ten-minute, hour and day boundaries',
  eligible: 'complete staffed aligned windows with no gap or staffing conflict',
  flood:
    'consecutive > entry through consecutive <= exit, include confirmation windows, split on missing coverage',
  lifecycle:
    'distinct qualifications routed to position, return before end, momentary excluded from active durations',
  repeat: 'same definition, prior cycle returned, onset distance <= repeatMs',
  frequency: 'qualified onsets per known hour, include unstaffed time',
  percentile: 'nearest rank, null for an empty distribution',
  age: 'fleeting < fleetingMs, stale >= staleMs at end, require continuous evidence',
  ack: 'first valid acknowledgement before end per position and presentation generation',
  impairment:
    'union of shelf, service and mode intervals intersected with known coverage',
}
const aligned = (t, w) => Math.floor(t / w) * w
const key = (e) => JSON.stringify([e.occurrence, e.generation])
const label = (s) =>
  typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s
function check(condition, code = 'INVALID_CALCULATION') {
  if (!condition) throw new Error(code)
}
function request(input) {
  check(
    input &&
      typeof input === 'object' &&
      Object.keys(input).every((k) =>
        ['group1', 'position', 'begin', 'end', 'policy'].includes(k)
      )
  )
  const { group1, position, policy = {} } = input
  check(
    label(group1) &&
      label(position) &&
      policy &&
      Object.getPrototypeOf(policy) === Object.prototype
  )
  const time = (value) => {
    check(
      typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(
          value
        )
    )
    const calendar = new Date(value.slice(0, 10) + 'T00:00:00Z')
    check(
      Number.isFinite(+calendar) &&
        calendar.toISOString().slice(0, 10) === value.slice(0, 10)
    )
    const date = new Date(value)
    check(Number.isFinite(+date))
    return date
  }
  const begin = time(input.begin),
    end = time(input.end)
  check(end > begin && end - begin <= 31 * day)
  const profile = { ...defaults }
  for (const [name, value] of Object.entries(policy)) {
    check(
      Object.hasOwn(defaults, name) && Number.isSafeInteger(value) && value >= 0
    )
    profile[name] = value
  }
  check(
    profile.enterAbove >= profile.exitAtMost &&
      profile.enterWindows > 0 &&
      profile.exitWindows > 0 &&
      profile.enterWindows <= 144 &&
      profile.exitWindows <= 144 &&
      profile.repeatMs &&
      profile.fleetingMs &&
      profile.staleMs
  )
  return { group1, position, begin, end, policy: profile }
}

function union(ranges) {
  const merged = []
  for (const [lo, hi] of ranges.sort((a, b) => a[0] - b[0])) {
    if (hi <= lo) continue
    const last = merged.at(-1)
    if (last && lo <= last[1]) last[1] = Math.max(last[1], hi)
    else merged.push([lo, hi])
  }
  return merged
}
function overlap(a, b) {
  let i = 0,
    j = 0,
    total = 0
  while (i < a.length && j < b.length) {
    total += Math.max(
      0,
      Math.min(a[i][1], b[j][1]) - Math.max(a[i][0], b[j][0])
    )
    if (a[i][1] < b[j][1]) i++
    else j++
  }
  return total
}
function covers(ranges, start, end) {
  let lo = 0,
    hi = ranges.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ranges[mid][0] <= start) lo = mid + 1
    else hi = mid
  }
  return lo > 0 && ranges[lo - 1][1] >= end
}

// Split at every coverage edge. A declared gap overrides even a positive
// staffing claim. Contradictory declarations cannot create staffed time.
function evidence(events) {
  const edges = []
  for (const e of events) {
    if (!['coverage', 'gap'].includes(e.kind)) continue
    const kind =
      e.kind === 'gap' ? 2
      : e.staffed ? 0
      : 1
    edges.push([+e.at, kind, 1], [+e.end, kind, -1])
  }
  const levels = [0, 0, 0],
    known = [],
    staffed = []
  let previous
  for (const [at, k, delta] of edges.sort((a, b) => a[0] - b[0])) {
    if (
      previous < at &&
      !levels[2] &&
      Boolean(levels[0]) !== Boolean(levels[1])
    ) {
      known.push([previous, at])
      if (levels[0]) staffed.push([previous, at])
    }
    levels[k] += delta
    previous = at
  }
  return { known: union(known), staffed: union(staffed) }
}
function distribution(values) {
  if (!values.length) return { count: 0, mean: null, p95: null, max: null }
  const sorted = [...values].sort((a, b) => a - b)
  return {
    count: values.length,
    mean: values.reduce((n, v) => n + v, 0) / values.length,
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    max: sorted.at(-1),
  }
}
function workload(demands, begin, end, coverage, policy) {
  const counts = new Map()
  for (const d of demands) {
    const at = aligned(+d.at, width)
    counts.set(at, (counts.get(at) || 0) + 1)
  }
  function interval(at, span) {
    if (at < begin || at + span > end) return 'partial'
    if (!covers(coverage.known, at, at + span)) return 'unknown'
    if (!covers(coverage.staffed, at, at + span)) return 'unstaffed'
    return 'eligible'
  }
  const windows = [],
    floods = []
  let current = null,
    high = 0,
    low = 0
  const start = aligned(begin, width)
  const origin = Math.min(start, aligned(+(demands[0]?.at ?? begin), width))
  check((end - origin) / width <= 100000, 'HISTORY_LIMIT')
  const finish = (until, status) => {
    if (current && until > start && current.begin < end) {
      const from = Math.max(current.begin, start)
      if (until > from)
        floods.push({
          begin: new Date(from),
          end: new Date(until),
          status,
          carryIn: current.begin < start,
          demands: current.demands,
          peak: current.peak,
          durationMs: until - from,
        })
    }
    current = null
    high = low = 0
  }
  function include(at) {
    if (at < start) return
    const n = counts.get(at) || 0
    current.demands += n
    current.peak = Math.max(current.peak, n)
  }
  for (let at = origin; at < end; at += width) {
    const n = counts.get(at) || 0
    const status =
      at < start ?
        covers(coverage.staffed, at, at + width) ? 'eligible'
        : 'unknown'
      : interval(at, width)
    if (at >= start)
      windows.push({
        begin: new Date(at),
        status,
        demands: status === 'eligible' ? n : null,
      })
    if (status !== 'eligible') {
      finish(at, status === 'partial' ? 'boundary' : 'interrupted')
      continue
    }
    if (!current) {
      high = n > policy.enterAbove ? high + 1 : 0
      if (high < policy.enterWindows) continue
      current = { begin: at - (high - 1) * width, demands: 0, peak: 0 }
      for (let t = current.begin; t <= at; t += width) include(t)
    } else {
      include(at)
      low = n <= policy.exitAtMost ? low + 1 : 0
      if (low >= policy.exitWindows) finish(at + width, 'ended')
    }
  }
  finish(end, 'open')
  const eligible = windows
    .filter((w) => w.status === 'eligible')
    .map((w) => w.demands)
  const highCount = eligible.filter((n) => n > policy.highAbove).length
  const floodMs = floods.reduce((sum, f) => sum + f.durationMs, 0)
  function alignedStats(span) {
    const values = []
    for (let t = aligned(begin, span); t < end; t += span) {
      if (interval(t, span) !== 'eligible') continue
      let sum = 0
      for (let at = t; at < t + span; at += width) sum += counts.get(at) || 0
      values.push(sum)
    }
    return distribution(values)
  }
  return {
    windows,
    tenMinutes: distribution(eligible),
    hour: alignedStats(60 * minute),
    day: alignedStats(day),
    highCount,
    highPercent: eligible.length ? (100 * highCount) / eligible.length : null,
    floods,
    floodMs: eligible.length ? floodMs : null,
    floodPercent:
      eligible.length ? (100 * floodMs) / (eligible.length * width) : null,
  }
}

function lifecycle(events, demands, begin, end, known, p) {
  const returns = new Map(),
    acks = new Map(),
    routed = new Set(demands.map((e) => e.occurrence))
  for (const e of events) {
    if (e.kind === 'return') returns.set(e.occurrence, +e.at)
    if (e.kind === 'ack' && !acks.has(key(e))) acks.set(key(e), +e.at)
  }
  const delays = [],
    openAges = []
  let unknown = 0
  for (const d of demands) {
    if (d.at < begin) continue
    const ack = acks.get(key(d))
    if (ack < d.at || !covers(known, +d.at, ack === undefined ? end : ack + 1))
      unknown++
    else if (ack === undefined) openAges.push(end - d.at)
    else delays.push(ack - d.at)
  }
  const cycles = {
    raised: 0,
    repeats: 0,
    fleeting: 0,
    standing: 0,
    stale: 0,
    unknown: 0,
    missingDefinition: 0,
  }
  const prior = new Map(),
    frequency = new Map()
  const observed = overlap(known, [[begin, end]])
  const qualified = new Set()
  for (const e of events) {
    if (e.kind !== 'occurrence' || !routed.has(e.occurrence)) continue
    qualified.add(e.occurrence)
    const start = +e.at,
      stop = e.momentary ? start : returns.get(e.occurrence)
    if (start >= begin) cycles.raised++
    // Frequency needs evidence through qualification. Age and duration need
    // the entire active interval. A later gap cannot erase a known onset.
    if (!covers(known, start, start + 1) || stop < start) {
      if (start >= begin || stop === undefined) cycles.unknown++
      continue
    }
    if (e.definition) {
      const last = prior.get(e.definition)
      if (start >= begin) {
        const row = frequency.get(e.definition) ?? {
          definition: e.definition,
          qualifications: 0,
          repeats: 0,
        }
        row.qualifications++
        if (
          last &&
          last.stop <= start &&
          start - last.start <= p.repeatMs &&
          covers(known, last.start, start + 1)
        ) {
          row.repeats++
          cycles.repeats++
        }
        frequency.set(e.definition, row)
        check(frequency.size <= 1000, 'DEFINITION_LIMIT')
      }
      prior.set(e.definition, { start, stop })
    } else if (start >= begin) cycles.missingDefinition++
    if (e.momentary) continue
    if (!covers(known, start, stop === undefined ? end : stop + 1)) {
      if (start >= begin || stop === undefined) cycles.unknown++
      continue
    }
    if (stop === undefined) {
      cycles.standing++
      if (end - start >= p.staleMs) cycles.stale++
    } else if (start >= begin && stop - start < p.fleetingMs) cycles.fleeting++
  }
  const byDefinition = [...frequency.values()].map((row) => ({
    ...row,
    perCoveredHour: (row.qualifications * 60 * minute) / observed,
    repeatsPerCoveredHour: (row.repeats * 60 * minute) / observed,
  }))
  const unmatchedOccurrences = [...routed].filter(
    (id) => !qualified.has(id)
  ).length
  return {
    cycles,
    byDefinition,
    unmatchedOccurrences,
    acknowledgement: {
      delayMs: distribution(delays),
      openAgeMs: distribution(openAges),
      unknown,
    },
  }
}

function impairments(events, begin, end, known) {
  const open = new Map(),
    spans = []
  for (const e of events) {
    if (e.kind !== 'suppression') continue
    const reason = e.reason
    let family
    if (['shelve', 'unshelve', 'expired'].includes(reason)) family = 'shelf'
    else if (['service', 'restore'].includes(reason)) family = 'service'
    else if (reason.startsWith('mode/')) family = 'mode'
    else continue
    const id = JSON.stringify([e.definition, family])
    if (['shelve', 'service', 'mode/suppressed'].includes(reason)) {
      if (!open.has(id)) open.set(id, +e.at)
    } else if (open.has(id)) {
      spans.push([Math.max(begin, open.get(id)), +e.at])
      open.delete(id)
    }
  }
  for (const start of open.values()) spans.push([Math.max(begin, start), end])
  const coveredMs = overlap(known, [[begin, end]])
  const exposureMs = overlap(known, union(spans))
  return {
    coveredMs,
    exposureMs: coveredMs ? exposureMs : null,
    percent: coveredMs ? (100 * exposureMs) / coveredMs : null,
  }
}

function evaluate(scope, events) {
  const { policy } = scope,
    begin = +scope.begin,
    end = +scope.end
  const coverage = evidence(events)
  const demands = events.filter((e) => e.kind === 'presentation')
  const range = [[begin, end]]
  return {
    coverage: {
      knownMs: overlap(coverage.known, range),
      staffedMs: overlap(coverage.staffed, range),
      unknownMs: end - begin - overlap(coverage.known, range),
    },
    workload: workload(demands, begin, end, coverage, policy),
    ...lifecycle(events, demands, begin, end, coverage.known, policy),
    impairments: impairments(events, begin, end, coverage.known),
  }
}

async function calculate(db, input) {
  check(db.databaseName === 'alarm_reporting', 'WRONG_DATABASE')
  const scope = request(input)
  const projection = 'presentation-v1'
  const read = {
    readPreference: 'primary',
    readConcern: { level: 'majority' },
    maxTimeMS: 10000,
  }
  const cp = await db
    .collection('reportCheckpoints')
    .findOne({ _id: projection }, read)
  check(
    cp && label(cp.stream) && Number.isSafeInteger(cp.offset) && cp.offset >= 0,
    'NO_CHECKPOINT'
  )
  const source = await db
    .collection('reportSource')
    .findOne({ _id: 'committed', stream: cp.stream }, read)
  check(
    source &&
      Number.isSafeInteger(source.through) &&
      source.through >= cp.offset,
    'SOURCE_REWOUND'
  )
  const watermark = { stream: cp.stream, offset: cp.offset, projection }
  const identity = { version, watermark, ...scope, rules }
  const _id = createHash('sha256')
    .update(JSON.stringify(identity))
    .digest('hex')
  const results = db.collection('reportCalculations')
  const prior = await results.findOne({ _id }, read)
  if (prior) return prior
  // Facts are immutable. Restrict by the captured offset so a later batch
  // cannot change the inputs to an in-progress calculation.
  const rows = await db
    .collection('reportFacts')
    .find(
      {
        version: projection,
        offset: { $lte: cp.offset },
        'fact.group1': scope.group1,
        'fact.at': { $lt: scope.end },
        'fact.kind': { $ne: 'delivery' },
        $or: [
          { 'fact.position': scope.position },
          { 'fact.kind': { $in: ['occurrence', 'return'] } },
        ],
      },
      { ...read, projection: { fact: 1, offset: 1 } }
    )
    .limit(50001)
    .toArray()
  check(rows.length <= 50000, 'HISTORY_LIMIT')
  rows.sort((a, b) => a.fact.at - b.fact.at || a.offset - b.offset)
  const result = {
    _id,
    ...identity,
    ...evaluate(
      scope,
      rows.map((row) => row.fact)
    ),
  }
  await results.updateOne(
    { _id },
    { $setOnInsert: result },
    { upsert: true, writeConcern: { w: 'majority' }, maxTimeMS: 10000 }
  )
  return result
}
module.exports = { calculate }
