# JSON-SCADA alarm management software development plan

**Start with a single end-to-end feature.** Select an existing alarm occurrence in Alarms Viewer, send a report and retrieve the resulting issue in a separate Alarm Management page. Prove that the report leaves the live alarm untouched. Build assignment, investigation and verification on that foundation.

This backlog is for backend, frontend, database, runtime, test and build engineers. Each checkbox is proposed development work. Each phase ends with a reproducible software check. Site configuration, operator training, commissioning and authorization to change live operation remain in `ISA18_2_ALARM_MANAGEMENT_PLAN.md`, sections 3 and 9–13. Use synthetic inputs and isolated databases throughout development.

## Build order

| Phase | Depends on | Engineering owner | Mergeable result | Main plan package |
|---|---|---|---|---|
| A | None | Test and API | Legacy regression fixtures and feature boundaries | 0, 1 |
| B | A | MongoDB and Node.js | Issue persistence, authorization and API | 1A |
| C | B contracts | Vue | Report form, queue and issue detail | 1A |
| D | B and C | Integration | Release 1, asynchronous issue tracking | 1A |
| E | D | Backend and Vue | Release 2, definition register and revision review | 3, early 8 |
| F | A | Processor developers | Capture benchmark and architecture decision | 2 |
| G | E and F | Runtime | Deterministic shadow engine | 4 |
| H | G | Server, runtime and Vue | Managed actions, viewer projections and audio | 5–7 |
| I | H | Data engineering | Rebuildable metrics and evidence exports | 8 |
| J | H | Platform developers | Service packaging, upgrade and recovery tools | 9 |
| K | I and J | Test automation | Release 3, managed runtime release candidate | 9, test support for 10–11 |
| L | K | Server | Operational review follow-up | 5–7 |

Develop C against the B interface fixtures while persistence is under development. F can run independently of B–E. If capture proves impractical, ship releases 1 and 2 with the existing processors. I and J can proceed in parallel. New identifiers below are proposed names. Existing paths identify integration points.

## A. Protect the existing alarm path

- [x] **A1** Build a disposable MongoDB replica-set fixture from `mongo_seed/b_create-db.js`. Seed two stations, restricted and unrestricted users, a report-only user and a reviewer. Map display reference #70821 to a real BSON ObjectId. Include returned unacknowledged and active acknowledged rows, deleted tags and reused point keys.
- [x] **A2** Add regression cases around `src/server_realtime_auth/app/services/alarm-list.js`, `index.js` and `graphql-server.js`. Pin active-or-unacknowledged selection, station filtering before limits, historical behavior, occurrence and point acknowledgement and digital event reset.
- [x] **A3** Extend the AdminUI viewer test harness with a changing row order, a limited result set and an unavailable issue endpoint. Capture current Normal, Aggregated and Historical modes, F8 scope, selection and sound behavior.
- [x] **A4** Record baseline query plans, request counts, p95 and p99 live read and acknowledgement latency, refresh cost, heap and database load. Store fixture size, test hardware, versions and repeat count. Define regression tolerances in the benchmark configuration before comparing branches.
- [x] **A5** Specify independent capabilities for issue reporting, management pages, register editing and runtime mode. Default existing installations to legacy behavior. A missing capability on an older server hides the associated controls. Client visibility never grants server access.

**Merge check** — Run the suite against the unmodified legacy paths. With every added feature disabled, the viewer makes no issue requests and existing API responses, processor outputs and audio behavior remain unchanged.

### Reproducing the legacy baseline

1. In `src/server_realtime_auth` with dependencies installed and local Docker available, run `ALARM_BASELINE=1 node --test alarm-regression.js`. The suite starts an isolated MongoDB 8 replica set and authenticated API. The synthetic reporter and reviewer have no live acknowledgement rights. Actual issue permissions belong to B. The digital event fixture uses the #70821 reference to test reset behavior.
2. In `src/AdminUI`, build with `npm run build`. Use the Playwright and Chromium setup in `tools/benchmark-alarms.mjs`. Run `ALARM_REGRESSION=1 RUNS=1 node tools/benchmark-alarms.mjs` independently. The stub returns 503 for issue requests. Missing capabilities must yield zero such requests. Playback assertions check browser audio calls, not physical speakers.
3. With regression mode unset, run `RUNS=3 node tools/benchmark-alarms.mjs` and separately `RUNS=3 HEAP_ONLY=1 node tools/benchmark-alarms.mjs`. The viewer figures use simulated responses. API percentiles use real sequential loopback requests over a shrinking list of outstanding occurrences. Database counters cover all activity in the temporary server during the sample.
4. Use `alarm-benchmark.json` as the comparison configuration. The recorded API run is an initial reference. Before comparing changes, collect at least three runs per build on the same host, alternating order. Compare median per-run percentiles for both read and acknowledgement, and median values for the other metrics. Investigate increases above the configured percentages and any change in query plan, acknowledgement targets or legacy issue traffic. These are proposed engineering tolerances, not production latency guarantees.

### Capability contract for subsequent phases

Keep this contract dormant in Phase A. No production schema, endpoint or feature flag is required to run the baseline. In B, extend the authenticated session check with optional server capabilities separate from user rights. Resolve each independently and deny unknown values. Keep the old session fields compatible.

| Proposed capability | Missing or disabled | When enabled |
|---|---|---|
| `issueReporting` | No report control, duplicate lookup or issue request | Allow reporting only with station-scoped report permission, even without management access |
| `issueManagement` | No navigation, route access or background queue polling | Lazy-load the issue workspace for authorized users. Check each read, transition and evidence request on the server |
| `registerEditing` | No register mutation controls or writes | Permit authorized draft changes only. Approval and release need separate rights |
| `runtimeMode` | Legacy detection and acknowledgement | Shadow isolates outputs. Managed mode additionally requires server-confirmed ownership for each point. UI state cannot transfer ownership |

On logout, user change or revocation, invalidate cached permissions and cancel affected queries. During a session outage retain the current live alarm display with a freshness indication. Never switch a managed writer to legacy on a failed browser request. Server-side ownership and the established recovery procedure remain authoritative.

## B. Build the issue service independently of realtime actions

**Primary areas** — `mongo_seed`, `src/server_realtime_auth`, `docs/schema.md` and the MCP schema copies.

### Persistence and API contract

Use the existing server database connection and authenticated route conventions. Keep the issue controller separate from `alarms.controller.js`. Put transition validation in a testable service and database queries in a repository module. The issue repository reads authorized occurrence data and writes only issue-owned records.

| Collection | Data and constraint |
|---|---|
| `alarmIssueCounters` | Database-wide AM sequence. Advance only on committed case creation, including register handoffs. Preserve the counter during backup and restore. |
| `alarmIssues` | Stable ObjectId, sequential number, short reference such as `AM-142`, station, category, status, owner, reviewer, deadlines, version and timestamps. Unique reference and compound indexes supporting station/status/due date and owner/status |
| `alarmIssueReports` | Original actor, submission key, request fingerprint, receipt, occurrence ID and note. The snapshot lives in `alarmIssueEvidence`. Unique actor plus submission key |
| `alarmIssueEvidence` | Issue ID, source identity, time window, coverage, provenance and immutable supporting material. Index issue and observation time |
| `alarmIssueHistory` | Actor, decision, reason, previous and resulting status, issue version and time. Unique issue plus version |
| `alarmIssueNotifications` | Pending notification, recipient, history reference and retry state. Deduplicate per recipient and transition |

Use the authenticated POST route family under `/Invoke/auth/alarmIssues/`. Keep the existing server error envelope and supply stable machine-readable failure reasons. Return UTC timestamps and serialize ObjectIds consistently with the existing alarm list.

| Operation | Required behavior | Failure case to automate |
|---|---|---|
| `report`, `receipt` | Resolve a single authorized occurrence, create or attach a report and return its receipt. Same actor, key and payload returns the original receipt | Reusing the key with changed content fails. Unknown or unauthorized occurrence cannot create a report |
| `list`, `get` | Apply station restrictions before counts and paging. Sort by requested field with unique ID as tie-breaker. Include version and allowed next operations | A restricted user cannot infer hidden items through totals or duplicate suggestions |
| `assign`, `comment`, `link` | Check expected version and actor rights, record a new version and reject duplicate cycles | Two competing assignments produce one success and one conflict without overwriting notes |
| `transition` | Apply the state table in `README.md`. Validate required owner, work references, review evidence and reasons by transition | Reject skipped review, missing evidence, stale version and unauthorized closure |
| `evidence`, `history` | Page only authorized supporting records. Preserve original evidence if linked source rows expire | Missing evidence yields explicit incomplete coverage and blocks claims of verified improvement |

For the first release, constrain a case to one station. Cross-station analysis can link separately authorized cases later. Use atomic version checks and a transaction for the report, case, history and pending notifications. If an insert races a retry, resolve the unique submission key and compare its fingerprint. Return success only after commit. A notification retry must never repeat the original transition.

### Implementation tasks

- [x] **B1** Define separate records for issues, submitted reports, evidence and append-only issue history. Bind a report to source occurrence ID, station, point generation when known, observation window, reporter and submission key. Keep a bounded immutable snapshot so routine history cleanup cannot erase the basis for a decision.
- [x] **B2** Add an idempotent upgrade for existing installations and matching fresh-install seeds. Index unique submission keys per principal, station and status by due date, owner and status, and evidence by occurrence. Test migration twice and on a database with older alarm rows.
- [x] **B3** Define report, search, detail, assign, comment, link duplicate, submit for review, record work, verify, close and reopen operations. Validate expected issue version, actor, allowed transition and required fields. Commit each transition with its audit entry. Return a durable receipt before notifying users.
- [x] **B4** Extend `app/models/role.model.js`, `app/services/user-rights.js`, role seeds and AdminUI role editing together. Separate report-only, triage, investigation, review and audit permissions. Intersect every read and mutation with current station rights. Check linked evidence, duplicate suggestions, counts, exports and notification recipients. A report-only user can retrieve a receipt without seeing restricted case notes.
- [x] **B5** Bound result pages, evidence periods, query times and concurrency. Give live reads and acknowledgements priority under contention. Prevent issue operations from invoking alarm acknowledgement, event reset, silence, suppression, configuration release or device commands.
- [x] **B6** Prepare backup and restoration of issue data and history separately from project configuration import. Expose pending receipt age, failed notifications, concurrency conflicts and unavailable evidence.

