'use strict'

// Internal packaging step for alarm-release.sh. Never copy a whole work tree.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const root = path.resolve(__dirname, '../..')
const version = 'isa18-2-3.0.0-rc.3'
const [out, controlExit, shadowExit, viewerExit] = process.argv.slice(2)
assert.equal(path.dirname(out), path.join(__dirname, 'work'))
assert.match(path.basename(out), /^release-\w+$/)
const stage = path.join(out, version)
const run = (cmd, args, cwd = root) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 32 << 20 }).trim()
const read = (name) => fs.readFileSync(path.join(out, name), 'utf8').trim()
const revision = read('revision')
assert.equal(revision, run('git', ['rev-parse', 'HEAD']))
const comparison = JSON.parse(read('comparison.json'))
const control = JSON.parse(read('control.json'))
const shadow = JSON.parse(read('shadow.json'))
assert.equal(Object.keys(comparison.results).length, 13)
const failures = [...comparison.failures]
// rc.1 stays blocked on its five-pair median screen (phase-k5-initial.json)
// and rc.2 on a median of per-round API p99 (phase-k5-rc2-comparison.json).
// rc.3 uses the paired gate computed by alarm-shadow.js, pooled API
// percentiles and an A/A control: when the host alone trips the gate the run is inconclusive
// and the candidate stays blocked.
function screen(report, label, comparison) {
  assert.equal(report.comparison, comparison)
  assert(report.pairs >= 15, label + ' pairs')
  assert.equal(report.results.length, 4 * report.pairs)
  assert.equal(report.summary.length, 10)
  // Repeated pairs replace windows whose generator fell behind (at most
  // three per processor); the rejected rows travel with the evidence.
  assert(report.rejected.length <= 12, label + ' rejected windows')
  for (const lang of ['go', 'node']) {
    const rows = report.results.filter((r) => r.lang === lang)
    for (const on of [true, false]) {
      const leg = rows.filter((r) => r.on === on)
      assert.equal(new Set(leg.map((r) => r.pair)).size, report.pairs)
      for (const r of leg) {
        assert.equal(r.sent, 8000)
        assert.equal(r.processed, r.sent)
        if (!(r.offered >= 1980 && r.p99 > 0))
          failures.push(
            [label, lang, r.pair, on ? 'on' : 'off', 'offered'].join(' '),
          )
      }
    }
    for (const key of ['rate', 'p50', 'p99', 'receiveP99']) {
      const row = report.summary.find((r) => r.lang === lang && r.key === key)
      assert(Number.isFinite(row?.estimate) && Number.isFinite(row?.bound))
      if (key === 'rate' && Math.min(row.off, row.on) < 1960)
        failures.push([label, lang, 'median rate'].join(' '))
      if (row.regression) failures.push([label, lang, key].join(' '))
    }
  }
}
let before = failures.length
screen(control, 'control', 'A/A control without shadow')
if (controlExit !== '0' && before === failures.length)
  throw Error('Unexpected control benchmark failure')
before = failures.length
screen(shadow, 'shadow', 'shadow off vs on')
if (shadowExit !== '0' && before === failures.length)
  throw Error('Unexpected shadow benchmark failure')
if (viewerExit !== '0' && !comparison.failures.length)
  throw Error('Incomplete API or viewer comparison')
fs.mkdirSync(stage)
function target(name) {
  const dest = path.join(stage, name)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  return dest
}
function copy(name, dest = name, base = root) {
  const file = path.join(base, name)
  assert(fs.lstatSync(file).isFile(), name)
  fs.copyFileSync(file, target(dest))
}
function files(dir) {
  return fs
    .readdirSync(dir, { recursive: true })
    .filter((name) => {
      const info = fs.lstatSync(path.join(dir, name))
      assert(info.isFile() || info.isDirectory(), name)
      return info.isFile()
    })
    .sort()
}
for (const job of ['fast', 'replica']) {
  const trace = read(job + '.jsonl')
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(trace[0].job, job)
  assert.equal(trace[0].revision, revision)
  assert.equal(trace.at(-1).outcome, 'passed')
  assert(
    !trace.some(
      (r) => r.test?.includes('# SKIP') || r.test?.startsWith('not ok '),
    ),
  )
  if (job === 'replica') {
    assert(
      trace.some((r) =>
        /^ok \d+ - older clients share mixed ownership/.test(r.test),
      ),
    )
    assert.equal(
      trace.filter((r) => r.phase?.startsWith('fault ') && r.passed).length,
      14,
    )
  }
  const text = trace.map((r) => JSON.stringify(r)).join('\n')
  fs.writeFileSync(
    target('evidence/' + job + '.jsonl'),
    text.replaceAll(root + '/', '') + '\n',
  )
}
for (const name of ['comparison', 'control', 'shadow'])
  copy(name + '.json', 'evidence/' + name + '.json', out)
