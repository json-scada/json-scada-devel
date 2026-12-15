'use strict'

// Local and CI entry point. Persist only command names, test progress and
// source locations. Console output can include assertion values and secrets.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { once } = require('node:events')
const { randomInt } = require('node:crypto')

const [job, option, ...extra] = process.argv.slice(2)
const seed = process.env.ALARM_TEST_SEED || String(randomInt(1, 2147483648))
if (
  !['fast', 'replica'].includes(job) ||
  (option !== undefined && option !== '--install') ||
  extra.length ||
  !/^[1-9][0-9]{0,9}$/.test(seed) ||
  Number(seed) > 2147483647
) {
  console.error(
    'Usage: ALARM_TEST_SEED=182 node alarm-checks.js fast|replica [--install]',
  )
  process.exit(2)
}

const root = path.resolve(__dirname, '../..')
const work = path.join(__dirname, 'work')
fs.mkdirSync(work, { recursive: true })
const dir = fs.mkdtempSync(path.join(work, 'check-' + job + '-'))
const trace = path.join(dir, 'trace.jsonl')
const record = (event) =>
  fs.appendFileSync(trace, JSON.stringify(event) + '\n', { mode: 0o600 })
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
const revision = git('rev-parse', 'HEAD')
const dirty = Boolean(git('status', '--porcelain'))
const replay =
  'ALARM_TEST_SEED=' +
  seed +
  ' node src/benchmark/alarm-checks.js ' +
  job +
  (option ? ' --install' : '')
record({
  job,
  seed: Number(seed),
  revision,
  dirty,
  node: process.version,
  replay,
})
console.log(revision, dirty ? '(dirty)' : '', trace, replay)

const env = { ...process.env, GOWORK: 'off' }
// Never pick up local baseline, load, or alternate installation settings.
for (const key of Object.keys(env)) {
  if (
    /^(ALARM_|MANAGED_|ISSUE_UI|JS_|SHADOW_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/.test(
      key,
    )
  )
    delete env[key]
}
const testOptions =
  '--test-randomize --test-random-seed=' + seed + ' --test-reporter=tap'

async function run(cwd, args, flags = {}) {
  record({ command: args, cwd })
  console.log(cwd, args.join(' '))
  const child = spawn(args[0], args.slice(1), {
    cwd: path.resolve(root, cwd),
    env: { ...env, ...flags },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let formatted = true
  let passed = false
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    console.log(line)
    if (args[0] === 'gofmt') formatted = false
    // TAP and Go emit ordered test names. Retain the failing source frame
    // without copying assertion payloads, cookies, browser logs or URIs.
    const entry = line.trim()
    if (/^# pass [1-9]/.test(entry)) passed = true
    if (
      /^(# Subtest: |(?:not )?ok \d+ - |=== RUN +|--- (?:PASS|FAIL|SKIP): )/.test(
        entry,
      )
    )
      record({ test: entry })
    else if (/^[\w-]+_test\.go:\d+:/.test(entry))
      record({ location: entry.split(':', 2).join(':') })
    else if (entry.includes(root + path.sep)) {
      const frame = entry
        .slice(entry.indexOf(root) + root.length + 1)
        .match(/^src\/[\w./-]+\.[cm]?js:\d+:\d+/)
      if (frame) record({ location: frame[0] })
    }
  })
  const [code, signal] = await once(child, 'close')
  const empty = Boolean(flags.NODE_OPTIONS && !passed)
  record({
    code,
    signal,
    ...(!formatted && { formatting: 'failed' }),
    ...(empty && { noPassingTests: true }),
  })
  if (code !== 0 || !formatted || empty)
    throw new Error('Check failed: ' + args.join(' '))
}

async function main() {
  const server = 'src/server_realtime_auth'
  const ui = 'src/AdminUI'
  const packages =
    job === 'fast'
      ? [server, ui, 'src/cs_data_processor']
      : [
          server,
          ui,
          'src/cs_data_processor',
          'src/benchmark',
          'src/backup-mongo',
          'src/config_server_for_excel',
          'src/mcp-json-scada-db',
        ]
  if (option === '--install')
    for (const cwd of packages)
      await run(cwd, ['npm', 'ci', '--no-fund', '--no-audit'])

  if (job === 'fast') {
    await run('.', ['node', 'docs/check-links.mjs'])
    for (const cwd of ['src/alarm-management-go', 'src/cs_data_processor-go']) {
      await run(cwd, ['gofmt', '-l', '.'])
      await run(cwd, ['go', 'vet', './...'])
      await run(cwd, [
        'go',
        'test',
        '-v',
        '-count=1',
        '-shuffle=' + seed,
        ...(cwd === 'src/alarm-management-go' ? ['-race'] : []),
        './...',
      ])
    }
    const flags = { NODE_OPTIONS: testOptions }
    await run(
      'src/benchmark',
      ['node', '--test', 'alarm-ledger.test.js'],
      flags,
    )
    await run('src/cs_data_processor', ['npm', 'test'], flags)
    await run(server, ['node', '--test', 'app/services/ldap.test.js'], flags)
    await run(
      server,
      [
        'node',
        '--test',
        '--test-name-pattern=reviewer can return',
        'alarm-regression.js',
      ],
      flags,
    )
    for (const folder of ['.', 'app/services', 'app/controllers']) {
      for (const file of fs
        .readdirSync(path.resolve(root, server, folder))
        .sort()) {
        if (
          /^(?:alarm|managed-|transfer-review|verify-alarm).*\.js$/.test(file)
        )
          await run(server, ['node', '--check', path.join(folder, file)])
      }
    }
    await run('src/backup-mongo', ['node', '--check', 'backup-mongo.js'])
    await run('src/benchmark', ['node', '--check', 'alarm-shadow.js'])
    await run('.', ['bash', '-n', 'platform-linux/export_project.sh'])
    // npm run lint includes --fix. CI must not silently fix the checkout.
    await run(ui, ['node', 'node_modules/eslint/bin/eslint.js', '.'])
  } else {
    await run('src/mcp-json-scada-db', ['npm', 'run', 'build'])
  }
  if (job === 'fast') {
    // Keep a simultaneous local integration run's served dist untouched.
    await run(ui, [
      'npm',
      'run',
      'build',
      '--',
      '--outDir',
      path.join(dir, 'ui'),
    ])
    fs.rmSync(path.join(dir, 'ui'), { recursive: true, force: true })
  } else {
    await run(ui, ['npm', 'run', 'build'])
  }
  if (job === 'replica') {
    await run(
      'src/benchmark',
      ['node', 'alarm-shadow.js', '--integration-only'],
      {
        ALARM_TEST_TRACE: trace,
      },
    )
    await run(server, ['node', '--test', 'alarm-regression.js'], {
      NODE_OPTIONS: testOptions,
      NODE_PATH: path.join(__dirname, 'node_modules'),
      MANAGED_CLI: '1',
      MANAGED_MCP: '1',
      ISSUE_UI: '1',
      MANAGED_UI: '1',
      ALARM_TEST_TRACE: trace,
    })
  }
  record({ outcome: 'passed' })
}
main().catch((err) => {
  record({ outcome: 'failed' })
  console.error(err.message, replay)
  process.exitCode = 1
})