**Implementation status** — The service is opt-in. See `src/server_realtime_auth/README.md` for switches, payloads and recovery. The in-app inbox is transactional. Verification uses reviewer attestations. Phase C owns the two UI entry points. B5 has a four-request admission limit, bounded database reads and live-state isolation tests. The contention regression blocks all four issue slots, checks that additional issue work receives `BUSY` and requires a live list and acknowledgement to finish before the blocked reads return. This checks isolation on a disposable replica set. Site capacity testing remains part of rollout.

**Exit evidence** — Server tests show one accepted report after a lost response and retry, a conflict for concurrent owners, rejection after rights revocation and no live document changes from any issue action. Compare fresh and upgraded database indexes.

**Rollback** — Disable issue writes and preserve records for authorized read-only review. Revert application routes if necessary. Leave additive collections intact.

## C. Deliver a complete issue across two UIs

**Primary areas** — `src/AdminUI` viewer, navigation, role editor, locale files and separate Alarm Management pages. Use the five screen designs in this folder as review fixtures.

### Vue component boundaries

| Area under `src/AdminUI/src` | Responsibility |
|---|---|
| `components/AlarmsViewerPage.vue` and `ReportAlarmIssue.vue` | Keep live polling in the viewer. Pass a frozen source identity to the form. Stop report-button clicks from triggering row acknowledgement |
| `router/index.js`, `lib/navItems.js`, `lib/roleRights.js` | Add separate lazy-loaded management routes, sidebar entry and rights checks. Refresh capabilities after identity changes |
| `lib/alarmIssues.js` | Typed operation contracts in the existing JS style, request cancellation, receipt reconciliation and explicit conflict handling. Keep issue requests independent from `opcClient.js` refreshes |
| `AlarmIssuesPage.vue` and `AlarmIssueDetailPage.vue` | Own queue filters, paging, activity history, evidence and review actions. Discard stale responses when navigating between cases |
| `components/RolesManagementTab.vue` and `locales` | Expose only applicable permissions. Supply all new labels, status names and errors in all 13 locales |

- [x] **C1** Preserve the Alarms Viewer route, filters, keyboard behavior and legacy acknowledgement semantics. Add an explicit report control independent of row acknowledgement. In Aggregated mode require selection of a specific occurrence before reporting.
- [x] **C2** Pin the occurrence identity when the report panel opens. Display the attached snapshot, category, optional note and permitted duplicate matches. Keep audio and incoming rows live. Retain an unconfirmed draft within the authorized session and reconcile a lost receipt before retrying.
- [x] **C3** Add a separately authorized Alarm Management navigation entry, queue and issue detail route. Persist filters per user. Provide unassigned, mine, overdue and verifying views with server-side counts, cursor paging and visible data age.
- [x] **C4** Implement assignment, due dates, reassignment history, linked reports, investigation log, source timeline and bounded trend comparison. Preserve the original window when the user adds a new observation. Distinguish unavailable evidence from zero events.
- [x] **C5** Route corrective work to a maintenance reference, procedure review, training action or controlled change request. For release 1, support existing external reference numbers and evidence without depending on automated integration.
- [x] **C6** Capture verification criteria before work starts. Compare equivalent intervals, source continuity, delivery and impairments. Require reviewer disposition, preserve failed checks and support return to owner, duplicate linkage and reopening. Distinguish administrative disposition from verified improvement.
- [x] **C7** Update all supported locales, keyboard focus, right-to-left layout, themes and small screens. Keep the live console open when an authorized user opens an issue in a new tab. Never load investigation queries as a prerequisite for the live list.

**Implementation** — The Alarms Viewer flag opens a report for one occurrence. The authenticated management queue is at `/#/alarm-issues` and case pages at `/#/alarm-issues/<id>`. The report and management switches are independent. The application uses generated case references. AM-142 is the illustrative walkthrough label.

**Reproduce** — Build with `npm run build` in `src/AdminUI`. With Docker, Chromium and Playwright Core available as for Phase A, run `ISSUE_UI=1 node --test alarm-regression.js app/services/ldap.test.js` in `src/server_realtime_auth`. The browser test intercepts static files from the build and drops the first report response after commit. It uses separate investigator and reviewer sessions, verifies receipt recovery, assignment, approval, work recording and closure, then checks the narrow Arabic layout. Run the disabled-feature viewer regression from Phase A separately.

**Exit evidence** — Demonstrate the full AM-142 scenario. The 24-hour report contains 37 occurrences. The later seven-day comparison contains 142 before and 8 after. Show that the reviewer cannot claim improvement from counts alone. A new occurrence remains actionable after AM-142 closes.

**Rollback** — Hide the report entry and engineering pages independently. Preserve access to outstanding work through an authorized export or read-only queue.

## D. Integrate and release asynchronous issue tracking

- [x] **D1** Build a browser test with separate operator and investigator sessions against the seeded server. Select #70821, reorder the grid, submit the pinned occurrence, retrieve AM-142 from another session and verify exact source identity.
- [x] **D2** Interrupt the response after commit, retry and assert one receipt and one creation event. Try simultaneous assignments, role revocation, duplicate linkage, invalid transitions, missing evidence and reopening. Check version history after every operation.
- [x] **D3** Snapshot `alarmsData`, `soeData`, `realtimeData` including point −1 and `commandsQueue` with external producers paused. Exercise all issue mutations. Assert no writes to those collections. Then independently acknowledge and normalize the source and assert unchanged issue status.
- [x] **D4** Run an issue search and evidence query during a simulated flood. Inject slow queries, server errors and unavailable issue storage. Compare live behavior with A4. Verify no unbounded retries or blocking calls on the live refresh path.
- [x] **D5** Test older server with new UI, new server with older UI, upgrade twice, restore issue history and disable the feature after creation. Confirm no new engine, SQL service or processor upgrade is needed for release 1.

**Release 1 candidate** — The local server and AdminUI package, migration instructions in `release-1.md` and measurements in `phase-d-results.json` cover the software checks. External publication and site activation are separate decisions. A failure in issue storage must leave the existing alarm path usable. A rollback preserves all issue data.

## E. Rationalization, controlled revisions and assessment

Maintain definition, revision and change-request services in `src/server_realtime_auth` and lazy-loaded register and comparison pages in AdminUI. Keep stable definition IDs independent of tag names. Store approved revisions immutably and maintain a separate effective revision pointer. Reuse B permissions and history patterns with distinct editing and approval rights.

- [x] **E1** Import tag settings as draft candidates. Identify duplicates, legacy disables, contradictory thresholds, missing units and deleted or reused point keys. Provide a dry-run difference report and row-level diagnostics.
- [x] **E2** Build a station-scoped candidate editor and validation service. Capture cause, consequence, response, available time, priority rationale, class, routing, test interval and suppression eligibility per condition. Record rejected candidates and outstanding exceptions.
- [x] **E3** Version the philosophy, definitions and response instructions. Separate author, reviewer and release roles. Show effective, proposed and approved values together. Invalidate approval when reviewed content changes.
- [x] **E4** Add a controlled change record linked to the originating issue. Require impact analysis, test evidence, temporary-change expiry where applicable and a restoration plan. Keep approved revisions staged. Prevent writes to legacy point settings from this workflow.
- [x] **E5** Build frequent, standing, fleeting and recurring alarm assessments from available evidence. Show the calculation window, missing coverage and source. Permit assessment-to-issue handoff with deduplication. Reserve position-level delivery claims for verified presentation records.

**Implementation status** — Enable `JS_ALARM_REGISTER=true` in a test deployment. Use `/#/alarm-register` and `/#/alarm-register/<id>?station=<station>`. The authenticated register service stores a change request as a submitted definition revision. Its decisions refer to that version. The assessment uses retained occurrences and shows unknown coverage. Staging never changes the effective pointer.

**Station philosophy** — Each station keeps append-only policy versions in `alarmPhilosophies`, proposed by an author and decided by a different reviewer. A definition binds an approved version and copies its text. Submission, approval and staging require the binding to match the current approved policy, so a newer policy forces a reviewed redraft.

**Verification** — In `src/server_realtime_auth`, run `node --test --test-name-pattern='station register' alarm-regression.js` against the disposable replica set. The full `ISSUE_UI=1` procedure also checks station preview, draft import and editing in the production browser build. Run the Phase A viewer regression separately. The Phase D package and benchmark results remain the Release 1 reference.

**Release 2 decision** — An engineer and operator can trace a finding to a reviewed definition and reproduce its assessment. Fixtures cover accepted, rejected and incomplete conditions. A stale draft cannot overwrite a newer revision. Publishing to runtime remains disabled. Withdraw an erroneous import by restoring the prior draft or staged revision while retaining review history.

## F. Decide whether durable capture is viable

- [x] **F1** Feed identical traces separately through `src/cs_data_processor` and `src/cs_data_processor-go`. Compare converted input before coalescing with final point values, SOE, occurrence rows and audio. Include multiple transitions within one flush interval.
- [x] **F2** Compare change-stream, batch lookup and enabled queue paths. Demonstrate recoverable event identity, order, checkpointing and gap detection for each candidate source. Exclude unsupported paths from managed enrollment.
- [x] **F3** Measure write amplification, storage per retained hour, maximum backlog, recovery speed and added latency. Interrupt capture before and after commit, force a leader change and exhaust the replay window.
- [x] **F4** Compare a dedicated Go engine with equivalent logic in both processors against A4, support burden and parity cost. Record the decision, rejected options, open risks and revised estimate.

**Exit evidence** — Independent accounting reconciles every expected transition or explicitly identifies an induced unrecoverable gap. No capture work changes legacy outputs. If the design fails, remove the experimental adapter and continue the independent issue and engineering releases.

**Decision** — Use an independent Go service for shadow evaluation of versioned supervised whole-payload updates. See `capture-study.md` and `phase-f-results.json`. Queue enrollment and live ownership remain disabled. Reproduce with `npm run alarm-capture` in `src/benchmark`.

## G. Run the alarm engine in shadow

The independent `src/alarm-management-go` executable reads only a dedicated non-voting secondary and commits to a separately named evidence replica set. It is opt-in through the separate J1 packaging targets. Both legacy processors retain full authority. One evidence store owns one frozen manifest of up to 64 supervised bindings. The pilot requires positive numeric point generations and immutable approved revisions.

