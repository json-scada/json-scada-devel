'use strict'

// Offline integrity check. Requires only Node.js, no application credentials.
const { createHash } = require('node:crypto')
const { readFileSync, statSync } = require('node:fs')

function verify({ manifest, payload }) {
  if (payload?.format !== 'alarm-audit-v1') throw new Error('Unknown format')
  const digest = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
  if (digest !== manifest?.sha256) throw new Error('Payload checksum mismatch')
  for (const section of [
    'timeline',
    'policies',
    'configurations',
    'decisions',
    'issues',
    'history',
    'gaps',
  ]) {
    if (
      !Array.isArray(payload[section]) ||
      payload[section].length !== manifest.counts?.[section]
    )
      throw new Error('Invalid section count: ' + section)
  }
  return digest
}

if (require.main === module) {
  try {
    const file = process.argv[2]
    if (!file) throw new Error('Usage: node verify-alarm-audit.js FILE.json')
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 3 * 1024 * 1024)
      throw new Error('Invalid file or size')
    console.log(verify(JSON.parse(readFileSync(file, 'utf8'))))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { verify }
