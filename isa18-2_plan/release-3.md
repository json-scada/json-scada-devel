# ISA-18.2 component candidate 3.0.0-rc.5

**For isolated evaluation only, not for deployment.** `manifest.json` records the candidate status and any performance failures. rc.1, rc.2 and rc.4 remain blocked. This package supports isolated evaluation with an existing JSON-SCADA installation. Both data processors retain live ownership. No released writer qualifies for managed takeover. The package neither installs services nor activates features. It makes no site acceptance or standards certification claim.

## Compatibility matrix

| Component | Included or required | Tested boundary |
|---|---|---|
| Authenticated server and AdminUI | Server source and npm lockfile, compiled static UI | Node 26.15, MongoDB 8 replica sets and Chromium on Linux. Keep site configuration separate. |
| Older server and viewer | Reference revision `74e6e5dc` for replay | Both viewer combinations and both servers on one disposable database. Older clients address points, ignore occurrence IDs and cannot operate private managed state. |
| Go and Node.js processors | Separate installation, benchmarked from the checkout | Legacy streams, batch lookup and TTL queue. No managed writer capability. |
| Shadow comparison | `bin/linux-amd64`, `bin/linux-arm64`, `bin/windows-amd64` | Linux x64 exercised locally. ARM64 and Windows are cross-builds only. Whole supervised source updates only. No queue enrollment. |
| Reporting and audit | Separate Node worker and audit verifier in the server directory | Dedicated reporting store and separate read-only API account. Opt-in reporting exporter. No scheduler. |
| Managed controls and transfer | Test-only server paths and rehearsal CLI | Disposable laboratory only. No live acknowledgement, audio, suppression or ownership transfer through these paths. |

List polling and older servers may cache rights for ten seconds. Current alarm actions recheck the session and authority on the primary. Shared sessions require a common protected `JS_JWT_SECRET`. Recheck roles and station scope on each server. The two-station laboratory checks three positions with synthetic owners. Physical annunciation, actual mixed-writer handover, native installer upgrades and production failover remain unqualified.

## Verify and stage

1. Verify the adjacent archive checksum with `sha256sum -c isa18-2-3.0.0-rc.5.tar.gz.sha256`. Extract into a new empty directory. Inside the extracted version directory run `sha256sum -c SHA256SUMS`. Inspect `manifest.json` and its performance failures. Checksums detect corruption. They provide no publisher authentication.
2. Use isolated staging copies of the engineering, reporting and evidence databases. Quiesce writers and verify separate backups before any migration. Keep previous server, UI, role assignments and site configuration together. See the recovery procedures in `src/backup-mongo/README.md` and `src/server_realtime_auth/README.md`. Never reseed an existing database.
3. Run `npm ci --omit=dev` in the staged server and backup tool directories. Stage the complete `src/AdminUI/dist` alongside the matching server. Review local viewer configuration, authentication settings and static overrides before replacement. Leave all optional alarm flags and URIs unset.
4. From `src/server_realtime_auth`, set `JS_ALARM_SCHEMA_URI` privately to the matching staging database and run `node alarm-schema.js --dry-run NAME`. Review duplicates, indexes, writer roster and conflicts. Apply with `node alarm-schema.js --apply NAME` only after reviewing a clean preflight. Repeat the dry run. Use each database's own URI. Engineering holds the issue counter, register and audit indexes. `alarm_reporting` holds reporting data and `alarmShadow` holds private evidence. The marker is `alarmSchemaVersions` version 1. See `docs/schema.md` and the server's `app/services/alarm-indexes.js`.
5. On the engineering copy `node alarm-schema.js --check-managed NAME` must refuse with exit 2. Never bypass this refusal. Verify legacy lists, station scope, beep and acknowledgements with optional features off. The separate issue switches and register permissions are documented in the server README. Investigation must leave live state unchanged.
6. For a manual comparison use only the binary matching the isolated host. Follow `src/alarm-management-go/README.md`. Require a dedicated non-voting priority-zero secondary, separate compute and independent evidence replica set. The templates contain synthetic bindings. Keep credentials external and avoid automatic restarts. Never share the processor host or storage.