- [x] **G1** Implement the selected topology with stable condition IDs, per-point sequencing, versioned bindings, event deduplication and a persisted leadership epoch. Reject stale leader writes.
- [x] **G2** Implement analog and digital qualification, hysteresis, delays, quality changes, escalation, independent acknowledgement obligations, momentary events and restart recovery. Use a deterministic clock for boundary tests.
- [x] **G3** Persist condition state, immutable decisions, occurrence identity and pending delivery together. Recover incomplete publication idempotently. Expose input and projection lag, pending deadlines and evidence gaps.
- [x] **G4** Isolate shadow collections and disable live audio, point writes, operator mutations and notifications. Compare decisions against the original trace and the approved policy. Classify differences as intentional, legacy discrepancy, missing input or defect.

**Exit evidence** — QA can replay the same trace after interruption with identical logical results. Every discrepancy has a named disposition. Shadow can be stopped without changing live alarm ownership.

**Verification** — Run `go test ./...` and `go vet ./...` in the engine module, then `npm run alarm-shadow` in `src/benchmark`. The deterministic tests compare replay at every input boundary. The integration trace interrupts the shadow process, checks a second leader, restores pending projection work and rejects a partial source update. The legacy contact creates 16 occurrences. Six valid ON demands match the approved shadow rule. Eight OFF transitions and two invalid ON inputs intentionally create no new shadow demand.

**Performance constraint** — Keep the engine off the processor host and keep the evidence store on independent storage. Review `phase-g-results.json` before expanding coverage. Compare the same processor with the reader stopped and running on the intended topology. A local functional pass does not qualify a site for live ownership.

**Local results** — Two trials with 100 ms pacing showed Go end-to-end p99 increases of 20.68% and 26.69%. The engine now spaces small batches by up to one second. Five new alternating pairs per processor handled all 160,000 measured inputs without errors or drops. The test offered 2,000 updates/s across 100 points with one contact enrolled.

| Processor | Median processed/s off → on | Median end-to-end p99 ms off → on |
|---|---:|---:|
| Go | 1,992 → 1,987 | 121.344 → 136.192 |
| Node.js | 2,000 → 1,994 | 140.288 → 134.144 |

The latest comparison passed the proposed 2% throughput and 20% latency screens. Go p99 still rose 12.24% on shared hardware. The comparison does not demonstrate zero impact, maximum throughput, or performance for larger enrollments. Keep deployments disabled until independent hosts and storage meet site latency and capacity requirements. The experiment keeps the non-voting secondary present in both legs and excludes the cost of adding it.

## H. Integrate managed operation in a test environment

Integrate `src/server_realtime_auth/index.js`, `graphql-server.js`, both processors, `src/alarm_beep` and AdminUI through an explicit point-ownership contract. Leave existing issue APIs independent. Make alarm actions separately testable from issue actions.

- [x] **H1** Route managed actions through a common authorization and sequencing service behind the existing realtime and GraphQL interfaces. Cover MCP and custom clients. Reject malformed occurrence IDs, stale versions and expired bulk snapshots. Prevent newly arrived alarms from being included in an earlier bulk request.
- [x] **H2** Add managed status, response guidance, priority and position counts to the live viewer. Test the dashboard, Tabular Viewer, point dialogs and SVG alarm box. Preserve existing history and station scoping. Keep issue submission optional.
- [ ] **H3** Coordinate legacy and managed audio at the position level. Exercise reserved point −1, physical speakers and browser playback. Verify that silencing one generation cannot mute later arrivals or another desk.
- [x] **H4** (isolated laboratory only, performance gate open) Implement bounded shelving, approved mode-based suppression and tracked out-of-service work as independent reasons. Test overlap, expiry during outage, uncertain mode input, manual restoration, functional testing and shift handover.
- [x] **H5** (isolated laboratory only, performance gate open) Protect managed configuration across tag editing, Excel, imports, CLI, GraphQL, MCP and automatic point creation. Report drift and require approved activation. Verify that issue closure never releases a revision.
- [x] **H6** Exercise ownership transfer in an isolated replica set. Fence stale writers and drain queued updates. Preserve unacknowledged and returned occurrences, timers, shelves and actions that cross the transfer boundary.

**Exit evidence** — The integrated system passes the state table in section 6 of the main plan and the independent workflow scenarios in the walkthrough. Stop integration on any duplicate writer, hidden demand or cross-station effect. Restore the isolated baseline and replay the failure before resuming.

### H1 test boundary

The authenticated HTTP and GraphQL routes and opt-in MCP tool exercise a private acknowledgement ledger only. The fixture binds point generation, station and ownership epoch. Prepare freezes up to 100 exact occurrence versions for 30 seconds. Confirmation rechecks the login, current rights, row versions and owner, then commits point sequences, acknowledgements and one receipt together. A repeated confirmation returns that receipt. The lab cannot write live alarms, processor state, audio or issue records.

Run `npm run build` in `src/mcp-json-scada-db`, then `MANAGED_MCP=1 node --test alarm-regression.js` in `src/server_realtime_auth`. The isolated replica test covers competing confirmations, changed permissions, an expired snapshot, a changed owner, a stale row and a new demand after preparation. The separate legacy tests cover the viewer’s combined ACK and silence and station restrictions for reused point keys.

Keep managed operation disabled. H3 through H6 run only in the laboratory. Physical output qualification, continuous input and deadline processing, production configuration enforcement and a live writer transfer remain open. No installed processor, deployment configuration or database migration enables this experiment.

### H2 viewer boundary

The **Managed alarms · Test** panel appears only in realtime Alarms Viewer mode when the server reports `managedAlarmTest`. Opening or refreshing it makes one `overview` request. Counts per position and priority are computed before the 100-row limit in the same snapshot. The panel adds no polling. The snapshot reads the private test ledger and, for configured audio routes, the test copy of point −1. A committed action refreshes the panel.

Run `npm run build` in `src/AdminUI`, then `MANAGED_UI=1 node --test --test-name-pattern='managed viewer' alarm-regression.js` in `src/server_realtime_auth`. The browser test covers station scoping, the count total beyond visible rows, F8 being inactive while the panel is open, a new arrival excluded from an earlier selection, a dropped acknowledgement response recovered as one receipt, and a reader without `ackAlarms` who gets no acknowledgement controls and a server `403`. It then visits the dashboard, Tabular Viewer, point dialog and SVG alarm box, and asserts they make no managed requests. The Phase A viewer regression (`ALARM_REGRESSION=1 node tools/benchmark-alarms.mjs` in `src/AdminUI`) asserts zero managed requests while the capability is absent.

### H3 position audio laboratory

An authorized overview combines test point −1 with unacknowledged managed occurrences, including returned occurrences. The desk receives a point-shaped projection and a generation identifying the exact demand set. Silence rechecks station scope and acknowledgement permission. Its transaction stores the reviewed keys and a receipt against one route. A concurrent arrival remains audible even when it arrives just before commit. The other desk keeps its own state.

The legacy point alone cannot distinguish successive arrivals of the same tone. The fixture supplies a generation and tone per active station. If those inputs are missing, the panel warns and the server refuses silence. No live writer or automatic audio service is enabled. The workstation and browser monitors consume mutually exclusive routes. L4 adds continuous laboratory playback. Hardware audibility, fallback and live legacy generation capture still need qualification before mixed operation.

Run the H2 production build, then `MANAGED_UI=1 node --test --test-name-pattern='position audio|managed viewer' alarm-regression.js` with Playwright Core available. Exercise workstation speakers on an isolated bench before enabling any hardware. Linux automation uses the ALSA null device. Verify legacy and managed priority, silence, repeats, stale snapshots, blocked playback and scope changes. Stop on hidden demand or a cross-position effect.

#### H3 processor measurements

From `src/server_realtime_auth`, run `ALARM_AUDIO_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js`. The `phase-h3-results.json` run used the H1 topology with shadow enabled in both legs, 100 points, one enrolled contact and 2,000 offered updates/s. The loaded legs performed 69 position silences and acknowledged 846 occurrences. Each processor completed five alternating eight-second pairs. All 320,000 updates drained with correct final values and zero drops or errors.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 1,990 → 2,000 | 150.528 → 122.368 | 142.336 → 87.552 | 1,744.896 → 831.488 |
| Node.js | 2,000 → 1,996 | 132.096 → 128.512 | 104.960 → 91.648 | 651.264 → 774.144 |

The run passed the median screening thresholds. The worst Node.js receive window increased, and one idle Go window measured 1,449.984 ms end-to-end p99. Shared hardware remains unqualified. The comparison measures combined test API load and excludes continuous speaker or browser delivery. Preserve the earlier H1 failures and repeat on independent infrastructure before any live transfer.

### H4 shelving, suppression and out-of-service laboratory

The test viewer shows independent restrictions per definition. The server charges the full requested shelf duration against the binding budget even after early removal. Approved mode rules require a fresh, stable, good-quality match. Missing, stale, conflicting or oscillating signals withdraw automatic suppression and display a warning. Overdue work remains open. A maintainer records the work reference, risk, coordination, alternative monitoring and test evidence. A different authorized operator restores service after a passing test. The outgoing operator records a handover and another operator accepts it.

The trusted fixture supplies the approved binding, mode evidence and one pending qualification per binding. The server checks deadlines on refresh or action. The L7 laboratory worker also checks them without a viewer, including after restart. The countdown is local. An active qualification requires fresh evidence and release of every restriction before presentation. An inactive qualification clears without presentation. The owner sequence, version, event history and publication commit together. Replay preserves earlier acknowledgements. Existing visible and returned demands retain their acknowledgement requirements.

After building AdminUI, run `MANAGED_UI=1 node --test --test-name-pattern='managed impairment|managed viewer' alarm-regression.js` in `src/server_realtime_auth` with Playwright Core available. Verify concurrent release, shelf expiry across downtime, failed testing, changed authority, shift acceptance and unchanged live collections. Production still needs a qualified input feed, independent deadline processing, escalation delivery and H5–H6 protection.

#### H4 processor measurements

Run `ALARM_CONTROL_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js` from `src/server_realtime_auth`. The `phase-h4-results.json` run kept shadow capture on in both legs and added 69 shelf and unshelve pairs, 69 position silences and 856 acknowledgements in the loaded windows. Both processors ran five alternating eight-second pairs with 100 points, one enrolled and 2,000 updates/s offered. All 320,000 updates drained. The lowest measured rate was 1,987 updates/s.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 2,000 → 1,992 | 119.296 → 122.368 | 80.384 → 90.624 | 91.648 → 121.344 |
| Node.js | 2,000 → 1,997 | 132.096 → 160.768 | 123.392 → 119.296 | 130.560 → 346.112 |

