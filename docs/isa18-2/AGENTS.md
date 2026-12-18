# ISA-18.2 alarm management

## Purpose

- Guide teams through current alarm workflows and keep design and qualification records separate from operating instructions.

## Ownership

- Keep implemented controls and permissions in the opening sections of `README.md` and the offline `alarm-management-walkthrough.html`. Label proposed screens separately. Use the disposable browser fixture for screenshots (AM-1) and AM-142 for the design example. Runtime contracts remain with their source components.
- Keep site planning, proposed screens, engineering phases, capture decisions and release procedures in [one implementation plan](implementation.md). Map engineering dependencies and tests to the site backlog in section 10. Keep editable designs and rendered images in `mockups/`.
- Preserve individual JSON inputs in `evidence/` for automated replay. Update the measurement index when adding records. Keep the candidate README markers and heading levels in sync with the benchmark packager.

## Local Contracts

- Alarms Viewer serves realtime operation. Alarm Management has its own UI for asynchronous investigation, corrective work and verification.
- Document packaged alarm features as enabled by default and disabled per variable. Present the shared `alarm_reporting` database as the default and a separate reporting replica set as the recommended option. Component READMEs own the variables and commands.
- Reporting or resolving an issue must leave live alarm state unchanged. Acknowledgement and return to normal must leave investigation status unchanged.

- Phase E records policy references and responses per definition revision. Keep the effective pointer untouched during staging. Report assessments as retained occurrence evidence with unknown delivery coverage.

## Work Guidance

- Keep occurrence IDs, issue references, times, example metrics and role boundaries consistent across the walkthrough, plan and visuals.
- Use synthetic examples. Keep these materials independent of any live SCADA installation.

## Verification