for (const name of [
  'alarm-benchmark',
  'phase-k2-results',
  'phase-k3-results',
  'phase-k5-initial',
  'phase-k5-repeat',
  'phase-k5-control',
  'phase-k5-paired',
  'phase-k5-shared',
  'phase-k5-rc2-comparison',
])
  copy('isa18-2_plan/' + name + '.json', 'evidence/' + name + '.json')
for (const name of [
  'LICENSE',
  'docs/schema.md',
  'src/benchmark/README.md',
  'src/alarm-management-go/README.md',
  'conf-templates/alarm-shadow.json',
  'conf-templates/alarm-shadow.ini',
  'platform-windows/service-templates/alarm-shadow/JSON_SCADA_alarm_shadow.xml',
])
  copy(name)
copy('isa18-2_plan/release-3.md', 'README.md')
const server = 'src/server_realtime_auth'
// Only the repository defaults may appear in the staged service or UI.
run('git', [
  'diff',
  '--quiet',
  revision,
  '--',
  server + '/app/config',
  server + '/customJsonQueries.js',
  'src/AdminUI/public',
])
for (const name of [
  '.env',
  '.env.local',
  '.env.production',
  '.env.production.local',
])
  assert(
    !fs.existsSync(path.join(root, 'src/AdminUI', name)),
    'Local UI environment file: ' + name,
  )
for (const name of run('git', ['ls-files', server, 'src/backup-mongo']).split(
  '\n',
)) {
  if (
    /\/(README\.md|package(-lock)?\.json)$|\.js$/.test(name) &&
    !/(\.test|alarm-regression)\.js$/.test(name)
  )
    copy(name)
}
const ui = 'src/AdminUI/dist'
const assets = files(path.join(root, ui))
for (const page of [
  'AlarmsViewerPage',
  'AlarmIssuesPage',
  'AlarmRegisterPage',
  'AlarmPerformancePage',
])
  assert(
    assets.some(
      (name) => name.startsWith('assets/' + page + '-') && name.endsWith('.js'),
    ),
    page,
  )
assert(assets.includes('index.html'))
const publicFiles = run('git', ['ls-files', 'src/AdminUI/public']).split('\n')
for (const source of publicFiles) {
  const name = source.slice('src/AdminUI/public/'.length)
  assert(
    fs
      .readFileSync(path.join(root, source))
      .equals(fs.readFileSync(path.join(root, ui, name))),
    name,
  )
}
for (const name of assets) {
  assert(
    name === 'index.html' ||
      name.startsWith('assets/') ||
      publicFiles.includes('src/AdminUI/public/' + name),
    name,
  )
  copy(ui + '/' + name)
}
for (const command of [
  'index',
  'alarm-schema',
  'alarm-report',
  'alarm-transfer',
  'verify-alarm-audit',
])
  run('node', ['--check', path.join(stage, server, command + '.js')])