**Performance gate failed.** Node.js median end-to-end p99 rose 21.71%, above the 20% screen. Go median receive p99 rose 12.74%. Both processors met the throughput floor. This shared-host comparison combines overview, shelving, audio and acknowledgement traffic. It cannot isolate the cause of the increase. Keep live activation disabled and repeat with independent management compute and storage before any ownership transfer.

### H5 configuration and release laboratory

Protect enrolled point keys in the disposable database. The tag API rejects edits, deletion and reuse. The GraphQL and Invoke property paths reject alarm changes, including CLI and MCP requests. Excel checks the full sheet before dispatch. Import, confirmed prune and connection deletion are blocked while keys are reserved. Automatic creation and direct maintenance are outside these request guards. Compare the observed point with a trusted baseline at inspection and activation. A changed source cannot replace the approved manifest. Retain the last release and report the drift for investigation.

Run `MANAGED_CLI=1 MANAGED_MCP=1 node --test --test-name-pattern='managed configuration' alarm-regression.js` from `src/server_realtime_auth` with the Excel dependencies, compiled MCP package and Python 3.10+ installed. Verify that an independently approved and staged definition stays inactive when its issue closes. Check replay, competing release attempts, stale ownership, changed permissions, altered approval evidence and generation reuse. The release transaction advances only a private owner sequence and pointer with its audit receipt. The register effective version and production ownership remain unchanged.

The fixture supplies deployment authority and readiness. A site still needs trusted readiness attestations, continuous drift notification, database access restrictions and the H6 writer fence. Keep managed operation disabled.

#### H5 processor measurements

From `src/server_realtime_auth`, run `ALARM_CONFIG_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js`. The `phase-h5-results.json` run used five alternating eight-second pairs per processor, 100 points, one enrolled contact, 2,000 updates/s offered and shadow capture in both legs. Loaded windows added 67 clean configuration inspections, 67 shelf and unshelve pairs, 67 silences and 842 acknowledgements. The inspection fixture had no effective releases. This test excludes release verification, drift writes and deployment.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 1,994 → 1,993 | 118.272 → 125.440 | 74.240 → 78.336 | 125.440 → 124.416 |
| Node.js | 2,000 → 2,000 | 144.384 → 129.536 | 104.960 → 115.200 | 350.208 → 1,400.832 |

**Performance gate failed.** In Node.js pair 2 (zero-based), both the idle and loaded windows missed the 1,960 updates/s minimum at 1,959 and 1,887 respectively. End-to-end p99 in that pair rose from 162.816 to 1,138.688 ms. All 320,000 updates drained with correct final values and zero processor errors or backpressure drops. Shared resources and combined API traffic prevent attribution to any one action. Preserve the failed run and repeat on isolated hardware before considering production use.

### H6 writer transfer laboratory

`app/services/managed-transfer.js` simulates two producers of already-qualified transitions for one enrolled point: the outgoing writer (`from`) and the incoming writer (`to`), plus a capture writer that may only buffer during the transfer. The service refuses any database other than the local disposable `alarm_test` replica set inside the Node test runner. Every step runs in one majority snapshot transaction that replaces the point's sequenced owner document, so admission, barrier and cutover contend on the same record.

- **Approved plan** — The owner record carries a cutover plan with a plan ID, distinct `from`, `capture` and `to` writers and the current epoch. A request with another plan, station, generation or writer is refused (`NOT_APPROVED` or `STALE_OWNER`). Unresolved configuration drift blocks every step (`CONFIG_DRIFT`).
- **Admission** — Inputs carry consecutive offsets. The owner keeps `applied` and a separate `accepted` watermark; losing a buffered input fails with `INPUT_GAP` instead of moving the boundary. A repeated input returns its original receipt, and a different payload for the same offset fails with `INPUT_CONFLICT`. The queue is bounded to 100 entries.
- **Begin** — The outgoing writer drains its accepted inputs and records the boundary. Further direct writes are fenced. Only the capture writer may buffer, and only with rows bound to the next epoch.
- **Finish** — One transaction moves every active or unacknowledged occurrence and every shelf, suppression and out-of-service binding (including pending qualifications) to the next epoch, verifies the open return timers, switches the writer, increments the epoch and replays the buffered inputs in order. Occurrences keep their original audio identity, so a silenced alarm does not sound again after cutover. Acknowledged and returned rows, other points and other stations are untouched. Concurrent or repeated `begin` and `finish` requests return one stored receipt.
- **After cutover** — The old writer is fenced (`STALE_OWNER`). Acknowledgements prepared before cutover must be reviewed again. A timer expiry whose offset or due time does not match the scheduled timer fails with `STALE_TIMER` and changes nothing. A pinned H5 release keeps its evidence across the epoch change.

Run `MANAGED_MCP=1 MANAGED_CLI=1 node --test --test-name-pattern='managed transfer|managed configuration' alarm-regression.js` in `src/server_realtime_auth`. The tests cover drain to the boundary, buffering and replay, a forced failure after rows started moving (rolled back, then resumed on a new connection), competing completions, a lost buffered input, a changed plan, a stale writer, a race between admission and the barrier, stale timer expiry, closed rows and other points left unchanged, and the H5 release surviving the epoch change.

The fixture supplies the transitions. It does not prove that a live processor or the Phase G engine can stop, drain and hand over within the same barrier. A site still needs a qualified live input feed, an engine-side fence, deadline processing during the transfer and failover rehearsal on independent infrastructure.

#### H6 processor measurements

From `src/server_realtime_auth`, run `ALARM_TRANSFER_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js`. Each loaded window adds one complete private transfer (enqueue, begin, buffered expiry, finish) to the H5 workload. The `phase-h6-results.json` run used five alternating eight-second pairs per processor, 100 points, one enrolled contact, 2,000 updates/s offered and shadow capture in both legs. Loaded windows performed 10 transfers and 873 acknowledgements in total. All 320,000 updates drained with correct final values and zero processor errors or backpressure drops.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 1,995 → 2,000 | 118.272 → 132.096 | 77.312 → 81.408 | 81.408 → 152.576 |
| Node.js | 1,995 → 1,987 | 136.192 → 130.560 | 109.056 → 112.128 | 280.576 → 158.720 |

All medians passed the screening thresholds; the largest change was Go end-to-end p99 at +11.69%. **The throughput floor failed in one idle window.** Node.js pair 2 (zero-based) without managed load offered 1,973 updates/s and sustained 1,936, below the 1,980 and 1,960 minimums. Every loaded window met the floor. The shortfall happened with the managed workload off, so this shared host cannot qualify the processors either way. Preserve the run and repeat on independent compute and storage.

### H1 processor measurements

Run `ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js` from `src/server_realtime_auth`. Both legs keep shadow capture running. The loaded leg adds authenticated actions against a separate test replica set on the same computer. Five alternating pairs per processor offer 2,000 updates/s across 100 tags with one contact enrolled. The test records the rate before drain and verifies final values, counters, drops and errors after drain. See the benchmark README for the topology and limits.

- `phase-h-initial-results.json` covers four-second windows and 250 ms polling. All windows met the throughput floor. Node.js median receive p99 rose 23.60%, over the 20% screen. The loaded legs acknowledged 512 occurrences.
- `phase-h-batched-results.json` covers four-second windows with one-second batches and a sequence watermark. Node.js median receive p99 rose 50.93%. One Go baseline window measured 1,938 updates/s and one loaded Node.js window measured 1,950 updates/s, below the 1,960 floor. The loaded legs acknowledged 464 occurrences.

The eight-second comparison in `phase-h-results.json` kept the one-second batches and the same offered rate. All 320,000 inputs drained with correct final values, no drops and no processor errors. The loaded legs acknowledged 865 occurrences. All windows met the throughput floor. Values below are medians across five windows per condition, without actions → with actions.

| Processor | Processed/s | End-to-end p99 (ms) | Receive p99 (ms) |
|---|---:|---:|---:|
| Go | 1,999 → 1,994 | 129.536 → 130.560 | 85.504 → 77.312 |
| Node.js | 1,993 → 2,000 | 148.480 → 142.336 | 120.320 → 162.816 |

Node.js receive p99 rose 35.32%, failing the latency screen for the third comparison. The test does not isolate the cause within shared CPU, storage, replication or scheduling. Do not enable this workload on a processor host. Run the same comparison on independent compute and storage with the actual site enrollment and peak load before approving any deployment. No test here establishes zero impact or saturation capacity.

## I. Implement reporting and audit exports

- [x] **I1** (standalone worker, isolated evidence) Build a checkpointed aggregation worker over committed presentation, delivery and suppression events. Count logical demands by position and generation. Keep occurrence counts and delivery failures separate.
- [x] **I2** (offline calculations, isolated evidence) Version formulas for aligned intervals, flood entry and exit, repeat frequency, fleeting and stale alarms, acknowledgement delays and overlapping impairments. Retain coverage, inclusion rules and source watermark per calculation.
- [x] **I3** Implement scoped summary, drill-down and export endpoints. Connect the Performance page to issue creation through B. Attach a saved evidence window and calculation version so later recomputation cannot silently change a case.
- [x] **I4** Generate an audit bundle with policy revision, configuration differences, change decisions, occurrence timeline, delivery status and linked issue history. Apply access controls before export and bound memory use for large periods.

**Merge check** — Compare independently calculated fixtures with worker output across duplicate deliveries, late events, missing intervals, daylight-saving transitions and two browser sessions. Restart midway through aggregation and compare with a clean rebuild. Unavailable reporting must not interrupt alarm processing.

### I1 reporting projection

Run `node alarm-report.js` in `src/server_realtime_auth` against an explicitly configured reporting replica set. The server README owns the event contract and recovery procedure. The worker consumes a bounded committed prefix in sequence order. It commits the cursor, normalized evidence, first successful delivery markers and UTC ten-minute counts atomically per batch. Position counts use the presentation generation. Occurrences have a separate global identity. Successful delivery credits the original demand window, while each failed or successful attempt remains in its own delivery interval. Gap ranges remain explicit.

Run `node --test --test-name-pattern='reporting replays|managed impairment' alarm-regression.js`. The fixture projects committed H4 actions with their historical binding and tests synthetic delivery events independently. Compare two browser sessions, multiple positions, repeated generations, out-of-order receipts, a missing offset, a known coverage gap, the repeated daylight-saving hour, worker contention and a process restart with a clean replay. A broken reporting journal must leave operator actions available.

