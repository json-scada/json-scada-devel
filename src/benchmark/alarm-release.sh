#!/usr/bin/env bash
# K5. Run sequentially on an idle Linux host. Preserve failed timing evidence.
set -euo pipefail
cd "$(dirname "$0")/../.."
bench="$PWD/src/benchmark"
mkdir -p "$bench/work"
out=$(mktemp -d "$bench/work/release-XXXXXX")
echo "Release work directory $out"
export GOWORK=off GOFLAGS='' ALARM_TEST_SEED="${ALARM_TEST_SEED:-185}"
unset NODE_OPTIONS NODE_TEST_CONTEXT HEAP_ONLY ALARM_REGRESSION
export ALARM_SHADOW_PAIRS=15
(cd "$bench" && node alarm-host.js) > "$out/host-control.json"
git rev-parse HEAD > "$out/revision"
for job in fast replica; do
  node "$bench/alarm-checks.js" "$job" > "$out/$job.log" 2>&1 || {
    tail -30 "$out/$job.log"
    exit 1
  }
  trace=$(head -1 "$out/$job.log" | grep -oE '/.*check-'$job'-[a-zA-Z0-9]+/trace.jsonl')
  cp "$trace" "$out/$job.jsonl"
  echo "$job passed"
done
reference="$(dirname "$trace")/reference"
export NODE_PATH="$bench/node_modules"
cd "$bench"
# Evidence on another device keeps its journal off the telemetry disk.
# Set ALARM_SHADOW_EVIDENCE_DIR to a writable directory on that device.
measure() {
  local status=0
  env "${@:2}" node alarm-shadow.js > "$out/$1.log" 2>&1 || status=$?
  local results
  results="$(head -1 "$out/$1.log")/results.json"
  if [[ ! -f "$results" ]]; then
    tail -25 "$out/$1.log" >&2
    exit 1
  fi
  cp "$results" "$out/$1.json"
  echo "$1 exit $status"
  return $status
}
control=0
measure control ALARM_SHADOW_PLACEBO=1 || control=$?
status=0
measure shadow ALARM_SHADOW_PLACEBO=0 || status=$?
cd ../server_realtime_auth
ALARM_LEGACY_ROOT="$reference" ALARM_PAIR_FILE="$out/api.json" \
  node --test --test-name-pattern='paired alarm flood' alarm-regression.js > "$out/api.log" 2>&1
cd ../AdminUI
grid() {
  GRID_SAMPLES_FILE="$out/$1.json" RUNS="$2" node tools/benchmark-alarms.mjs "${@:3}" > "$out/$1.log" 2>&1
}
ALARM_REGRESSION=1 grid interaction 1
grid viewer 7 "$reference/src/AdminUI/dist" dist
HEAP_ONLY=1 grid heap 3 "$reference/src/AdminUI/dist" dist
viewer=0
node tools/compare-alarms.mjs "$out"/{api,viewer,heap,interaction}.json > "$out/comparison.json" || viewer=$?
echo "API and viewer comparison exit $viewer"
cd "$bench"
node alarm-package.js "$out" "$control" "$status" "$viewer"
