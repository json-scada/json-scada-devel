# DOX: src/benchmark — Realtime Data Path Benchmark (Node.js)

## Purpose

Automated throughput and latency benchmark of driver -> MongoDB -> data processor on a throwaway MongoDB
replica set in Docker, for several database sizes. IEC 104 supports change stream and TTL source queue modes. DNP3 and OPC UA use change streams.
`README.md` is the user reference (options, procedure, result columns).

## Ownership

- `alarm-release.sh` runs sequential candidate checks. `alarm-package.js` stages the versioned component bundle under `work/release-*`. Extract the candidate README from the marked section of `docs/isa18-2/implementation.md` and source saved measurements from `docs/isa18-2/evidence/`. Include the replay delta, sanitized traces and both failed and passing comparisons. Use `alarm-evidence.js` to allowlist numeric API and viewer samples. Replay both comparisons from the extracted archive. Keep site configuration, fault binaries and automatic activation out.
- `alarm-checks.js` runs the fast and replica suites locally and in the alarm management workflow. The replica suite extracts the pre-alarm-management reference revision into its `work/check-*` directory and fails when its lockfiles differ from this checkout. Keep the fast suite Docker-free and the replica suite on generated loopback instances. Use Node 26.15 or later for seeded test order.
- Preserve the build revision, seed, ordered operations and failed source locations in `work/check-*/trace.jsonl`. Upload only this trace. Exclude configs, credentials, request bodies, browser storage, raw assertions and database dumps.

- Owns `run-benchmark.js` (orchestration, seeding, measurement, report), `package.json`
- `alarm-ledger.js` owns the independent burst oracle and measurements. Compare original operations through an end marker after drain, preserving order per writer. Keep TTL queue coverage legacy-only and shadow evidence on the isolated replica set.
- `alarm-faults.js` owns the K3 shadow fault matrix. Use only the `shadowfault` test build and the disposable evidence replica set. For inconsistent restores verify refusal before any projection, unchanged evidence and cursor, then compare repaired recovery with the K2 oracle. Stop every shadow process after each scenario.
- Owns the standalone Phase F capture experiment in `alarm-capture.js`. Keep the fixture, failure injection and measurements isolated from both deployed processors.
- Owns `alarm-shadow.js` and its paired processor measurements. Keep the same replica topology and workload for both legs. Confirm every warm-up input was received and processed before resetting timed counters. Gate shadow effects with the paired Hodges-Lehmann estimate and Bonferroni-corrected Wilcoxon bound over at least 15 pairs, never medians of a few per-window tails. Keep the A/A control (`ALARM_SHADOW_PLACEBO=1`) in the release run; a control regression makes the result inconclusive, never a pass. Use `alarm-qualification.js` to require the full simultaneous interval within budget and 1,960/s in every accepted window. Failures and inconclusive runs both block release. Never change a budget without recording an A/A calibration. For Phase G vary the shadow reader. For Phase H keep it running in both legs and vary only the separate action workload. Record configuration inspections, silence and control actions separately from acknowledgements for the optional Phase H loads. Use fresh local containers and a dedicated test store. Never accept external connection strings.
- Protocol components are the load generator and client in [iec60870-5](../iec60870-5/AGENTS.md), [dnp3-go](../dnp3-go/AGENTS.md) and [OPC-UA-Client-Go](../OPC-UA-Client-Go/AGENTS.md). All use the same data processors ([Go](../cs_data_processor-go/AGENTS.md), [Node.js](../cs_data_processor/AGENTS.md)).
- Not part of any installer, image or service: a development tool only

## Local Contracts