Live export of committed events and browser receipts remains unqualified. The worker has no installed schedule or dependency on either processor. I2 applies eligibility, staffing, coverage and correction rules to the committed facts. I3 and I4 own user access and audit exports.

### I2 performance calculations

From `src/server_realtime_auth`, run `node alarm-report.js --calculate request.json` after draining the reporting journal. The server README defines the request, event extensions and laboratory policy defaults. The `performance-v1` projection saves an immutable result per policy, station, position, time range, inclusion rules and source watermark. Later corrections receive a distinct ID. I3 authorizes each saved scope and links the specific result when opening a case.

Use `node --test --test-name-pattern='versioned alarm metrics' alarm-regression.js` for the independent fixture. Six complete ten-minute windows contain 3, 4, 2, 1, 1 and 0 demands. With entry after two windows above two and exit after two at or below one, two windows are high and five are in flood. The flood contains 11 demands over 50 minutes. A shelf, service interval and mode restriction overlap to yield 35 minutes of exposure including the final open shelf. A late five-minute gap excludes one workload window, interrupts the flood and reduces known exposure to 32 minutes. Check that the original report survives correction.

Keep the calculation offline until coverage, route history, staffing and timestamps are qualified. The fixtures also exercise daylight-saving fallback, incomplete boundaries, overlapping staffing claims, stale and fleeting thresholds, first acknowledgement, repeat frequency, a new profile and a rewound source.

### I3 scoped performance review

Enable the read-only reporting connection on the authenticated service as described in its README. From Engineering → Alarm performance, review saved calculations by station and position, open the presentation list, export the ten-minute series or send a selected presentation to Alarm Management. A handoff pins the server-selected window, metrics, rules, policy, version and journal evidence in the case. A changed source blocks further drill-down. Existing case evidence and saved CSV data remain available.

Run `ISSUE_UI=1 node --test --test-name-pattern='performance API' alarm-regression.js` from the authenticated server with the production SPA built and Playwright Core available. Check scope changes, boundaries, CSV escaping, disabled and read-only modes, late arrivals, receipt replay, changed stream and the signed-in case workflow. Keep both processors outside this path. Recheck throughput and latency on isolated production-like infrastructure before deployment.

### I4 audit bundles

Open a saved calculation and select **Audit bundle**. The server joins the authorized station and position timeline to register revisions, policy decisions and case history. Report facts stop at the saved watermark. The register and case snapshot reflects the export time, so later case actions can appear in a new export of the same report. Missing evidence stays explicit. Effective-to-approved differences require both revisions. A staged version alone cannot establish deployment.

Run the I3 authenticated browser regression with the server README prerequisites. Check the saved JSON with `node verify-alarm-audit.js FILE.json` from the server directory. The fixture covers multiple stations and positions, late evidence, failed and successful receipts, policy revisions, changed thresholds, case history, unavailable source, disabled modules, read-only access, tampering and the export ceiling. The digest detects changes against a retained checksum. It does not authenticate an issuer.

## J. Package the software and implement upgrade tooling

- [x] **J1** Add optional runtime build targets, configuration templates and service definitions for the selected topology. Keep both Dockerfiles, compile and demo Compose, Supervisor, Windows and Linux packaging consistent. Verify service-disabled startup without new dependencies.
- [x] **J2** Implement schema-version discovery, dry-run migration, restartable index creation and a compatibility report for active and standby writers. Refuse managed ownership when a writer lacks the required capability.
- [x] **J3** Implement a scoped ownership transfer tool with preview, checkpoint, pending-write drain, epoch update, reconciliation and an auditable result. Block reversal if open obligations cannot be represented. Never silently discard latches or impairments.
- [x] **J4** Extend configuration export for versioned definitions and permissions. Test full runtime restore separately with issue evidence, pending actions, timers, leases and retained input. Document which records each artifact contains.
- [x] **J5** Expose readiness, queue age, last committed sequence, timer lag, leader identity, delivery failures and projection drift. Include version and mode in diagnostics. Avoid tag IDs as unbounded metric labels.

**Merge check** — Build each supported target. Install fresh, upgrade from legacy, interrupt and repeat migration, start without the module and reverse a simulated transfer. Verify that only one writer can commit after restart and that stale binaries cannot take over.

### J1 optional shadow packaging

The selected runtime is the independent shadow reader. Use the build and deployment instructions in `src/alarm-management-go/README.md`. Build the optional Linux or Windows target, select the Compose service explicitly or set the Docker build argument. Only the dedicated host receives site bindings and source and evidence credentials. Default service discovery excludes the shadow templates, including on installers that use Supervisor's bulk start. Keep the report worker a separate batch job and managed ownership disabled.

Run `platform-linux/check-alarm-shadow.sh IMAGE` with a local JSON-SCADA image. Verify the Compile and Demo service lists in both modes and inspect the stopped Supervisor process without configuration or network access. Check both Dockerfiles, compile Linux amd64, Linux arm64 and Windows amd64, then test native installation and upgrade on the intended operating systems before delivery. Use the paired shadow benchmark as a separate performance gate. Packaging does not qualify the shared-host topology.

**Packaging evidence** — Linux amd64 and arm64 static binaries and a Windows amd64 cross-build succeeded. Both Dockerfiles passed BuildKit checks. The isolated Compose build ran and the demo launcher refused missing credentials. Supervisor reported STOPPED with the template loaded and no binary, site manifest or network. Full Docker image rebuilds and native OS installer upgrades remain unverified.

Two shared-host shadow comparisons each drained 160,000 updates. The first missed the minimum sustained rate in one Node.js shadow-on window at 1,950 updates/s against a floor of 1,960. A repeat with packaging checks idle passed. Median throughput changed by −0.8% for Go and +0.7% for Node.js, and median p99 changed by −12.08% and +1.44% respectively. These tests cannot establish the cause of the first miss or guarantee zero production impact. Keep shadow off processor hosts.

### J2 schema upgrade and writer compatibility

