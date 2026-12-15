'use strict'

// Laboratory projection only. Neither source is a writable audio output.
// Every input, including a legacy repeat at the same tone, needs an identity.
const { createHash } = require('node:crypto')
const digest = (parts) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const positive = (n) => Number.isSafeInteger(n) && n > 0
const maxRoutes = 64
const maxDemands = 4096

async function project(db, scope, opts, check) {
  const routes = await db
    .collection('managedAlarmAudio')
    .find(scope, opts)
    .limit(maxRoutes + 1)
    .toArray()
  if (!routes.length) return []
  check(routes.length <= maxRoutes, 'AUDIO_UNAVAILABLE', 503)
  const desks = new Set()
  for (const route of routes) {
    check(
      typeof route._id === 'string' &&
        route._id &&
        route._id.length <= 128 &&
        typeof route.group1 === 'string' &&
        route.group1 &&
        typeof route.position === 'string' &&
        route.position &&
        ['browser', 'speaker'].includes(route.output) &&
        positive(route.revision) &&
        (route.muted === undefined || Array.isArray(route.muted)),
      'AUDIO_UNAVAILABLE',
      503
    )
    const key = JSON.stringify([route.group1, route.position])
    check(!desks.has(key), 'AUDIO_UNAVAILABLE', 503)
    desks.add(key)
  }
  const legacy = await db.collection('realtimeData').findOne(
    { _id: -1 },
    {
      ...opts,
      projection: { value: 1, beepGroup1List: 1, audioGenerations: 1 },
    }
  )
  // A global beepType cannot identify which station raised the critical tone.
  // Only the fixture can supply the per-station generation and tone.
  check(
    legacy &&
      [0, 1].includes(legacy.value) &&
      (!legacy.value ||
        (Array.isArray(legacy.beepGroup1List) && legacy.beepGroup1List.length)),
    'AUDIO_UNAVAILABLE',
    503
  )
  const rows = await db
    .collection('managedAlarmOccurrences')
    .find(
      {
        $or: routes.map(({ group1, position }) => ({ group1, position })),
        acknowledged: false,
      },
      {
        ...opts,
        projection: {
          group1: 1,
          position: 1,
          epoch: 1,
          audioGeneration: 1,
          audioEpoch: 1,
          'raised.rule.priority': 1,
        },
      }
    )
    .limit(maxDemands + 1)
    .toArray()
  check(rows.length <= maxDemands, 'AUDIO_UNAVAILABLE', 503)
  return routes.map((route) => {
    const { _id, group1, position, output, revision, muted = [] } = route
    const demands = new Map()
    if (legacy.value && legacy.beepGroup1List.includes(group1)) {
      check(Array.isArray(legacy.audioGenerations), 'AUDIO_UNAVAILABLE', 503)
      const sources = legacy.audioGenerations.filter(
        (s) => s?.group1 === group1
      )
      check(
        sources?.length === 1 &&
          positive(sources[0].generation) &&
          [1, 2].includes(sources[0].beepType),
        'AUDIO_UNAVAILABLE',
        503
      )
      const { generation, beepType } = sources[0]
      demands.set(
        digest([_id, group1, position, 'legacy', generation, beepType]),
        beepType
      )
    }
    for (const row of rows) {
      if (row.group1 !== group1 || row.position !== position) continue
      const priority = row.raised?.rule?.priority
      const generation = row.audioGeneration ?? 1
      check(
        positive(generation) &&
          positive(row.epoch) &&
          Number.isInteger(priority) &&
          priority >= 0,
        'AUDIO_UNAVAILABLE',
        503
      )
      demands.set(
        digest([
          _id,
          group1,
          position,
          'managed',
          row._id,
          row.audioEpoch ?? row.epoch,
          generation,
          priority,
        ]),
        priority === 0 ? 2 : 1
      )
    }
    const keys = [...demands.keys()].sort()
    const prior = new Set(muted)
    let beepType = 0
    for (const [key, tone] of demands)
      if (!prior.has(key)) beepType = Math.max(beepType, tone)
    const generation = digest([_id, group1, position, output, revision, keys])
    const point = {
      _id: -1,
      value: Number(beepType > 0),
      beepType,
      beepGroup1List: beepType ? [group1] : [],
    }
    return {
      route,
      keys,
      state: { route: _id, group1, position, output, generation, point },
    }
  })
}

async function overview(db, scope, opts, check) {
  try {
    return {
      audio: (await project(db, scope, opts, check)).map(({ state }) => state),
    }
  } catch (error) {
    if (error.message !== 'AUDIO_UNAVAILABLE') throw error
    return { audio: [], audioUnavailable: true }
  }
}

async function silence(db, scope, opts, check, input, identity) {
  const { route, generation } = input
  check(
    typeof route === 'string' &&
      route.length > 0 &&
      route.length <= 128 &&
      typeof generation === 'string' &&
      /^[a-f0-9]{64}$/.test(generation)
  )
  const actions = db.collection('managedAlarmActions')
  const key = 'silence/' + generation
  const prior = await actions.findOne(
    { _id: key, route, ...scope, ...identity },
    opts
  )
  if (prior) return prior.result
  const current = (await project(db, scope, opts, check)).find(
    (item) => item.state.route === route
  )
  check(
    current &&
      current.state.generation === generation &&
      current.state.point.value,
    'STALE',
    409
  )
  const { group1, position, revision } = current.route
  // A concurrent arrival can only have a different key. Never persist a
  // blanket mute, even if that arrival races this snapshot's commit.
  const write = await db
    .collection('managedAlarmAudio')
    .updateOne(
      { _id: route, group1, position, revision },
      { $set: { muted: current.keys }, $inc: { revision: 1 } },
      opts
    )
  check(write.matchedCount === 1, 'STALE', 409)
  const result = { route, generation, at: new Date() }
  await actions.insertOne(
    {
      _id: key,
      action: 'silence',
      ...identity,
      group1,
      position,
      route,
      result,
    },
    opts
  )
  return result
}

module.exports = { overview, silence }
