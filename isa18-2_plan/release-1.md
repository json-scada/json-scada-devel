# Release 1 candidate — asynchronous alarm issues

## Scope and migration

Deploy the authenticated Node server and the built AdminUI together. This release uses the existing alarmsData feed. It adds no process, alarm engine, SQL service, driver or data processor requirement. Keep the existing live alarm configuration and any site-specific static assets.

1. Back up the current server, static UI and role configuration. If an earlier trial has issue data, drain issue writes and back up all six issue collections, including the sequence counter when present, together as described in `src/server_realtime_auth/README.md`. Keep user IDs stable.
2. Confirm transaction support on the MongoDB replica set, majority writes and permissions to create collections and indexes. The application creates missing indexes idempotently on the first issue write. Compare the resulting indexes to `docs/schema.md`. Do not rerun the full database seed on an existing site.
3. Stage the replacement `src/server_realtime_auth` with its lockfile and run `npm ci --omit=dev` there. Stage `src/AdminUI/dist` in full, preserving site overrides. Retain the previous pair for rollback. Restart all authenticated server instances with the issue switches off. Verify live list, audio, filters and acknowledgement in a test environment.
4. Assign explicit report, triage, investigation, review and audit rights to the appropriate station-scoped roles. Verify assignments using separate operator, investigator and reviewer accounts. Existing roles receive no automatic grants. Fresh seed grants are a separate installation path.
5. In staging, enable `JS_ALARM_ISSUE_MANAGEMENT=true` and `JS_ALARM_ISSUE_REPORTING=true` on every authenticated instance and restart. Use a synthetic occurrence to confirm receipt recovery, exact source identity, history, independent review and continued live operation. Check the audit health endpoint. Keep the switches consistent across nodes.
6. Obtain site acceptance before rollout. A reviewer must establish source continuity, delivery and impairments separately. Fewer retained rows cannot establish improvement on their own.

## Rollback

Set `JS_ALARM_ISSUE_READ_ONLY=true` across instances and restart to preserve authorized queue and receipt reads while stopping mutations. Drain in-flight requests and verify the last accepted receipt and history version. Turn both feature switches off to hide the entry points. If necessary restore the previous server and complete static build together. Keep issue collections, indexes, identities and backups intact. Re-enable only after verifying scoped reads and recovery. If the shared database itself fails, normal SCADA database recovery applies.

## Local qualification results

Reference commit `74e6e5dc` and the candidate were tested on the same host. The 12 functional tests and separate paired API test passed. Both mixed-version browser combinations polled live alarms without issuing case requests. The isolated replica set recorded no issue-induced writes to live collections, including the audible alarm point. A simulated return to normal and a separate acknowledgement left case history unchanged.

The first seven timing pairs exposed an unchanged-refresh regression (86.56 ms reference, 109.03 ms candidate). Comparing raw occurrences before allocating display rows removed that overhead. The table uses the final comparison. The comparator also rejected the original samples on replay.

| Metric | Reference median | Candidate median | Change | Allowed increase |
|---|---:|---:|---:|---:|
| `readMs.p95` | 49.52 | 50.32 | +1.62% | 20% |
| `readMs.p99` | 58.78 | 59.39 | +1.04% | 20% |
| `ackMs.p95` | 18.3 | 17.62 | -3.69% | 20% |
| `ackMs.p99` | 31.1 | 20.54 | -33.94% | 20% |
| `scanned` | 11202 | 11262 | +0.54% | 10% |
| `docsExamined` | 11102 | 11157 | +0.50% | 10% |
| `firstFrameMs` | 881.3 | 895.4 | +1.60% | 20% |
| `repeatMs` | 106.07 | 92.14 | -13.13% | 20% |
| `updateMs` | 189.49 | 178.23 | -5.94% | 20% |
| `scrollMs` | 1033.51 | 1048.63 | +1.46% | 20% |
| `aggregateMs` | 175.59 | 124.7 | -28.98% | 20% |
| `historyMs` | 238.11 | 207.1 | -13.02% | 20% |
| `heapMiB` | 15.99 | 16.04 | +0.30% | 10% |

The measurements and query plan are in `phase-d-results.json`. The local package in `bin/isa18-2-release-1-rc.tar.gz` contains the server source, dependency lockfile, static build and release evidence. Verify `SHA256SUMS` after extracting into an empty staging directory. This is a component update for an existing installation.

## Reproduce the release checks

Run against an isolated local Docker daemon with MongoDB 8, Node.js, Chromium and Playwright Core. The suite creates disposable replica sets with synthetic users and enables test commands only inside those containers. Never point the suite at a site database. From the repository root, install server and UI dependencies first. Set `NODE_PATH` to the directory containing Playwright Core if installed outside the repository. These commands assume Linux and the same lockfiles as the reference revision.

```sh
set -eu
root="$PWD"
out=$(mktemp -d)
export ALARM_LEGACY_ROOT="$out"
git archive 74e6e5dc src/server_realtime_auth src/AdminUI > "$out/reference.tar"
tar -xf "$out/reference.tar" -C "$out"
mkdir -p "$out/src/custom-developments"
for part in server_realtime_auth AdminUI
do
  cmp "src/$part/package-lock.json" "$out/src/$part/package-lock.json"
  ln -s "$root/src/$part/node_modules" "$out/src/$part/node_modules"
done
(cd "$out/src/AdminUI" && npm run build)
(cd src/AdminUI && npm run build)
cd src/server_realtime_auth
ISSUE_UI=1 node --test alarm-regression.js app/services/ldap.test.js
ALARM_PAIR_FILE="$out/api.json" node --test --test-name-pattern='paired alarm flood' alarm-regression.js
cd ../AdminUI
ALARM_REGRESSION=1 RUNS=1 GRID_SAMPLES_FILE="$out/interaction.json" node tools/benchmark-alarms.mjs
RUNS=7 GRID_SAMPLES_FILE="$out/viewer.json" node tools/benchmark-alarms.mjs "$out/src/AdminUI/dist" dist
HEAP_ONLY=1 RUNS=3 GRID_SAMPLES_FILE="$out/heap.json" node tools/benchmark-alarms.mjs "$out/src/AdminUI/dist" dist
node tools/compare-alarms.mjs "$out/api.json" "$out/viewer.json" "$out/heap.json" "$out/interaction.json" > "$out/results.json"
```

## Interpreting the evidence

- The API comparison alternates five pairs on the same host. Each process handles 100 sequential list and acknowledgement pairs against a burst of 100 demands. The candidate also runs a queue search and evidence query every 20 iterations. Database counters include the extra work. The test separately blocks all four issue slots, rejects overflow and checks the live list and ACK before releasing the slots.
- Browser timing uses seven alternating pairs with 5,000 simulated live rows and 2,500 historical rows. Heap runs are separate. The interaction run checks exact write targets, server correction of a local acknowledgement, changes in hidden aggregate rows, keyboard controls and audio requests.
- The real browser workflow uses separate reporter, investigator and reviewer sessions. It inserts a newer row after selecting #70821. AM-142 identifies the walkthrough. Tests use the generated reference and the exact BSON occurrence ID. A lost response must recover one receipt and one creation entry.
- The results file stores legacy samples first and candidate samples second. A nonzero comparison exit requires investigation. Review the Phase A tolerances before changing them. These local measurements do not certify site load capacity, physical annunciation, or production recovery.