## Rollback

Stop the optional comparison and reporting jobs. Set `JS_ALARM_ISSUE_READ_ONLY=true` on every staging server, restart and drain pending requests. Verify the final issue receipt and audit trail. Disable issue, register and performance access. Restore the previous server and static assets together with their configuration. Retain collections, counters, schema markers and indexes. Verify legacy reads, acknowledgement, audio and station scope again. If data recovery is needed, follow the separate store recovery procedure and check evidence continuity before restarting any job.

### Qualification boundary

The L9 rehearsal ran the original checksum-verified rc.4 archive on a disposable three-voter engineering replica set. The same authenticated session recovered AM-1 after primary loss. AM-2 replicated after the former primary rejoined. An empty restore target recovered both receipts and issued AM-3. The prior server, viewer and role resumed legacy operation without discarding the issue history or upgraded schema. See `phase-l9-results.json` in the planning folder and the upgrade and primary loss rehearsal in the current server README. This follow-up evidence is external to the original archive.

This single-host exercise leaves production failover, installer upgrades and performance qualification open. The rc.4 archive remains blocked.

## Evidence and replay

rc.5 assembly requires version 1 timing records for both control and shadow runs. The gate uses unrounded rates and checks the range implied by each pair of counter request and response times. A window crossing the throughput floor is inconclusive. See the processor isolation section in the benchmark README for counter and replay details. The new format cannot qualify an older archive retroactively.

The gate introduced in rc.4 requires each accepted window to sustain 1,960 updates/s. Simultaneous paired confidence intervals must establish the −2% rate and +20% latency limits. A crossing interval or an unsuccessful A/A control leaves processor qualification inconclusive. Both failure and uncertainty block assessment. Read `performanceStatus` in the manifest and `evidence/qualification.json` for the reasons.

After verifying checksums run `node evidence/compare-alarms.mjs --replay` and `node evidence/alarm-qualification.js` from the extracted directory. The first reconstructs the 13 comparisons from numeric samples, including all 1,000 read and 1,000 acknowledgement durations per side. The second recomputes the paired bounds, floor violations and decision. Replay success verifies reproducibility even for blocked candidates.

The saved rc.3 run missed the floor twice with shadow on and once without a reader in the A/A control. Its L8 reassessment is inconclusive. `evidence/phase-k5-rc3.json` preserves the historical report. `evidence/phase-l8-replay.json` adds the recovered numeric inputs and reassessment, separate from this candidate's measurements.

rc.1 was blocked on its processor comparison. Its screen took medians of per-window p99 over five pairs and required 1,960 updates/s in every window. The initial run reported Go receive p99 +92.16% and Node.js +21.23% against a 20% limit, and one Go window at 1,901 updates/s. The repeat reported Go receive p99 +32.21%, and three windows fell below the floor, two of them with shadow off. `evidence/phase-k5-initial.json` and `evidence/phase-k5-repeat.json` retain both runs.

The investigation found no measurable shadow effect. The failures came from the screen:

- The old rate counted from an empty pipeline to the window end, charging pipeline fill as lost throughput. The rate now counts from burst 20 to the window end.
- Host stalls of 300–700 ms land on either leg at random. An A/A control with the shadow reader stopped in both legs exceeded the old limits: with 15 pairs, Node.js receive p99 rose 28.7% and one window ran at 1,812 updates/s.
- Five pairs cannot separate a 20% tail change from that noise. The processors expose only percentiles, so pooled histograms are unavailable.