`src/server_realtime_auth/alarm-schema.js` discovers the schema version, previews and applies index creation, and reports writer compatibility for the engineering, reporting and shadow databases. See [Alarm schema upgrade](../src/server_realtime_auth/README.md#alarm-schema-upgrade) for the commands. Index definitions live in one catalog shared with the services. The tool checks duplicate data before building a unique index, resumes from the live catalog after an interruption and records `alarmSchemaVersions` only after verification. It never drops an index or touches the shadow checkpoint.

The compatibility report lists active and standby writers. The database records a version for the active node only, so standbys are reported as unknown. Managed ownership requires the `alarm-ownership-v1` capability on every enabled writer and node. No released build has it, so `--check-managed` refuses on every installation, and the H6 transfer fixture now refuses a plan whose writers lack the fixture capability. Schema upgrades remain available with legacy ownership.

**Verification** — `node --test --test-name-pattern='alarm schema' alarm-regression.js` in `src/server_realtime_auth` covers a dry run with no writes, duplicate-key preflight, an interrupted build resumed from the catalog, counter initialization and an invalid counter, a conflicting index, the reporting and shadow domains, and writer refusal. The full regression suite passed 26 tests. The command-line tool refused a missing URI and a mismatched database, applied 19 indexes to a fresh replica set, made no change on a second run and returned exit code 2 for `--check-managed`. Neither processor changed, and no processor benchmark was rerun.

### J3 scoped ownership transfer

The [transfer rehearsal](../src/server_realtime_auth/README.md#alarm-ownership-transfer-rehearsal) covers one approved point generation at a time. Checkpoint and finish each require a fresh preview digest and a recorded actor and reason. The checkpoint drains admitted input and fences the producer. Finish verifies the checkpoint obligations, moves occurrences and controls, advances the epoch and replays captured input in one transaction. A retry returns the stored receipt. Immediate reconciliation compares the committed snapshot with the new owner's state.

**Qualification boundary** — Only the H6 fixture executes writes. Its operator gateway stays managed in both directions. Reversal to the simulated legacy writer requires a separate approved plan with no open demand, latch, impairment, timer, pending input or effective managed release. J2 still refuses every released writer. The offline CLI provides read-only preflight outside the fixture. Neither processor participates in the rehearsal.

**Verification** — Run `node --test --test-name-pattern='ownership tool|managed transfer' alarm-regression.js` in `src/server_realtime_auth`. Exercise altered input, missing obligations, stale previews, reconnect after checkpoint, simultaneous retries, reconciliation drift, blocked reversal and successful reversal with the former producer fenced.

### J4 configuration export and runtime restore

The [configuration inventory](../src/backup-mongo/README.md#alarm-configuration-scope) covers scripts and project ZIPs. Export roles, users, policy versions, register heads and revision history with their original IDs. Keep project import from replacing an existing register. Configuration alone cannot recover an issue, resume a timer or authorize a writer.

The separate [runtime recovery rehearsal](../src/server_realtime_auth/README.md#alarm-runtime-recovery) restores three quiescent databases to a clean second replica. Compare BSON documents and indexes, recover the original issue receipt and next AM number, replay one buffered timer expiry, reject a stale writer and resume reporting. The shadow lease check uses a synthetic checkpoint. Live stream continuity and production takeover remain unqualified.

### J5 shadow diagnostics

Run the [read-only diagnostics command](../src/alarm-management-go/README.md#read-only-diagnostics) against the evidence replica. It reports readiness, mode and version, leader and epoch, the last committed decision, input watermark age, pending projection age and depth, overdue deadlines, failed private deliveries and sampled drift. The probe compares the latest 64 delivered journal entries and checks every active identity at a drained boundary. No point identifiers become metric labels. Live publishing remains disabled.

**Verification** — Run the Go tests and the [paired isolation check](../src/benchmark/README.md#phase-g-processor-isolation-check). Exercise a missing checkpoint, changed projection, journal hole, failed recovery, successor and terminal gap outside timed windows. Use separate operator delivery evidence from Phase I for browser receipts.

**Local performance evidence** — Two shared-host runs each processed all 160,000 updates with one enrolled point out of 100. The first missed the Node.js minimum in one shadow-on window (1,925 against 1,960 updates/s). Median receive p99 increased 71.60% for Node.js. The repeat passed every existing threshold. These results compare the entire shadow reader off and on, with diagnostic probes outside the timed windows. They do not establish zero production impact.

| Run | Processor | Median throughput change | Median end-to-end p99 change | Median receive p99 change |
|---|---|---:|---:|---:|
| First | Go | −0.55% | +6.02% | −32.60% |
| First | Node.js | −1.00% | +12.16% | +71.60% |
| Repeat | Go | −0.30% | −1.36% | −8.00% |
| Repeat | Node.js | +0.91% | −18.79% | −4.26% |

## K. Automate regression and release qualification

- [x] **K1** Add fast per-change checks for the affected modules and a separate replica-set integration job. Use disposable data and synthetic identities. Record the test seed, build revision and exact failing sequence.
- [x] **K2** Extend `src/benchmark` to compare the complete expected transition ledger with actual results under burst load. Compare both processor implementations separately. Exercise all supported capture paths and retain latency, memory, storage and backlog measurements.
- [x] **K3** Automate failures before capture, between capture and commit, after commit before publication, during leadership transfer and during timer expiry. Check for duplicate effects, silent gaps, stale acknowledgements and lost pending obligations.
- [x] **K4** Run older clients against mixed ownership, multiple stations and multiple operating positions. Verify legacy outputs, independent issue failures, cross-position audio isolation and access controls after session changes.
- [x] **K5** Assemble a versioned release candidate with binaries, UI assets, migration tooling, compatibility matrix, schema documentation, reproducible test traces, performance comparison and known limitations. Keep managed activation opt-in.

### K1 per-change checks and failure replay

The alarm management workflow uses independent fast and replica jobs. See [local checks and replay](../src/benchmark/README.md#alarm-regression-checks) for prerequisites, invocation and trace fields. The fast job covers both processors, shadow race checks, server policy, syntax, UI and documentation. Replica integration runs the shadow recovery trace against both processors and the authenticated server suite against disposable data. Use the saved revision and seed for test order and the recorded operation sequence for failure analysis. Keep burst qualification and its timing thresholds outside shared CI runners.

### K2 burst transition ledger

Run the [alarm burst ledger](../src/benchmark/README.md#alarm-burst-ledger) separately from CI. The six cases in `phase-k2-results.json` used the repository schema and indexes. Each sent 1,024 alternating changes to one inverted contact in 16 bursts over approximately 800 ms. Both processors matched every input, 1,024 SOE inserts, 1,024 alarm inserts and 512 clears per case. All six drained with zero errors or drops and the expected final point and audio state.

Each of the four change-stream cases also matched 1,024 captured inputs, 384 raises, 384 returns, 128 invalid and 128 valid transitions, and 384 projected occurrences. TTL queue checks cover legacy processing only. Shadow enrollment remains disabled for that path.

| Processor | Capture | Point p99 (ms) | Alarm insert p99 (ms) | Peak sampled alarm queue | Drain after offer (ms) |
|---|---|---:|---:|---:|---:|
| Go | Stream | 67.1 | 17,948 | 985 | 18,170 |
| Go | Batch lookup | 77.3 | 16,681 | 994 | 16,811 |
| Go | TTL queue | 56.1 | 17,705 | 982 | 17,888 |
| Node.js | Stream | 96.8 | 11,024 | 972 | 11,171 |
| Node.js | Batch lookup | 85.5 | 11,357 | 963 | 11,462 |
| Node.js | TTL queue | 72.2 | 11,983 | 976 | 12,086 |

Point writes can combine changes. Alarm insert latency covers every edge from batch submission to the MongoDB write. Under this single-contact burst, the alarm queue exceeded 960 entries in every case. The point histogram alone would hide that delay. Keep this as a correctness result and a latency finding. The shared-host run has no paired baseline and cannot establish production throughput or attribute the delay to shadow evaluation.

### K3 shadow pipeline faults

Run the [alarm fault injection](../src/benchmark/README.md#alarm-fault-injection) check on disposable replica sets. The replica CI job includes it. A build tag adds the crash and pause points to a separate test binary. Release builds carry an empty stub. `phase-k3-results.json` records the seven scenarios against each processor, all passing:

| Scenario | Failure | Required outcome |
|---|---|---|
| `capture` | Crash after the reader receives an event, before decoding it | Checkpoint unchanged at 8 inputs. The restart recaptures from the committed token. |
| `commit` | Crash with a decoded batch in memory | Nothing from the batch is visible. The restart recaptures it. |
| `journal` | Crash inside the open journal transaction | The successor waits for MongoDB to abort the transaction (5,225 and 5,425 ms with a 5-second lifetime on the test store), then recaptures. |
| `publish` | Crash after the journal commit, before projection | Diagnostics report `PENDING_DELIVERY`. The restart projects each pending decision once. |
| `handover-commit` | Old leader paused with an uncommitted batch while a successor takes over | The successor recaptures the batch. The released leader exits as superseded and writes nothing. |
| `handover-publish` | Old leader paused after its journal commit while a successor takes over | The successor projects the pending decisions. The released leader's projection is fenced. |
| `timer` | Crash while a 5-second on-delay is pending, then a crash at its maturity | The deadline survives both crashes and fires once at its event-time deadline. The off-delay return behaves the same way. |

Every crash and handover scenario then matched the K2 oracle for 16 captured inputs, 16 decisions and 6 occurrences, with contiguous sequences and no acknowledged occurrence. Diagnostics were `OK` at the end. Neither processor recorded errors or drops. A mutation run without the checkpoint epoch and version filter failed both handover scenarios for both processors. Stale operator acknowledgements belong to the managed laboratory, where existing tests reject expired snapshots, stale owner epochs and changed occurrence versions and return a stored receipt on retry. The shadow projection accepts no acknowledgement, and diagnostics count one as drift.

### K4 mixed versions, stations and positions

The `older clients share mixed ownership, stations and positions` regression runs the unmodified server from revision `74e6e5dc`, the last release before alarm management, next to the current server on one disposable replica set. The replica CI job extracts that revision and builds its viewer. It also enables the existing mixed-version viewer checks. The fixture has legacy points 1 to 3 and managed points 41 to 43 with legacy rows, stations `N01` and `S02`, and the `north`, `backup` and `south` operating positions.

- **Legacy outputs.** Both servers return identical scoped lists for each persona. Acknowledgements and silences from the older server change only legacy rows and the legacy beep point. Managed owners, occurrences, controls and snapshots stay byte-identical.
- **Station and position isolation.** An older `N01` silence removes only that station's legacy tone: `backup` goes silent and `south` keeps its tone. A managed silence on `north` leaves `backup`, `south` and the legacy beep point that older clients read unchanged.
- **Independent issue failures.** A storage refusal for `S02` reports fails cleanly while a concurrent `N01` report receives `AM-1`. Older acknowledgements, lists and managed audio keep working. The retried report receives `AM-2`.
- **Session changes.** With a shared `JS_JWT_SECRET`, the reference and current servers accept each other's sessions. The current writer checks persisted sign-outs, token versions, station restrictions and acknowledgement rights on each request. The reference writer and both list endpoints may retain cached rights until refresh.

The older server ignores occurrence IDs and acknowledges by point. For a point outside the user's stations it answers `GoodNoData` without changing anything. The current server answers `BadNodeIdInvalid`. Servers without a shared `JS_JWT_SECRET` refuse each other's sessions.

### K5 component candidate and release decision

Run `npm run alarm-release` from `src/benchmark` using the [candidate assembly procedure](../src/benchmark/README.md#release-3-candidate). The package includes the authenticated server, AdminUI build, offline migration and recovery tools, three normal shadow binaries, schema and compatibility notes, replay traces, source patch when needed, paired comparisons and checksums. See `release-3.md` for staging and rollback. No installer or service is activated.

**3.0.0-rc.1 remains blocked.** With seed 185 the fast checks, all 14 fault cases and all 32 replica tests passed. Both completed processor runs drained all 160,000 measured changes each. The rc.1 screen required 1,960 updates/s in every window and at most a 20% increase in the median of per-window p99 over five pairs.

| Run | Processor | Median updates/s off → on | End-to-end p99 change | Receive p99 change | Below minimum |
|---|---|---:|---:|---:|---|
| Initial | Go | 2,000 → 1,981 | −11.70% | +92.16% | 1,901 on |
| Initial | Node.js | 1,992 → 1,980 | +7.19% | +21.23% | None |
| Repeat | Go | 1,988 → 1,988 | −1.62% | +32.21% | 1,941 off |
| Repeat | Node.js | 2,000 → 1,978 | −1.53% | +0.83% | 1,950 off and on |

An intervening trial stopped at 8,177 processed changes against 8,000 offered in a Node.js window. The repeat verifies warm-up completion before resetting counters. The cause of the overcount remains unresolved.

**Performance investigation.** An A/A control without the shadow reader failed the same screen, so the misses came from the method and host noise rather than the shadow. Separate evidence storage did not change the outcome. rc.2 counts rate after pipeline fill and runs 15 pairs. It gates the paired Hodges-Lehmann estimate against the unchanged budgets, with a Bonferroni-corrected Wilcoxon bound, an A/A control and repeat of pairs whose generator fell behind. See the [paired gate](../src/benchmark/README.md#phase-g-processor-isolation-check). Under this gate the control and both shadow runs (`phase-k5-control.json`, `phase-k5-paired.json`, `phase-k5-shared.json`) showed no regression. The largest estimate was Node.js receive p99 +9.67% with evidence on the shared disk. `release-3.md` records the details and the remaining false-alarm risk. rc.2 then passed the processor gate but stayed blocked on acknowledgement p99 +62.47%. That figure was a median of five per-round p99 values, each the second slowest of 100 requests. From rc.3 the API comparison pools 1,000 requests per side (`phase-k5-rc2-comparison.json`).

**3.0.0-rc.3 passed its historical screen.** With seed 185 the fast and replica jobs, A/A control, processor gate and all 13 API, query, viewer and heap comparisons passed. No pair needed a repeat. The largest shadow estimate was Go receive p99 +10.87%, and no metric regressed. In the control, Node.js receive p99 reached +23.65% with a bound of −1.20%, so the host alone sits near that budget. Acknowledgement p99 rose 7.66% over pooled requests. See `phase-k5-rc3.json`. Treat this as shared-host screening evidence, not site qualification. The K2 alarm-insert delay of 11–18 seconds in a 1,024-transition single-point burst also occurs without the shadow reader. It is existing processor behavior outside this backlog.

The 13 API, query, viewer and heap comparisons passed the A4 limits against `74e6e5dc`. Median read p95 rose 14.89% within the 20% allowance. Read p99 decreased 3.16% and acknowledgement p99 decreased 16.23%. See `phase-k5-comparison.json`, `phase-k5-initial.json` and `phase-k5-repeat.json` for rc.1. The archive passed extraction, hash, replay patch and missing-configuration checks. K5 assembly is complete. The separate Release 3 check remains open.

### Verification by repository component

| Working directory | Existing check to retain | New automated coverage |
|---|---|---|
| `src/server_realtime_auth` | Node test runner and authenticated route checks | Issue transition matrix, database transaction retries, station scope and live-action isolation |
| `src/AdminUI` | `npm run build`, `npm run lint` and `node tools/benchmark-alarms.mjs` | Cross-session scenario, focus and keyboard safety, 5,000 live rows and 2,500 historical rows with investigation traffic |
| `src/cs_data_processor` | `npm test` | Capture, ordered replay, timer fixtures and legacy parity |
| `src/cs_data_processor-go` | `go vet ./...`, `go test ./...` and `gofmt -l .` | Same trace corpus, BSON type comparison and restart races |
| Proposed Go service if selected | Introduce unit, integration and race checks with the module | Deterministic clock, transactional journal, fenced leadership and replay |
| Repository root | `node docs/check-links.mjs` and applicable build jobs | Package smoke tests, upgrade and restore matrix |

**Release 3 check** — Require zero unexplained missing or duplicate demands on the reference corpus, explicit detection of injected unrecoverable gaps, no unauthorized mutations and no breach of the recorded A4 limits. The software artifact is ready for a separate site assessment. Installation and activation are outside this backlog.

## L. Resolve operational review findings

- [x] **L1** Enforce current permission, station and session checks on alarm actions. Keep read polling cached and both processors unchanged. See [alarm action authorization](../src/server_realtime_auth/README.md#alarm-action-authorization).

Run the two-server L1 test with warmed caches and the K4 comparison with the original server. Verify the next action refuses withdrawn rights, a deleted account, an obsolete token version and a sign-out persisted on another server. Simulate primary lookup failure and verify no acknowledgement or silence occurs. Check that newly narrowed station scope applies to bulk actions and point writes. Changes after a successful check do not cancel an in-flight request. The rc.3 package predates L1.

- [x] **L2** Reject inconsistent shadow journal restores before replay. See [shadow recovery](../src/alarm-management-go/README.md#semantics-and-recovery).

Run `npm run alarm-faults` from `src/benchmark` with both processors. Verify that an extra decision, invalid delivery bounds, missing tail or gap beyond the first batch leaves evidence, projections and the durable cursor unchanged. Restore consistent data and compare the replay with the K2 oracle. The disposable evidence replica uses a five-second transaction lifetime for crash tests.

- [x] **L3** Supply the committed reporting journal from live alarm changes. See [live reporting exporter](../src/server_realtime_auth/README.md#live-reporting-exporter).

Run the standalone exporter against a dedicated non-voting secondary and a separate reporting replica. Test legacy and managed evidence, real change stream resumption, writer contention, conflicting journal writes and recovery through the I1 worker. Keep legacy routes explicit and leave delivery and staffing unknown without independent evidence. Scheduling calculations and enabling managed production writers remain separate.

- [ ] **L4** Continuous browser and workstation annunciation is implemented in the H3 laboratory. Physical commissioning remains open.

Build AdminUI and run `MANAGED_UI=1 node --test --test-name-pattern="position audio|managed viewer" alarm-regression.js` with Playwright Core available in `src/server_realtime_auth`. Verify scope, repeated playback, blocked audio, changed desk, player failure, restart and silence followed by a new generation. Follow the [workstation checks](../src/alarm_beep/README.md#workstation-checks) on an isolated bench. Record actual audible delivery before closing H3. The laboratory does not supply live legacy generation tracking or automatic output failover.

- [ ] **L5** Both ordered alarm writers now batch repeated changes to the same point. The persistence backlog improved in the K2 burst. Sustained realtime performance qualification remains open.

### L5 alarm persistence verification

The first clear for a point excludes all its subsequent insert IDs within the batch. Later clears address only intervening occurrences that are still active. Insert-only upserts and fixed IDs protect acknowledgements and return times if a committed prefix runs again. The writers drain immediately and stop at 500 changes or when any one point reaches 64 changes. Queue backpressure and acknowledgement requirements remain in force. This assumes the existing single ordered alarm writer for each point.

Run `go vet ./... && go test ./...` in `src/cs_data_processor-go`, `npm test` in `src/cs_data_processor` and `npm run alarm-ledger` in `src/benchmark`. Retain the separate K2 reference. The L5 run also replayed every prefix of a 14-operation Node.js bulk against disposable MongoDB, acknowledged all visible rows before retry and replayed the whole batch twice. All 15 cuts preserved the expected final states, return times and acknowledgements.

`phase-l5-results.json` contains five six-case summaries. The shared-storage runs used the original writers at `25b0cb5e` (`baseline`), an intermediate implementation with only a 500-change limit (`initial`) and the final per-point limit (`bounded`). The intermediate Go stream run offered only 756 updates/s and reached 371 ms point p99. The following shared-storage comparison uses the final limit. Each cell shows baseline → bounded.

| Processor | Input | Alarm insertion p99, ms | Peak queued alarms | Realtime point p99, ms | Offered updates/s |
|---|---|---:|---:|---:|---:|
| Go | Stream | 19,189 → 121 | 1,000 → 64 | 74.2 → 71.2 | 1,274 → 1,280 |
| Go | Batch lookup | 18,035 → 436 | 991 → 491 | 70.1 → 90.6 | 1,281 → 1,281 |
| Go | TTL queue | 18,435 → 225 | 994 → 139 | 60.2 → 55.0 | 1,280 → 1,280 |
| Node.js | Stream | 10,876 → 111 | 978 → 53 | 96.8 → 87.6 | 1,280 → 1,244 |
| Node.js | Batch lookup | 11,568 → 164 | 982 → 153 | 80.4 → 85.5 | 1,279 → 1,266 |
| Node.js | TTL queue | 12,293 → 414 | 977 → 256 | 67.1 → 89.6 | 1,281 → 1,183 |

With `ALARM_SHADOW_EVIDENCE_DIR=/dev/shm`, `separateBounded` ran first and `separateBaseline` used an archived reference with `GOWORK=off`. The Go stream offered 964 and 981 updates/s respectively against a 1,280/s target. Alarm insertion p99 was 111–877 ms with the bounded writer and 10,756–27,988 ms with the reference. All runs matched the transition oracle and final values with zero errors or drops. Each case used one contact and 1,024 inputs. Queue samples exclude in-flight writes. These sequential shared-host runs show faster persistence. They cannot establish unchanged realtime latency or sustained throughput. Require repeated matched-load comparisons before release qualification.

### L6 production managed ownership and writer compatibility

- [ ] **L6** Production previews now check active and standby artifacts, point identity, configuration, the approved transfer boundary and outstanding obligations. Legacy server writes exclude ownership-marked records. Live transfer remains disabled.

Run `node --test --test-name-pattern='production ownership|ownership tool|managed transfer|managed configuration' alarm-regression.js` from `src/server_realtime_auth` on disposable replicas. Verify that forged capability flags, stale standby evidence, changed builds, stale epochs, input gaps and outstanding alarms prevent acceptance. Exercise both acknowledgement APIs, configuration edits and broad maintenance jobs with marked and legacy records together.

Before enabling live ownership, supply trusted deployment evidence, qualify each writer artifact, fence every write across failover and implement a coordinated capture and transfer adapter. Rehearse interruption, rollback and reconciliation with real writers. Repeat both processor latency and throughput comparisons before release. H6 fixture receipts cannot qualify a deployment.

### L7 shelving, suppression, impairment and deadlines

- [ ] **L7** Read-only point inspection and ownership previews now report expired shelves, overdue service, mode changes and pending releases. Independent deadline processing runs in the isolated laboratory. Production control writes remain disabled.

Use the [deadline inspection and worker checks](../src/server_realtime_auth/README.md#deadline-inspection-and-independent-reconciliation). Race two workers, interrupt execution and resume without a viewer. Verify that blocked bindings cannot hold up other stations, shelf expiry preserves other restrictions, stale mode evidence withdraws suppression, overdue service remains open and a fresh pending qualification publishes at most once. Reconcile again after the ownership barrier clears.

Live operation still requires L6 writer qualification and coordinated ownership, a continuous trusted input feed, production authorization and escalation delivery. Verify maximum deadline delay under load, failover and both processor performance gates before enabling it.

### L8 performance qualification and reproducible release evidence

- [x] **L8** The qualification and evidence checks are implemented. **rc.4 remains blocked** with an inconclusive processor result.

The fresh run used seed 185. The fast job, 16 fault cases, all 39 replica tests and 13 API and viewer comparisons passed. The isolated control missed the 1,960/s floor once on Go at 1,946/s. During the paired comparison Go sustained 1,959/s in one off window and 1,821/s in one on window. The Go rate, p99 and receive p99 intervals crossed their limits. Node.js passed all four shadow comparisons. Control latency intervals crossed the limits on both processors. These measurements leave the cost of shadow activity unresolved. Keep L5 performance qualification open.

`phase-l8-rc4.json` preserves the archive digest, raw processor windows, numeric API and viewer samples, comparisons and decision. The archive checksum, extracted file checksums and both independent replays passed. The release command returned nonzero as required for a blocked candidate.

The rc.4 gate requires every accepted throughput window and the adverse confidence bound for each processor metric to satisfy the existing limits. Crossing a limit is inconclusive. Keep candidates blocked on failures or uncertainty. Recompute the measurements from the extracted archive using the [release replay procedure](release-3.md#evidence-and-replay).

Run `node --test alarm-qualification.test.js` in `src/benchmark`. It checks missing pairs, invalid samples, selective rejection, boundary decisions, control failure and pooled request replay. The rc.3 recovery in `phase-l8-replay.json` supplements the original K5 report. Node.js sustained 1,934 and 1,952 updates/s in two shadow-on windows and 1,941/s in one control window. This evidence cannot establish compliance or isolate the cause.

### L9 upgrade, failover, recovery and rollback

- [x] **L9** Exercise the authenticated server and viewer upgrade on three voting MongoDB members, lose the primary, recover retained records on a separate replica and roll back the application with its previous role assignments.

Run the [upgrade and primary loss rehearsal](../src/server_realtime_auth/README.md#upgrade-and-primary-loss-rehearsal) with the reference tree and Chromium. The replica job tests the checkout. Run the pinned rc.4 archive separately. Check that AM-1 retries exactly once in history, AM-2 commits while one voter is down, the returning voter replicates the new receipt and acknowledgement, and an empty restore retains both IDs before assigning AM-3. Verify scoped legacy acknowledgement and silence after rollback.

Keep `phase-l9-results.json` alongside the L8 evidence. L9 covers the application and database lifecycle on one Linux host. Independent host loss, native installer upgrades, site-specific recovery objectives, live managed ownership and physical delivery require separate qualification. The rc.4 performance block remains in force.

### L10 combined performance and recovery evidence review

- [x] **L10** Reproduce the L8 decision and verify that the L9 archive rehearsal covers the same component, reference and archive digest. Reject missing stages, inconsistent issue IDs, invalid timing sequences and mismatched samples.

Follow the [combined rc.4 evidence review](../src/benchmark/README.md#combined-rc4-evidence-review). The original rc.4 archive and the recorded measurements matched. Both recovery runs passed. The processor comparison remains inconclusive and rc.4 remains blocked. The fast suite checks the saved records and invalid input cases without requiring the local archive.

### L11 throughput floor diagnosis

- [x] **L11** Keep the request and response times and processed counter behind every sustained rate, judge the floor on unrounded values and report misses that probe timing cannot resolve as inconclusive. rc.5 packaging requires these records. **The processor qualification remains open** and no rc.5 archive has been built.

Earlier reports rounded each rate before checking the 1,960/s floor and discarded its counter samples. The new records show that probe timing spans about 3.5 updates/s in the median window, so it does not explain the misses. A fresh A/A control and shadow comparison ran 15 pairs per processor each.

| Run | Processor | Window | Updates/s | Highest rate allowed by timing | Backlog growth | Receive p99 (ms) |
|---|---|---|---:|---:|---:|---:|
| Control, reader stopped | Go | Pair 13, off | 1,810.4 | 1,811.7 | 572 | 350 |
| Control, reader stopped | Node.js | Pair 4, off | 1,945.6 | 1,947.3 | 162 | 185 |
| Control, reader stopped | Node.js | Pair 5, placebo on | 1,935.8 | 1,937.3 | 196 | 317 |
| Comparison | Go | Pair 5, off | 1,891.0 | 1,892.5 | 327 | 602 |

Both runs fail the floor. No miss occurred while the shadow reader was running, which covers 30 of the 120 accepted windows. Four misses are too few to prove the reader harmless. All four rank among the 16 windows with the most host I/O stall time, at a median of 370 ms against 170 ms elsewhere, while processor CPU time stayed level. High receive p99 places the delay before the processor receives the change. The association points at shared storage and does not prove it. L12 tests it and finds that storage explains the long stalls but not every floor miss. The update batches also make the floor coarse: backlog growth of 121 updates between the probes, little more than one batch of 100, already misses it.

In the comparison both processors met the −2% rate limit. End-to-end and receive p99 intervals crossed +20% on both. Two Node.js pairs were repeated after the generator fell behind, once in each leg, and stay in the record. Thresholds and workload are unchanged.

`phase-l11-results.json` keeps both runs. `node --test alarm-qualification.test.js` in `src/benchmark` replays them. Repeating the run here until it passes would be selective evidence.

### L12 storage diagnosis

- [x] **L12** Compare the processors with the telemetry replica set on the shared disk and in memory, record the storage used in every result and refuse memory-backed runs as release evidence. **The processor qualification remains open.**

Four A/A control runs kept the shadow reader stopped and ran in the order disk, memory, memory, disk. Each storage type has 60 windows per processor. Receive p99 and host I/O stall time were chosen as the main measures before the runs.

| Measure | Disk | Memory |
|---|---:|---:|
| Go receive p99, median window (ms) | 97 | 72 |
| Node.js receive p99, median window (ms) | 129 | 107 |
| Highest receive p99 in any window (ms) | 1,020 | 194 |
| Windows with receive p99 above 200 ms | 14 of 120 | 0 of 120 |
| Host I/O stall time, median window (ms) | 172 | 1 |
| Windows below 1,960 updates/s | 4 of 120 | 2 of 120 |

**Shared storage causes the long receive stalls on this host.** They disappear in memory. Two runs per storage type on one host do not give a general figure for the improvement.

**Storage does not explain the floor misses.** Go still measured 1,892 updates/s and Node.js 1,947 in memory, with almost no I/O stall and normal p99 latency of 114 and 129 ms. The floor compares the processed counter at two instants three seconds apart. Updates in flight at the second instant count as missing throughput. At 2,000 offered updates/s the 40/s margin allows the processing lag to grow by only 60 ms between the probes, while end-to-end p99 is normally 120–160 ms. In five of the six confirmed L12 misses the lag at the second probe was within the window's own p99 latency. In the sixth it was 140 ms against a receive p99 of 134 ms. Every window went on to process all 8,000 updates. The floor therefore measures when the second probe lands within ordinary latency variation. At this window length it cannot tell reduced capacity from a brief delay, and better storage alone will not make it pass reliably.

The floor, budgets and workload are unchanged, and earlier blocked decisions stand. Changing the method needs an explicit decision before the next candidate. The proposal is to keep 1,960 updates/s and lengthen the steady part of each window from 3 to 12 seconds, which lets the same limit absorb 240 ms of lag variation while a real 2% capacity loss still accumulates. Choose it before collecting new release measurements, and confirm it on an A/A control.

`phase-l12-results.json` keeps the four runs and `node --test alarm-qualification.test.js` in `src/benchmark` replays them.

### L13 longer throughput window

**Decision, 2026-12-17, recorded before any new measurement.** The project owner approved lengthening the steady part of each processor window from 3 to 12 seconds. The 1,960 updates/s floor, the −2% and +20% budgets, 15 pairs, two probes and 2,000/s offered rate stay the same. Reports with timing records must use 260 bursts. Earlier reports and blocked decisions keep their original windows.

Confirmation rule: one A/A control on the default shared storage with the shadow reader stopped. The method is confirmed when none of its 60 windows falls below the floor or straddles it. Report the latency intervals separately. A miss leaves the method unconfirmed and is not rerun for a better result.

- [ ] **L13** The window, gate and tests are implemented. **Neither of two controls confirmed the method on this host.** No rc.5 archive was built and the processor qualification remains open.

| Window | Updates/s | Lag at the last probe (ms) | Receive p99 (ms) | Host I/O stall time (ms) |
|---|---:|---:|---:|---:|
| Go, pair 5, placebo on | 1,889 | 695 | 733 | 1,096, the highest of 60 |
| Node.js, pair 6, off | 1,954 | 300 | 342 | 716, median 612 |

The longer window removes the sensitivity found in L12. Six of the 60 windows ended with 60 ms or more of lag, and only the two above 240 ms missed the floor. Both were delayed before the processor received the changes, and every window processed all 26,000 updates. Stalls this long occurred on the shared disk in L12 and never in memory, which makes storage the likely cause. The Node.js window had an ordinary total of I/O stall time, so that attribution is an inference.

Latency intervals for Go rate, Go p99 and both receive p99 metrics also crossed their limits in the control. This host cannot qualify the processors with telemetry on its shared disk, even without the shadow reader. `phase-l13-control.json` keeps the run.

**Second control, 2026-12-17, approved by the project owner and recorded before the run.** One A/A control, reader stopped, with the telemetry replica set on a separate idle SATA SSD and everything else unchanged. The confirmation rule above applies as written. If it passes, rc.5 may be built and qualified with the same storage placement. If it fails, this host is not used for processor qualification and the control is not repeated.

**The second control failed.** Three windows missed the floor, none straddled it and no pair was rejected. Every window processed all 26,000 updates.

| Window | Updates/s | Lag at the last probe (ms) | Receive p99 (ms) | Host I/O stall time (ms) |
|---|---:|---:|---:|---:|
| Go, pair 13, off | 1,564 | 2,650 | 4,882 | 1,564 |
| Node.js, pair 0, placebo on | 1,674 | 1,998 | 4,948 | 1,066 |
| Node.js, pair 2, off | 1,818 | 1,129 | 4,817 | 2,637 |

| Per window | Shared NVMe disk | Separate SATA SSD |
|---|---:|---:|
| Median host I/O stall time (ms) | 618 | 127 |
| Median receive p99 (ms) | 124 | 115 |
| Windows with receive p99 above 1 second | 0 | 6 |
| Highest receive p99 (ms) | 733 | 5,538 |
| Windows below the floor | 2 | 3 |

Separating the disk lowered the usual I/O wait, but six windows had receive p99 between 4.8 and 5.5 seconds. These six also had the six highest I/O stall totals of the run. The three that passed the floor show that a stall which clears between probes is caught by the latency metrics, not by the rate. The pattern points to write pauses in this SSD. Device latency was not traced, so that cause is an inference.

Node.js rate, p99 and receive p99 intervals were inconclusive. `phase-l13-control-ssd.json` keeps the run. No rc.5 archive was built. Next, run the same control on a different host whose telemetry disk sustains MongoDB journal writes without long pauses. Measure that disk's write latency before the control. Keep the window, limits and rule.

**Release prerequisite.** The [candidate procedure](../src/benchmark/README.md#release-3-candidate) requires independent control evidence through `ALARM_HOST_CONTROL`. The preflight replays the 60 windows and rejects missing or ambiguous evidence before launching workloads. Assembly checks placement, versions and chronology against both later runs. Archive replay verifies the saved confirmation separately from the release performance decision. Both recorded controls still fail. No new measurement on this host is authorized by this check.

## Suggested first pull requests

| Order | Scope | Review proof |
|---|---|---|
| 1 | A fixtures, historical query regression and baseline | Results from unchanged runtime and viewer |
| 2 | B collections, migration and repository tests | Identical indexes after fresh install and repeated upgrade |
| 3 | B authorization, report submission, receipt and scoped read | Retry after lost response, inaccessible station and audit assertions |
| 4 | C report panel and read-only issue route | End-to-end report from a row that moves during refresh |
| 5 | B transition validation and C assignment, evidence and review pages | Two-session conflict, failed verification, closure and reopening |
| 6 | D regression suite, upgrade compatibility and release documentation | Release 1 runs with both existing processors unchanged |

Keep each change independently buildable. Land feature controls before exposing incomplete routes. For every change, record the task IDs, affected contracts, migration behavior, tests, disabled-mode behavior and recovery steps in its review description. Update owning DOX files when the implementation changes a durable contract.