const { inventory } = require(
  path.join(stage, server, 'app/services/alarm-writers'),
)
assert.equal(
  inventory(
    [
      'CS_DATA_PROCESSOR',
      'SERVER_REALTIME',
      'ALARM_PROCESSOR',
      'ALARM_BEEP',
    ].map((processName) => ({
      processName,
      enabled: true,
      activeNodeName: 'lab',
      nodeNames: ['lab'],
      softwareVersion: '1',
    })),
  ).compatible,
  false,
)
for (const platform of ['linux-amd64', 'linux-arm64', 'windows-amd64']) {
  const [GOOS, GOARCH] = platform.split('-')
  const bin = target(
    'bin/' + platform + '/alarm-shadow' + (GOOS === 'windows' ? '.exe' : ''),
  )
  execFileSync(
    'go',
    ['build', '-mod=readonly', '-trimpath', '-buildvcs=false', '-o', bin, '.'],
    {
      cwd: path.join(root, 'src/alarm-management-go'),
      env: {
        ...process.env,
        GOOS,
        GOARCH,
        CGO_ENABLED: '0',
        GOFLAGS: '',
        GOWORK: 'off',
        GOENV: 'off',
      },
    },
  )
  assert(!fs.readFileSync(bin).includes('SHADOW_FAULT'), platform)
  const info = run('go', ['version', '-m', bin])
  assert(info.includes('GOOS=' + GOOS) && info.includes('GOARCH=' + GOARCH))
}
// Save the local implementation delta for exact replay from the base commit.
// Never collect arbitrary untracked files, private configuration or build output.
const replayFiles = [
  'src/server_realtime_auth/alarm-regression.js',
  'src/alarm-management-go/main.go',
  'src/alarm-management-go/store.go',
  'src/alarm-management-go/fault.go',
  'src/alarm-management-go/nofault.go',
  'src/benchmark/alarm-checks.js',
  'src/benchmark/alarm-shadow.js',
  'src/benchmark/alarm-faults.js',
  'src/benchmark/package.json',
  'src/benchmark/README.md',
  'src/alarm-management-go/README.md',
  'src/server_realtime_auth/README.md',
  'src/benchmark/alarm-package.js',
  'src/benchmark/alarm-release.sh',
  'isa18-2_plan/phase-k3-results.json',
  'isa18-2_plan/phase-k5-initial.json',
  'isa18-2_plan/phase-k5-repeat.json',
  'isa18-2_plan/phase-k5-control.json',
  'isa18-2_plan/phase-k5-paired.json',
  'isa18-2_plan/phase-k5-shared.json',
  'isa18-2_plan/phase-k5-rc2-comparison.json',
  'src/AdminUI/tools/compare-alarms.mjs',
  'isa18-2_plan/release-3.md',
]
const env = { ...process.env, GIT_INDEX_FILE: path.join(out, 'replay.index') }
const git = (...args) =>
  execFileSync('git', args, { cwd: root, env, maxBuffer: 32 << 20 })
git('read-tree', revision)
git('add', '--', ...replayFiles)
const patch = git(
  'diff',
  '--cached',
  '--binary',
  revision,
  '--',
  ...replayFiles,
)
if (patch.length) {
  const patchFile = target('evidence/replay.patch')
  fs.writeFileSync(patchFile, patch)
  git('read-tree', revision)
  git('apply', '--cached', '--check', patchFile)
}
const metadata = {
  version,
  revision,
  dirty: Boolean(run('git', ['status', '--porcelain'])),
  node: process.version,
  go: run('go', ['version']),
  reference: comparison.reference,
  schemaVersion: 1,
  liveOwner: 'legacy',
  managedActivation: false,
  shadowAutostart: false,
  performanceFailures: failures,
  status: failures.length ? 'blocked' : 'local candidate for assessment',
}
fs.writeFileSync(
  target('manifest.json'),
  JSON.stringify(metadata, null, 2) + '\n',
)
const hash = (file) =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const checksums = files(stage).map(
  (file) => hash(path.join(stage, file)) + '  ' + file,
)
fs.writeFileSync(target('SHA256SUMS'), checksums.join('\n') + '\n')
const archive = version + '.tar.gz'
run('tar', ['-czf', archive, version], out)
const verify = fs.mkdtempSync(path.join(out, 'verify-'))
run('tar', ['-xzf', path.join(out, archive)], verify)
run(
  'sha256sum',
  ['--check', '--quiet', 'SHA256SUMS'],
  path.join(verify, version),
)
// Use only local locked dependencies and no credentials. Neither entry point
// may try to use an installed database or an implicit site configuration.
const extracted = path.join(verify, version)
function expectUsage(command, args, pattern) {
  const result = spawnSync(command, args, {
    cwd: extracted,
    env: { NODE_PATH: path.join(root, server, 'node_modules') },
    encoding: 'utf8',
    timeout: 5000,
  })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, pattern)
}
expectUsage(process.execPath, [server + '/alarm-schema.js'], /^USAGE/)
const native = { x64: 'amd64', arm64: 'arm64' }[process.arch]
if (process.platform === 'linux' && native)
  expectUsage(
    './bin/linux-' + native + '/alarm-shadow',
    [],
    /usage: set SHADOW_SOURCE_URI/,
  )
fs.rmSync(verify, { recursive: true })
fs.writeFileSync(
  path.join(out, archive + '.sha256'),
  hash(path.join(out, archive)) + '  ' + archive + '\n',
)
console.log(metadata, path.join(out, archive))
if (failures.length) process.exitCode = 1
