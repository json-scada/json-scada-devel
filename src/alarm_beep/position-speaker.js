'use strict'

// One-shot laboratory output. No database connection or work on the
// production alarm_beep interval. Bind each player to one specific desk.
const path = require('node:path')
const { promisify } = require('node:util')
const run = promisify(require('node:child_process').execFile)

function positionSpeaker(route, device = 'null', execute = run) {
  let playing = false
  return async (state) => {
    if (playing || state.route !== route || state.output !== 'speaker') return false
    const { point } = state
    if (point._id !== -1 || point.value !== 1 ||
        point.beepGroup1List.length !== 1 || point.beepGroup1List[0] !== state.group1 ||
        ![1, 2].includes(point.beepType)) return false
    const wav = path.resolve(__dirname, '../AdminUI/public/sounds',
      point.beepType === 2 ? 'critical.wav' : 'noncritical.wav')
    playing = true
    try {
      if (process.platform === 'win32') {
        if (device !== 'sounder') throw new Error('Select sounder explicitly')
        await execute(path.resolve(__dirname, '../../platform-windows/sounder.exe'), [wav])
      } else {
        await execute('/usr/bin/aplay', ['-q', '-D', device, wav])
      }
      return true
    } finally {
      playing = false
    }
  }
}
module.exports = { positionSpeaker }