- Exercise shadow diagnostics with the evidence URI alone before or after timed windows. Check read-only behavior, journal gaps, failed projection recovery, drift, leader changes and terminal input gaps.
- The capture experiment accepts no external database. Use a fresh loopback-only Docker replica set with a small oplog for forced election and rollover. Keep all files under `work/capture-*`. Compare the generator ledger and both processors independently, including legacy output invariance across replay.
- Everything the runner creates goes under `--workdir` (default `work/`, gitignored): binaries, logs, `json-scada.json`, SQL files, results. Never write SQL files into the repository's `sql/` folder: the Go processor gets `JS_CSDATAPROC_SQL_FILES_PATH`, the Node.js processor runs from `work/run/node` (it writes to `../../sql/`)
- MongoDB runs in the `--container` container (removed and recreated per size and image; removed at the end unless `--keep`), on `127.0.0.1:--mongo-port` with the `supervisord.conf` `mongod` settings; keep them in step with that file. Every `--mongo-image` (shortcuts in `IMAGES`, such as `percona`) must accept those settings and ship `mongosh`; `IMAGE#inMemory` (Percona's in-memory engine) replaces the WiredTiger cache and `journalCommitInterval` with `--inMemorySizeGB` and initiates the replica set with `writeConcernMajorityJournalDefault: false`
- With `--mongo-url` the runner never touches containers (only a throwaway `--tools-image` one for `mongosh`) and drops only a database holding its `benchmarkInfo` marker: never weaken that check, the URL can be a production server. Credentials appear only in `work/json-scada.json`; console and results use `redact()`
- Seed supervised tags with the protocol-specific source addresses used by the measured client. DNP3 uses consecutive TCP ports and a separate connection number per simulated outstation. Each station has at most 50,000 inputs and each input family starts at index zero. OPC UA uses one endpoint with numeric nodes in namespace 1 starting at 1000. The generator and seed use the same point order so every reported value maps to a unique tag ID.
- The driver must start only after the processor reports `processActive` in its metrics (it reads changes only once active); otherwise the initial values are never processed and show as wrong final values
- "Processor idle" (`settle()`) means no progress on any monotonic counter (received, processed, not changed, documents written) for 3 s, and during initial acquisition also processed + not changed >= the number of points: in queue mode the processor reads far ahead of handling, and it can sit idle while waiting for the queue collection, so `changesReceived` alone declares it done too early
- OPC UA startup begins settling after the server registers all monitored variables. Its sent rate counts submitted changes because the server can combine changes to one variable before publishing.
- For DNP3, the sent count represents confirmed events. Stop generation and wait for pending confirmations before checking processor idle and comparing final values.
- Result columns come from the processor metrics JSON (`/metrics`), whose names both processors share; a renamed metric is a change here too

## Work Guidance

- A wrong final value is a finding: inspect `work/logs/mismatches-*.log` (`--keep` leaves the database for queries) before blaming the product; the load generator or the runner can be the cause

## Verification

- Timed reports use 260 bursts, 20 to fill the pipeline and 240 steady. Managed runs keep 160. Historical reports keep 80.
- Results record `storage` for both replica sets. The release decision refuses memory-backed telemetry and differing control and shadow placement. Use `ALARM_SHADOW_TELEMETRY_DIR` on tmpfs only for diagnosis.
- L11 retains request and response timestamps and processed counters at burst 20 and the last boundary, including rejected pairs. Replay raw rates before qualification. Preserve historical reports without timing fields, but require timing version 1 for new packages.
- Keep `alarm-review.js` offline. Replay L8 measurements and validate both L9 runs against the same reference and archive digest. Recovery success cannot override a performance block. Use only repository code for replay.
- Run `node --test alarm-qualification.test.js` for interval boundaries, evidence validation and rc.3 replay.
- Run `npm run alarm-release` only on a different, idle Linux host after independent L13 confirmation. Set `ALARM_HOST_CONTROL` to the control results. Keep the floor check independent of latency and verify the same Docker and storage fingerprint before release, at assembly and during replay. Verify the extracted hashes, startup refusals and manifest. Preserve a nonzero exit for a blocked candidate.
- Run `node alarm-checks.js fast` and `node alarm-checks.js replica` here. Set `ALARM_TEST_SEED` to repeat an order. Keep the two-processor recovery trace in integration mode and performance thresholds in the separate paired benchmark.

- From `src/server_realtime_auth`, run `ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js` without competing tests. Preserve failed comparisons and report processor latency and throughput separately.
- `node --check run-benchmark.js`
- `node --test alarm-ledger.test.js` checks the oracle without Docker. Run `npm run alarm-ledger` separately on Linux for the six indexed burst cases. Keep raw traces local.
- `npm run alarm-faults` crashes and pauses the shadow at each pipeline boundary for both processors. The replica suite runs it.
- `npm run alarm-capture` checks six processor/path combinations, transactional recovery, leader fencing, lost history and capture cost.
- `npm run alarm-shadow` tests both processors, approval bindings, restart, projection replay, stale ownership, evidence gaps, end-to-end latency and throughput.
- `npm run quick` (10k IEC 104 tags, both modes; expects 0 wrong final values and 0 dropped at 2k values/s)
- `node run-benchmark.js --protocols dnp3 --sizes 200000 --rates 1000 --duration 10 --warmup 3` checks every startup value and the final event values across four DNP3 connections.
- `node run-benchmark.js --protocols opcua --sizes 200000 --rates 1000 --duration 10 --warmup 3` checks all initial values and the final changes on one OPC UA endpoint.

## Child DOX Index

None.
