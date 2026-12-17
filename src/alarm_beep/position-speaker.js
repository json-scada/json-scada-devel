'use strict'

// Single-tone laboratory output. No database connection or work on the
// production alarm_beep interval. Bind each player to one specific desk.
const path = require('node:path')
const { promisify } = require('node:util')
const run = promisify(require('node:child_process').execFile)

function positionSpeaker(route, device = 'null', execute = run) {
  let playing = false
  return async (state, signal) => {
    if (playing || state.route !== route || state.output !== 'speaker')
      return false
    const { point } = state
    if (
      point._id !== -1 ||
      point.value !== 1 ||
      point.beepGroup1List.length !== 1 ||
      point.beepGroup1List[0] !== state.group1 ||
      ![1, 2].includes(point.beepType)
    )
      return false
    const wav = path.resolve(
      __dirname,
      '../AdminUI/public/sounds',
      point.beepType === 2 ? 'critical.wav' : 'noncritical.wav'
    )
    playing = true
    try {
      if (process.platform === 'win32') {
        if (device !== 'sounder') throw new Error('Select sounder explicitly')
        await execute(
          path.resolve(__dirname, '../../platform-windows/sounder.exe'),
          [wav],
          { signal, timeout: 3000 }
        )
      } else {
        await execute('/usr/bin/aplay', ['-q', '-D', device, wav], {
          signal,
          timeout: 3000,
        })
      }
      return true
    } finally {
      playing = false
    }
  }
}
module.exports = { positionSpeaker }

// The manifest pins one physical output. Never follow a reassigned route.
async function monitor(config, token, signal, report = console.log) {
  const { origin, route, group1, position, device } = config
  const url = new URL(origin)
  if (
    url.origin !== origin ||
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        ['127.0.0.1', '[::1]'].includes(url.hostname)
      )) ||
    ![route, group1, position, device].every(
      (s) => typeof s === 'string' && s.trim()
    ) ||
    !token ||
    (process.platform === 'win32' && device !== 'sounder')
  )
    throw new Error('Invalid speaker configuration')
  const play = positionSpeaker(route, device)
  const sleep = require('node:timers/promises').setTimeout
  let last,
    logged = 0,
    generation,
    next = 0
  function health(status) {
    if (last !== status || performance.now() - logged >= 10000) {
      logged = performance.now()
      last = status
      report(JSON.stringify({ time: new Date(), status }))
    }
  }
  while (!signal.aborted) {
    const begin = performance.now()
    let failure = 'SOURCE_UNAVAILABLE'
    try {
      const response = await fetch(
        origin + '/Invoke/auth/managedAlarms/audio',
        {
          method: 'POST',
          redirect: 'error',
          body: '{}',
          headers: {
            'content-type': 'application/json',
            cookie: 'x-access-token=' + token,
          },
          signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        }
      )
      if (!response.ok) {
        await response.body?.cancel()
        if ([401, 403, 404].includes(response.status)) {
          health('ACCESS_DENIED')
          return false
        }
        throw new Error()
      }
      const data = await response.json()
      if (data.audioUnavailable || !Array.isArray(data.audio)) throw new Error()
      const desk = data.audio.find((d) => d.route === route)
      failure = 'ROUTE_UNAVAILABLE'
      if (
        !desk ||
        desk.group1 !== group1 ||
        desk.position !== position ||
        desk.output !== 'speaker' ||
        !desk.generation ||
        desk.point?._id !== -1
      )
        throw new Error()
      if (desk.point.value === 0 && desk.point.beepType === 0) {
        generation = null
        health('QUIET')
      } else if (generation !== desk.generation || begin >= next) {
        failure = 'PLAYER_FAILED'
        if (!(await play(desk, signal))) throw new Error()
        generation = desk.generation
        next = begin + (desk.point.beepType === 2 ? 1000 : 3000)
        health('PLAYED')
      }
    } catch {
      if (signal.aborted) break
      generation = null
      health(failure)
    }
    const interval = generation ? Math.min(1000, next - begin) : 1000
    await sleep(Math.max(50, interval - (performance.now() - begin)), null, {
      signal,
    }).catch((err) => {
      if (!signal.aborted) throw err
    })
  }
  return true
}
module.exports.monitor = monitor

if (require.main === module) {
  const controller = new AbortController()
  for (const sig of ['SIGTERM', 'SIGINT'])
    process.once(sig, () => controller.abort())
  async function main() {
    const config = JSON.parse(
      require('node:fs').readFileSync(process.argv[2], 'utf8')
    )
    if (
      !(await monitor(config, process.env.JS_POSITION_TOKEN, controller.signal))
    )
      process.exitCode = 1
  }
  main().catch(() => {
    console.error('Position speaker stopped. Check the manifest and session.')
    process.exitCode = 1
  })
}