- For L13, keep the decision, confirmation rule and both failed controls, `phase-l13-control.json` (shared disk) and `phase-l13-control-ssd.json` (separate SSD). Do not repeat the control on that host. Build no rc.5 archive until a control on a different host meets the rule. Preserve independent confirmation separately from the release control and require the same storage placement.
- For L12, keep `phase-l12-results.json` diagnostic. Never change the throughput floor or window length without a recorded decision made before new release measurements.
- For L11, preserve the paired timing records separately from rc.4. Report absolute floor misses, ambiguous timing and paired uncertainty independently. Keep the same workload and thresholds for both processors. Keep both runs in `phase-l11-results.json`. Never rerun on the same host to select a passing result.
- For L10, verify the L8 performance and L9 recovery records together. Distinguish matching recorded digests from checking the actual archive. Preserve the original candidate status.
- For L9, preserve separate checkout and pinned archive results in `phase-l9-results.json`. Keep single-host election observations separate from site recovery objectives and the L8 release decision.
- For L8, keep the original rc.3 decision and its stricter reassessment separate. Keep the recovered numeric samples in `phase-l8-replay.json` separate from the fresh blocked run in `phase-l8-rc4.json`. Verify both replay commands in each new archive.
- For L5, preserve the baseline and candidate burst measurements separately from K2. Check the full transition order, retry safety, alarm persistence, point latency and achieved input rate for both processors.
- For L6, distinguish read-only production ownership inspection from H6 execution. Require fresh per-node evidence, release qualification and writer fencing before enabling live transfer. Keep discovery out of both processor event paths.
- For L7, keep deadline inspection independent of a cutover plan. Separate read-only production findings from transactional laboratory reconciliation. Verify progress without a viewer, worker restart, overlap and ownership fences.
- For L4, keep workstation and browser monitoring opt-in. Separate automated null-device and browser checks from witnessed physical audibility and fallback tests.
- For L3, distinguish committed presentations from delivery evidence. Test the standalone exporter against a dedicated source secondary and a separate reporting replica, including restart and failed writes.
- For L2, exercise inconsistent restores on the isolated evidence replica for both processors. Preserve the historical K3 report separately.
- For L1, keep action authorization uncached and separate from viewer polling. Test immediate refusal on the current server, reference-server cache behavior and unavailable primary lookups.
- For K5, keep the component candidate section aligned with the packaged compatibility matrix, schema upgrade, rollback and active blockers. Retain the rc.1 processor comparisons, the rc.2 API comparison and the `phase-k5-control`, `-paired` and `-shared` investigation results alongside later evidence. A new candidate number, never a re-run, supersedes a blocked candidate. Assembly never authorizes deployment.
- For K4, run the reference server unmodified. Separate its documented legacy answers from defects. State cache and revocation bounds measured for session changes.
- For K3, retain `faults.json` from `npm run alarm-faults` in `src/benchmark` as `phase-k3-results.json`. Keep shadow pipeline faults separate from managed acknowledgement coverage. State the shortened transaction lifetime of the test store.
- For K2, retain the six-case `summary.json` from `npm run alarm-ledger` in `src/benchmark` as `phase-k2-results.json`. Distinguish point latency from alarm persistence and burst correctness from deployment qualification.
- For K1, keep fast checks and disposable replica integration independent. Tie replay evidence to the actual revision, seed and ordered steps. Keep timing qualification separate.
- For J5, document the scope and freshness of shadow readiness, the bounded drift sample and the distinction between private projection and operator delivery. Keep diagnostics outside processor measurement windows.
- For J4, distinguish portable configuration from recovery of engineering, shadow and reporting databases. Document the quiescent boundary, actual replay and limits of synthetic fencing evidence.
- For J3, verify forward and reverse transfers on the isolated H6 replica set. Keep simulated writer fencing and receipt reconciliation separate from live qualification under J2.
- For J1, keep the packaged runtime shadow-only. Check disabled startup independently of the paired comparison and distinguish cross-builds from native installs.
- For I4, distinguish saved reporting evidence from export-time register and issue history. Verify scope, missing records, delivery redaction, read-only downloads, size rejection and offline integrity checks.
- For I3, verify station scope on every read and handoff, preserve the selected calculation across corrections, and keep performance evidence separate from legacy point histories.
- For I2, state interval alignment, threshold equality, carry-in, denominator and missing-data rules. Verify per-position formulas against hand calculations and preserve earlier results on correction.
- For I1, verify the report checkpoint and counts against an independent fixture and a clean rebuild. Distinguish explicit delivery receipts from H4 presentation evidence. Keep the worker outside alarm processing.
- For H5, distinguish guarded write paths from changes detected at inspection. Verify closed issues leave both release pointers untouched, and label the simulated readiness and private activation boundary. Keep automatic creation and direct database writers outside the trusted manifest.
- For H4, verify shelf expiry, uncertain mode evidence and overdue service independently. Check replay, station rights, owner changes and handover in the private ledger. Keep fixture inputs and request-time reconciliation distinct from continuous operation.
- Distinguish H3 test tone delivery from verified physical audibility. Keep station and position silence evidence separate from global point −1 behavior.
- Phase H evidence must distinguish private test acknowledgements from live ownership. Measure both unchanged processors with identical shadow capture in each leg. Keep any latency or throughput regressions visible and leave live activation disabled.
- `alarm-benchmark.json` records the Phase A reference environment, measurements and proposed comparison tolerances. Reproduce the fixtures and comparison method in phase A before evaluating another build.

- Run `node docs/check-links.mjs` from the root after Markdown changes. Verify the offline walkthrough and run the benchmark qualification tests after moving evidence.

- Phase C uses the authenticated browser regression in `src/server_realtime_auth/alarm-regression.js` for the AM-142 walkthrough. Keep its source counts and independent review checks aligned with the visual examples.

- Keep the Release 1 section and `phase-d-results.json` together. Use `tools/compare-alarms.mjs` in AdminUI with fresh paired measurements. Keep the Phase A reference separate from candidate results.

- Keep the Phase F decision in the implementation plan aligned with `phase-f-results.json` from `npm run alarm-capture` in `src/benchmark`. Separate fixture recovery from production qualification.

- Keep Phase G measurements tied to the tested enrollment and offered load. Report both processor implementations, shadow-off and shadow-on latency and throughput, and any regressions. Never infer zero production impact from a local comparison.

## Child DOX Index