rc.2 and rc.3 ran 15 alternating pairs per processor. The gate pairs adjacent windows and estimates the on/off change as the Hodges-Lehmann median of the log ratios. A metric fails only when the estimate exceeds its unchanged budget (rate −2%, latency +20%) and the one-sided Wilcoxon bound, Bonferroni-corrected over eight metrics at 5%, excludes no change. Each leg's median rate must reach 1,960 updates/s. Each window must offer 1,980 updates/s; otherwise the load generator fell behind and the pair is repeated, at most three times per processor. Across the investigation such windows occurred twice with shadow on and twice with shadow off. The release run starts with an A/A control: a control regression makes the result inconclusive and keeps the candidate blocked.

| Run | Processor | Rate | End-to-end p99 | Receive p99 | Regression |
|---|---|---:|---:|---:|---|
| A/A control, `phase-k5-control.json` | Go | −0.20% | −2.91% | −13.08% | None |
| A/A control | Node.js | −0.69% | −10.01% | −6.17% | None |
| Shadow, evidence on a separate SSD, `phase-k5-paired.json` | Go | −0.01% | +0.69% | +3.30% | None |
| Shadow, separate SSD | Node.js | −0.32% | −1.30% | −3.76% | None |
| Shadow, evidence on the shared disk, `phase-k5-shared.json` | Go | −0.35% | −1.30% | −5.48% | None |
| Shadow, shared disk | Node.js | +0.69% | +2.62% | +9.67% | None |

Values are paired estimates. Every accepted window in these three runs handled all 8,000 updates without errors or drops. The paired SSD run repeated one Node.js pair. Applied to the earlier 15-pair A/A run, the new gate flagged Node.js receive p99 at +39% with a bound of +3.5% although no shadow ran. One paired run on a shared host can still raise a false alarm, so repeat a flagged result with its control before drawing conclusions. Neither run isolates the cost of adding the secondary. Evidence on a separate device is optional on this host but recommended where the telemetry journal shares a busy disk.

The K2 burst sent 1,024 transitions to one contact in 0.8 seconds. Alarm insert p99 reached 11–18 seconds in every capture mode, including the queue mode without the shadow reader. The earlier processors drained their alarm queue at roughly 55–90 inserts per second. The L5 changes batch ordered alarm writes. See `evidence/phase-l5-results.json` for the separate burst comparison. The 8,177-change overcount seen before the warm-up drain check remains unexplained. Shared-host results cannot guarantee production throughput.

rc.2 passed the functional jobs, its control and the processor gate, with no regression and the largest estimate at Node.js receive p99 +15.55%. Its API comparison then blocked it. Acknowledgement p99 rose 62.47%: the median of five per-round p99 values went from 19.76 to 32.10 ms. Each round's p99 over 100 requests is its second slowest request. Both sides alternated between about 18 and 33 ms: the older server in two of five rounds, the candidate in three. rc.1 had measured −16.23% on the same metric. `evidence/phase-k5-rc2-comparison.json` keeps the samples. From rc.3 the paired API test runs ten rounds and records every request duration. Read and acknowledgement p95 and p99 come from 1,000 pooled requests per side, so p99 rests on the ten slowest. The 20% budgets are unchanged. Two standalone runs of that comparison measured acknowledgement p99 −4.50% and −8.84%, and read p99 +7.32% and +5.40%.

- `evidence/control.json` and `evidence/shadow.json` hold this candidate's own release-run control and comparison.
- `evidence/comparison.json` compares API, query load, viewer timing and heap with the older revision using the tolerances in `evidence/alarm-benchmark.json`. Inspect the paired samples and failures. The K2 and K3 files retain earlier burst and crash results with their own provenance.
- Read the first record of `evidence/fast.jsonl` and `evidence/replica.jsonl` for each replay command, revision and seed. Use a separate clone with full history at that revision. If present, apply `evidence/replay.patch` there with `git apply`. It supplies the uncommitted test and implementation changes for these checks. Install locked dependencies as described in `src/benchmark/README.md`. Run the recorded commands from the clone root. Run `npm run alarm-release` from `src/benchmark` to repeat packaging. Scheduling, generated identifiers and timing vary between runs.
