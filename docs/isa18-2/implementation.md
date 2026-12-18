# Alarm management implementation plan

[Field guide](README.md) · [Site proposal](#site-proposal) · [Engineering phases](#build-order) · [Design walkthrough](#walkthrough) · [Measurement records](#measurement-records) · [Release 1](#release-1) · [Capture decision](#phase-f-capture-decision) · [Component candidate](#component-candidate)

**Qualification status.** Both [L13 controls](#l13-longer-throughput-window) failed. Keep rc.5 assembly blocked pending successful independent confirmation on a different host. The existing processors retain live ownership. The candidate instructions below apply only to isolated evaluation.

| Team | Decision | Read first |
|---|---|---|
| Site leads and operations | Agree on responsibilities and pilot scope | [Site proposal](#site-proposal) and [proposed screens](#proposed-screens-and-case-walkthrough) |
| Developers | Identify dependencies and tests | [Build order](#build-order) and [capture decision](#phase-f-capture-decision) |
| Test and release teams | Check performance, recovery and rollback | [Combined review](#l10-combined-performance-and-recovery-evidence-review), [latest controls](#l13-longer-throughput-window) and [replay instructions](#evidence-and-replay) |

The site proposal describes the original design and starting conditions. The engineering sections preserve the backlog and subsequent results in chronological order. Use the [field guide](README.md) for implemented features and access requirements.

## Site proposal

- [1. Scope and standards basis](#1-scope-and-standards-basis)
- [2. Verified starting point and impact on the design](#2-verified-starting-point-and-impact-on-the-design)
- [3. Site discovery and alarm philosophy](#3-site-discovery-and-alarm-philosophy)
- [4. Runtime architecture and data ownership](#4-runtime-architecture-and-data-ownership)
- [5. Master alarm database and persistence](#5-master-alarm-database-and-persistence)
- [6. Alarm behavior specification](#6-alarm-behavior-specification)
- [7. Two interfaces and their handoff](#7-two-interfaces-and-their-handoff)
- [8. Monitoring, assessment and continuous improvement](#8-monitoring-assessment-and-continuous-improvement)
- [9. Management of change, deployment and audit](#9-management-of-change-deployment-and-audit)
- [10. Delivery backlog and sequencing](#10-delivery-backlog-and-sequencing)
- [11. Verification and release gates](#11-verification-and-release-gates)
- [12. Migration and operating runbook](#12-migration-and-operating-runbook)
- [13. Decisions and immediate work orders](#13-decisions-and-immediate-work-orders)

**Required interface boundary** — Keep Alarms Viewer for realtime operation. Provide a separate Alarm Management UI for asynchronous resolution of alarm problems. An operator handles an occurrence now. A team can investigate the underlying issue across shifts, even after the alarm returns to normal. Neither workflow waits for the other. The [design walkthrough](#walkthrough) follows occurrence #70821 and issue AM-142.

**Recommended first release** — Pilot the issue queue against existing alarm history and voluntary operator reports first. This can deliver useful follow-up before any detection logic changes. Treat historical counts as provisional wherever routing, continuity or presentation evidence is incomplete. For the later managed runtime pilot, start with one staffed operating position and a bounded set of analog and digital points. Keep all other points under the existing processors. Deliver reliable capture, an approved alarm register, operator response guidance, lifecycle controls, performance measurement and recovery together before expanding coverage.

**First decision** — Approve a read-only inventory, a site alarm philosophy workshop and a replay experiment. Defer production alarm changes until the team demonstrates complete input capture, operator acceptance and a tested return to legacy operation. An alarm list by itself cannot establish which alarms require a response or what that response should be.

**Reading guide** — Sections 1–3 cover standards, current behavior and site decisions. Sections 4–7 describe the runtime, database, state model and interfaces. Sections 8–9 cover performance and change control. Sections 10–13 provide the backlog, verification, cutover and first work orders.

### 1. Scope and standards basis

Use ISA-18.2-2016, Management of Alarm Systems for the Process Industries, as the planning baseline. Confirm the edition, amendments, jurisdiction, site standards and any contractual IEC 62682 requirements at kickoff. Apply the principles to JSON-SCADA's actual domain, including substations, packaged systems and utilities. For each installation, document which alarm sources, interfaces and operating responsibilities fall inside the assessment.

Public references used for planning follow. The project team should check the licensed texts before signing a conformance matrix.

- **ISA-18 series catalogue** covers ISA-18.2 and the technical reports on philosophy, rationalization, design, advanced methods, monitoring, batch operations, packaged systems and non-alarm notifications. https://www.isa.org/standards/isa-18-series-of-standards
- **ISA-TR18.2.5-2022 preview** provides the lifecycle context for performance monitoring and audits. https://www.isa.org/getmedia/3b68ebbf-eff7-476a-ad57-7b60072c7e8a/TR_18-2-5_Preview.pdf
- **IEC 62682:2022** provides a related scope covering alarms presented through the control system, including external sources. https://webstore.iec.ch/en/publication/65543
- **Understanding ISA-18.2** is an older explanatory paper hosted by ISA. Use it for terminology and state distinctions. https://www.isa.org/getmedia/55b4210e-6cb2-4de4-89f8-2b5b6b46d954/PAS-Understanding-ISA-18-2.pdf
- **Alarm System Performance Metrics**, ISA Ireland, illustrates historical performance benchmarks. Reconcile all targets with the adopted edition and site philosophy. https://isa.ie/wp-content/uploads/2016/06/Alarm_System_Performance_Metrics_Kim_Van_camp.pdf

The architecture, workflows, field names, example thresholds and release gates below are proposals. The plan does not certify compliance. A site must supply competent reviewers, operating procedures, training, maintenance, periodic assessments and independent audit evidence. The module gives operators information and records their actions. It grants no protective-function credit and issues no automatic process commands. Protective logic, remote device resets and safety-system bypasses stay outside its authority.

#### Lifecycle traceability and ownership

Assign named people for each role. Maintain a requirements register with source edition and clause, applicability and rationale, site policy, product requirement, test, evidence location, responsible person, sign-off and open exceptions. Separate mandatory requirements, recommendations and project choices.

| Stage | Accountable lead | Product capability and work product | Evidence needed for acceptance |
|---|---|---|---|
| A. Philosophy | Operations manager | Versioned philosophy, terminology, response criteria, priority matrix, classes, timing rules, roles and KPI definitions | Approved policy and effective date for each scope |
| B. Identification | Discipline engineer | Import, inventory, candidate register, origin, initiating scenario and duplicate analysis | Every source in the pilot has a recorded disposition |
| C. Rationalization | Multidisciplinary review chair | Document purpose, consequence, operator action, time available, class, priority and justification | Signed master alarm database with unresolved items separated |
| D. Detailed design | Control engineer | Detection, quality, delays, annunciation, routing, suppression, failure behavior and test cases | Trace from each definition to design and expected results |
| E. Implementation | Commissioning lead | Staged release, simulation, factory and site acceptance, training, cutover and rollback | Test records, release manifest, roster and go-live approval |
| F. Operation | Shift supervisor | Alarm summary, guidance, acknowledgement, shelving, handover and workload monitoring | Operator scenario results and shift records |
| G. Maintenance | Maintenance lead | Out-of-service register, work references, compensating measures, proof tests and return to service | Test evidence and overdue work review |
| H. Monitoring and assessment | Alarm system owner | Position-level metrics, bad actors, flood review and assigned improvements | Repeatable periodic reports and verified corrective actions |
| I. Management of change | Change authority | Impact assessment, approval, versioning, temporary changes and restoration | Before/after differences, approval trail and deployed revision |
| J. Audit | Independent reviewer | Evidence export, sampling, findings, exceptions, closure and reassessment | Signed audit, assigned actions and verified closure |

#### Release boundary

- Include native analog thresholds, digital states, momentary events requiring action, calculated points, communication status and externally generated alarm indications whose semantics are understood. Pilot only classes with approved test coverage.
- Classify raw sequence-of-events (SOE) records, operational messages, command feedback, advisories and security events separately. A candidate becomes an alarm when an abnormal situation requires a defined, timely operator response. Keep rejected candidates and the reason for their disposition.
- Include the engineering register, controlled publishing, operator interface, maintenance workflow, authenticated actions, audit journal, replay, performance reporting and backups in the production scope. Allow an earlier read-only assessment release.
- Defer automated root-cause grouping, external ticket synchronization, mobile callout, advanced dynamic prioritization and protocol-native acknowledgement writeback. Treat any later integration as a change requiring its own design and tests.

### 2. Verified starting point and impact on the design

Symbol references use paths relative to the Gortex repository prefix `json-scada-devel/`. Paths and symbols below identify the repository contracts to recheck at implementation time. Static inspection establishes the paths. Live timing, deployed options, data quality and capacity remain to be measured.

| Current owner | Behavior observed | Design consequence |
|---|---|---|
| `docs/schema.md`, `mongo_seed/b_create-db.js` | `realtimeData` carries settings and summaries. `alarmsData` stores occurrences. `soeData` has independent event acknowledgement. Priority 0 is highest and 9 lowest. | Preserve BSON types, identifiers, historical queries and ordering. Provide explicit mappings for site priorities. |
| `src/cs_data_processor/cs_data_processor.js::processRtDataMongoUpdates`, `src/cs_data_processor-go/process.go` | Two interchangeable implementations use the same processor identity. The realtime path can coalesce point updates. | Capture each relevant converted input before coalescing. Exercise both implementations separately with identical input. |
| `src/cs_data_processor-go/limits.go::alarmRangeOf`, `src/cs_data_processor/limits.js::alarmRangeOf` | Three high and three low levels, symmetric hysteresis, a single signed range and escalation logic. | Preserve exact boundary behavior in migration. Distinguish a range change from a new operator demand. |
| `src/cs_data_processor/alarmlist.js::alarmOps`, `src/cs_data_processor-go/alarmlist.go::alarmOp.models` | Earlier active rows are ended by point key before insertion. Digital state alarms and change events have different active semantics. | A point-wide deactivation cannot own independent managed conditions. Fence each point to one writer. |
| `src/cs_data_processor/alarmlist.js::AlarmWriter`, `src/cs_data_processor-go/alarmlist.go::Processor.emitAlarm` | Both processors apply backpressure and retry alarm writes with stable identities. Realtime, SOE and alarm writes use different paths. | Measure continuity across process restarts and input gaps in Phase F. Reconcile source transitions independently of occurrence history. |
| `src/server_realtime_auth/app/services/alarm-list.js::alarmListQuery` and `listAlarms` | Realtime includes active or unacknowledged rows. The viewer checks current point identity before limiting. History retains deleted tags. | Keep history stable and expose unambiguous paging, coverage and authorized totals. |
| `src/server_realtime_auth/index.js::alarmAckUpdate`, `src/server_realtime_auth/graphql-server.js::Mutation.ackAlarms@1732` | Acknowledgement can target an occurrence, point or wider scope depending on API. Some paths also clear point flags and reset digital event values. | Centralize action policy. Acknowledgement, silence, reset, return to normal and SOE acknowledgement need separate tests. |
| `src/AdminUI/src/components/AlarmsViewerPage.vue`, `src/AdminUI/src/lib/opcClient.js` | Normal, Aggregated and Historical modes exist. Aggregated can acknowledge a point. F8 can acknowledge all. Dashboard, Tabular and SVG displays also show alarm data. | Extend familiar views and shortcuts with explicit scope. Update every consumer of managed visibility. |
| `src/alarm_beep/alarm_beep.js` and processor beep handling | Reserved point −1 carries audio state, type and station groups. | Coordinate managed and legacy audio. A silence for one station must never mask a new demand elsewhere. |
| `src/mcp-json-scada-db/src/tools/alarms.ts::registerAlarmTools`, `src/backup-mongo`, `src/config_server_for_excel` | Some clients read collections directly or edit tag configuration outside the viewer. Configuration export has a narrower purpose than disaster recovery. | Inventory all writers and readers, test mixed clients and define independent backup and restore procedures. |

Resolve two migration ambiguities with recorded fixtures. First, compare HI to HIHI to HI transitions, including whether de-escalation inserts a row, sounds or changes the point summary. Second, compare return before acknowledgement against the documented summary contract. The analog conversion can clear the summary on normalization while an occurrence still awaits acknowledgement. Capture actual results and log intentional differences. Never derive the historical acknowledgement record from the current point flag.

### 3. Site discovery and alarm philosophy

#### 3.1 Establish the baseline

1. Name the site owner, operators from each shift, alarm engineer, maintenance representative, controls specialist, database owner, security reviewer and independent assessor. Agree on pilot boundaries and response coverage during outages.
2. Inventory every station, area, operating position, shift, display, audible endpoint, source system, processor instance, client version and alarm-setting writer. Record normal and alternate routing when a position is unmanned. A station permission group can span several positions.
3. Take a read-only inventory of point keys, tag names, origin, engineering units, scales, six limits, hysteresis, state text, alarm state, event flag, priority, disable flag, quality handling, communication tags and source timestamp reliability. Record ownership by PLC, device, SCADA, calculation or package.
4. Profile at least 30 representative days where available. Include startup, shutdown, communication loss, planned work, normal running and exceptional events. Record missing intervals, historical retention, clock quality and changes in staffing. Label estimates based on legacy occurrences as provisional whenever presentation or routing is unknown.
5. Produce exception lists for unconfigured limits, infinite sentinels, inverted limits, overlapping deadbands, duplicate sources, unused priorities, long-disabled points, orphaned occurrences, mismatched tag identities, conflicting settings and unreliable timestamps. Flag normally open digital points and momentary protection events for manual review.
6. Select a pilot with ordinary values, an escalating analog, a digital state, a momentary event, a communication failure, a calculation, a historical input and a cross-station authorization boundary. Include at least one operator from every affected shift in acceptance.

#### 3.2 Decisions to capture in the philosophy

- **Eligibility.** Specify what abnormality exists, who receives it, which action changes the outcome and how much time is available. Document the alternative destination for information-only events. Never convert every digital change into a managed alarm automatically.
- **Priority.** Define consequences considered, severity levels, credible outcomes, response-time bands and tie handling. Use an approved consequence-versus-time matrix. Include detection, presentation, recognition, diagnosis, execution and process response in the time budget. Escalate cases without sufficient time to engineering for redesign.
- **Classification.** Maintain classes independently of priority. For each, specify review depth, evidence, test interval, training, retention, permitted suppression, approvals, allowable bulk actions and escalation. Have appropriate specialists review any proposed safety-related classification.
- **Presentation.** Agree on labels, text, symbols, audio patterns, flash behavior, acknowledgment policy, return indication, latching, priority ordering, navigation and alternate workstation behavior. Define who receives alarms while moving between operating modes.
- **Suppression and impairment.** Define eligible classes, reason codes, duration limits, expiry handling, maximum cumulative shelving, extensions, handover, out-of-service authority, alternative monitoring, explicit return checks and invalid-mode fallback.
- **Assurance.** Specify performance goals, measurement coverage, review frequency, audit scope, data retention, restoration objectives, escalation contacts and change authority. Version these decisions and bind each released alarm to the applicable policy.

#### 3.3 Rationalization workbench

Provide a queue for proposed, under-review, incomplete, accepted, rejected, duplicate and deferred candidates. Support bulk assignment, structured imports with row-level diagnostics, side-by-side source comparisons, comments, workshop minutes and assigned actions. Preserve the imported snapshot and provenance. Bulk review cannot imply blanket acceptance.

For each candidate, record the initiating event, credible causes, consequence without action, existing independent indications, required response, latest useful response, verification of success, escalation path, priority rationale, class, point binding, operator position, associated displays and procedure revision. Capture units, setpoint basis, deadband, delay and suppression rationale. Assign ownership, review date and training needs. Record reviewer identities and dissent.

Before approval, check that the response is specific, feasible, distinguishable from adjacent alarms, and available in the operator's language. Identify duplicate indications and select the authoritative alarm while retaining relevant evidence. Require a documented disposition for all remaining candidates. Keep a retired alarm's history and prohibit reuse of its identity.

### 4. Runtime architecture and data ownership

#### 4.1 Recommended topology

Introduce a single logical alarm engine as an optional Go service under the proposed `src/alarm-management-go` boundary. Keep source decoding and engineering-unit conversion in the existing Node.js and Go processors. Maintain identical input adapters in both. Use the existing authenticated server for operator and engineering APIs, AdminUI for all screens and MongoDB for authoritative state. Keep PostgreSQL, TimescaleDB and Grafana optional for reporting. A reporting outage must leave alarm delivery and actions available.

This design centralizes timers, occurrence ownership, suppression and action sequencing in one engine. It adds a service, a durable handoff and a failover dependency. Measure their costs before committing to deployment. If the latency or deployment requirements cannot be met, assess embedding the same specified transition behavior in both processors, budget dual implementation and repeat parity tests. Never activate both architectures for the same point.

| Owner | Writes | Prohibited overlap |
|---|---|---|
| Protocol drivers and existing point producers | Existing raw updates, quality and source metadata | No direct managed alarm transitions |
| Active data processor for each partition | Converted managed inputs, existing point values, historian and SOE. Legacy alarms for unmanaged points | No managed occurrence closure, summary overwrite or managed beep generation |
| Authenticated server | Drafts, reviews, approved manifests and validated action requests | No point-wide direct mutation of managed alarm state |
| Issue service within the authenticated server | Reports, assignments, issue history, evidence references, review and notifications | Cannot write live state, release a change or acknowledge alarms. The viewer never waits for issue queries to complete |
| Active alarm engine | Effective revision, managed condition state, occurrences, transitions, action outcomes, deadlines and managed projections | No process commands, driver input modification or configuration approval |
| Audio coordinator in mixed mode | Combined station audio projection and reserved point −1 | No independent competing writer to the combined output |
| Reporting worker | Rebuildable summaries, coverage metadata and report run records | No control of annunciation, suppression or acknowledgement |

#### 4.2 Capture, ordering and recovery

1. Establish an explicit ownership manifest for each point with stable point generation, mode, processor partition, effective input boundary and monotonic ownership epoch. Modes are legacy, shadow and managed. Migrate all alarm conditions of a point together. Require capability checks across active and standby nodes before switching.
2. Capture the converted engineering value, quality flags, event indicators, source time and validity, ingest time, source identity, original event identity, sequence and configuration reference before realtime coalescing. Include changes in quality, mode dependencies and recalculation requests. Maintain raw SOE and historical semantics independently.
3. Validate the input path for normal change streams, batch lookup, experimental source queue, calculated values and system-generated points. Use the actual updated payload for each event. A later document lookup can already contain a newer value. Reject unsupported paths from managed enrollment until they can supply reliable identity and ordering.
4. Establish a recoverable cursor per input partition. Derive a stable identity from the upstream record or stream token plus point generation. Persist selected inputs and advance only the contiguous durable checkpoint. Ensure independent recovery of alarm capture never replays unrelated historian, SOE or device side effects. Limit buffering, monitor oldest pending input and retain inputs beyond the maximum supported outage.
5. Serialize transitions per point, including dependencies, timers, release boundaries and operator actions. Record the input sequence used by every decision. Process earlier accepted samples before expiring a timer. Use deterministic ordering for equal timestamps and reject obsolete timer generations. Define mode changes against an ordered dependency snapshot and log the mode evidence.
6. Use acknowledged durable writes and a tested replica-set transaction boundary for state, occurrence, immutable journal, action outcome and pending projections. Use unique operation identities for retries, including an unknown commit result. Keep the high-rate capture path batched. Benchmark write cost and avoid a multi-document transaction for every unchanged telemetry sample.
7. Publish derived point summaries, viewer updates and audio only from committed decisions. Retry projections with sequence checks. Rebuild from authoritative state when lag or drift is detected. A crash between commit and publication must neither lose the operator demand nor produce repeated new audible events.
8. Use the project's active/standby conventions with a persisted lease epoch checked at commit. An expired leader must be unable to commit after takeover. Restore pending delays, shelf expiries, outstanding actions, active conditions, audible generations and checkpoints. Reconcile current data before declaring the engine healthy.
9. When continuity cannot be proven, mark the affected interval and scope as incomplete, present degraded status through an independent health path, apply the site contingency procedure and reconcile with current valid inputs. Preserve unresolved demands. A current value cannot prove that no short-lived alarm was missed during an outage.

#### 4.3 Mixed-mode contract

- **Legacy** retains current conversion, alarm, event, audio and operator behavior. Installations without the module must need no additional service.
- **Shadow** reads the same managed inputs and writes isolated comparison data. It cannot update live occurrences, points, audio, actions, notifications or counters. Compare both the raw transition and the operator-visible result.
- **Managed** transfers alarm ownership at a known sequence. Exclude managed keys from every legacy update-many, asynchronous writer, point reset and acknowledgement path. Discard stale-epoch pending work. Require a mixed-mode-capable version on every potential writer before activation.
- **Point summaries.** Derive `alarmed` from outstanding operator acknowledgements, retain `alarmRange` as a documented signed range and `timeTagAlarm` as the last applicable annunciation time. Expose additional fields for active condition, suppression reasons, unknown quality and pending count. Keep archived raised demands separate from conditions that were never presented. Document differences for every legacy consumer.
- **Occurrence compatibility.** Preserve `alarmsData` as the operator occurrence collection. Reuse ObjectId, numeric acknowledgement, active, source timestamps, user and normal time. Add managed metadata without breaking legacy readers. Store never-annunciated suppressed activity in the transition journal. Teach every current reader how to distinguish suppressed rows and outstanding acknowledgements. Block cutover for an incompatible client that could hide or falsely announce managed alarms.
- **Audio.** In mixed mode, adapt both processors to send legacy audio requests through the coordinator. Route silence through that same authority. Track audible demand by station, position, priority and generation. Mirror the combined output for compatible consumers of point −1. Prevent duplicate local and browser playback at a shared endpoint. Prove that loss of the coordinator is detected and an approved fallback exists before enabling mixed mode.

### 5. Master alarm database and persistence

Use logical records below as a schema proposal. Finalize physical collection names, required fields, BSON types, validation, index sizes and retention after measuring pilot load. Keep stable identity separate from tag names, numeric point keys and editable display text.

| Logical record | Essential contents | Integrity and access path |
|---|---|---|
| Alarm philosophies | Version, effective scope, priority matrix, classes, restrictions, presentation and KPI policy | Unique policy and version. Immutable on approval |
| Alarm candidates | Source detail, import batch, discrepancy, owner, review outcome, disposition | Deduplicate by source and condition. Search by status, area and owner |
| Alarm definitions and revisions | Stable alarm ID, version, point generation, condition key, comparator, parameters, classification, response, routing, suppression, tests and provenance | Unique ID and revision. Detect conflicting approved bindings and missing references |
| Change and release manifests | Base revision, proposed difference, impacted scopes, evidence, reviewers, deployment state, activation boundary and rollback reference | Immutable approved content, one effective mapping per scope and epoch |
| Input records and checkpoints | Source identity, ordered payload, quality, time, epoch, partition and durable progress | Unique input key, partition and sequence index, cleanup after verified consumption |
| Condition state | Current revision, value and quality, condition, pending timers, latch, active occurrence, mode, suppression set, version and sequence | One record per alarm identity, indexed by next deadline, ownership and station |
| Existing `alarmsData` | Existing fields plus alarm ID, revision, point generation, occurrence sequence, presentation time, position, lifecycle status and closure reason | Unique managed occurrence key via partial index. Preserve legacy rows and current ObjectIds |
| Alarm transitions | Immutable event ID, state before/after, cause, occurrence, revision, source, decision time, operator, station, route, quality, request ID and sequence | Unique transition identity. Index by alarm and sequence, occurrence, position and time |
| Action requests and outcomes | Idempotency key, principal, scope, expected versions, reason, requested time, expiry, processing result and conflict detail | Unique principal and request identity. Index pending and overdue requests |
| Suppression and maintenance records | Kind, scope, authorizer, reason, start, expiry or review date, work reference, alternative monitoring, test and restoration | Index by status, expiry, position and class. Keep complete interval history |
| Annunciation and delivery records | Demand ID, position, route version, priority, committed time, delivery status, silence generation and client health | One logical demand per occurrence, position and presentation generation. Deduplicate retries |
| Assessment and audit records | Window, policy, coverage, counts, findings, assigned owner, due date, closure and evidence | Reproducible run ID and input watermark. Restrict access to authorized scope |
| Alarm issues | Issue ID, source, category, impact, status, owner, reviewer, due dates, verification criteria, disposition, version | Index station, status and due date, and owner and status. Keep work urgency independent of live priority |
| Reports and evidence links | Reporter, receipt, occurrence IDs, alarm definition and revision when available, source window, scope, snapshots, trend, SOE and relevant work references | Unique reporting principal and submission key. Permit many occurrences per issue and distinct issues for one occurrence. Preserve evidence through routine alarm cleanup |
| Issue history and notifications | Versioned transitions, reason, actor, assignment, before and after evidence, reviewer decision, delivery status | Append each issue transition with its new version in one commit. Retry notifications independently. Never publish these as operator alarms |

#### Persistence rules

- Preserve the effective alarm text, priority, response revision, units, limits, location and position at the time of occurrence. Show current guidance separately when it has changed. Keep the revision chain resolvable after renames and retirement.
- Store operational timestamps in UTC. Distinguish source, receipt, qualification, annunciation, delivery, acknowledgement, normal, reset and closure. Retain source-clock validity and clock uncertainty. Use sequence for ordering and local time with offset for presentation and exports.
- Use explicit duration units and distinguish an absent limit from zero. Preserve the existing JSON null to BSON infinity conversion at legacy boundaries. Validate threshold ordering, direction, engineering units, delay bounds, deadband, mutually exclusive bindings and cyclic dependencies.
- Keep the journal append-only for application identities. Split configuration, runtime, report and audit permissions. Record denied or invalid requests in the appropriate security trail. Use independent protected archives and restore tests where tamper evidence is required.
- Respect existing cleanup of old acknowledged inactive alarms. Extend eligibility to protect open latches, unresolved demands, ongoing maintenance, investigation holds and unreconciled projections. Never apply blind expiry to current state. Give raw inputs, journal, occurrence history, policy revisions and report summaries separate retention rules.
- Maintain matching seed, upgrade and retention definitions across MongoDB initialization, both processors and the MCP schema copies. Rehearse index creation on representative data. Inspect query plans for live lists, historical paging, station scopes, open actions and expiry scans.
- Size storage from measured inputs per second, bytes per stored input, retained seconds, transition rate, index overhead, replica count, backup copies and free-space reserve. Budget the burst buffer from peak accepted rate and the longest supported interruption. Test disk pressure before setting retention.

### 6. Alarm behavior specification

#### 6.1 Separate the state dimensions

Track physical condition, data quality, acknowledgement of each occurrence, latching, effective suppression and audible demand separately. Derive operator labels from them. A point can have an older returned occurrence awaiting acknowledgement and a new active occurrence at the same time. The following table defines proposed pilot behavior, subject to philosophy review.

| Starting condition and stimulus | Required result | Evidence and operator effect |
|---|---|---|
| Normal, valid input enters alarm region | Begin on-delay or qualify immediately | Record candidate onset. Show no premature demand |
| Pending activation, condition clears | Cancel the matching timer | Record short excursion for diagnosis without counting an annunciation |
| Activation qualifies while in service | Create distinct active, unacknowledged occurrence | Snapshot policy and response, route once and request eligible audio |
| Active unacknowledged, operator acknowledges | Keep condition active and record first authorized acknowledgement | Stop unacknowledged indication for that occurrence. Keep the active row |
| Active, condition leaves alarm region | Apply off-delay. Cancel it if the condition returns before expiry | Avoid false return and duplicate activation |
| Qualified return before acknowledgement | Keep returned, unacknowledged occurrence until acknowledged | Record normal time. Preserve the operator demand |
| Qualified return after acknowledgement | Close nonlatched occurrence | Retain duration, user and timestamps in history |
| Returned unacknowledged, new activation | Open a new occurrence with independent acknowledgement | A late acknowledgement of the former row cannot acknowledge the new one |
| Momentary event requiring response | Open an inactive, unacknowledged occurrence with its source event identity | Do not invent continuous duration. Duplicate delivery creates no second occurrence |
| Latched alarm returns | Record actual return and retain reset requirement | Allow authorized local reset only when required conditions and acknowledgement are satisfied |
| Operator silences | Silence the selected audible generation and scope | No acknowledgement, return, shelf, device reset or effect on later demands |
| Input becomes invalid, stale or uncertain | Apply approved quality behavior and show uncertainty | Never infer normal from a missing value. Preserve prior acknowledgement obligations |
| A quality or mode dependency recovers | Re-evaluate fresh input against current policy | Mark recovery decisions and distinguish current state from reconstructed history |
| Configuration changes during an alarm | Preserve the old occurrence and record the cutover | Re-evaluate under the new revision. Distinguish configuration retirement from a physical return |

#### 6.2 Detection and special cases

1. **Analog limits.** Start with a mutually exclusive range family compatible with the six existing levels. A jump across several levels selects the most severe qualifying level in that family. Specify response and priority per level. Escalation creates a distinct demand. Preserve any earlier unacknowledged occurrence when superseded. For de-escalation, explicitly choose whether the lower level needs a fresh response. A range update alone need not sound again. Add independent simultaneous conditions only after removing point-wide deactivation from every managed path.
2. **Boundaries.** The existing implementation shifts entry and exit by hysteresis and retains the prior state at the boundary. Test exact equality, missing levels, disabled limits, jumps across zero, unit conversion and threshold edits without new telemetry. Any alternative deadband method needs a new named configuration and reviewed change.
3. **Digital and event sources.** Classify steady alarm state, either-direction change, one-way event, double-point intermediate state and equipment-originated alarm independently. Map source acknowledgements separately from local operator acknowledgement. Preserve device identity and source chronology. Handle the existing digital event reset behavior only for approved local display semantics, with protection against resetting a newer occurrence.
4. **Time qualification.** Persist deadline, qualifying input, revision and timer generation. Evaluate on deadlines even without a fresh sample when the last input is still valid under policy. Cancel or restart pending qualification after an uncertain interval unless continuity is proven. Detect clock steps and verify timer recovery on restart.
5. **Quality.** Define policy for invalid, frozen, substituted, stale, test, overflow, transient and source-time-untrusted samples. Distinguish value validity from timestamp validity. A bad timestamp alone need not invalidate a valid value. Mark substituted inputs visibly. Manage communication-loss alarms independently and avoid unapproved blanket suppression.
6. **Backfill and simulation.** Historical, test and replay inputs must carry explicit provenance. Route backfill to appropriate history without changing live timers, audio or acknowledgements. Run training and validation against isolated domains with no production side effects.
7. **Initialization.** Restore open occurrences and compare fresh valid inputs. An abnormal condition first discovered on startup receives a recorded discovery time, with unknown onset if necessary. Avoid duplicate alarms on reconnection. Expose incomplete initialization and unresolved input gaps.

#### 6.3 Suppression and maintenance

| Mechanism | Who or what starts it | Required safeguards | Exit |
|---|---|---|---|
| Shelving | Authorized operator for a specific alarm | Reason, bounded duration, current state, class eligibility, visible countdown, cumulative limits and handover | Manual unshelve or server-enforced expiry, including across restarts |
| Suppressed by design | Approved deterministic mode or dependency rule | Versioned rule, inputs, validity checks, simulation, dependency graph, visible explanation and transition evidence | Rule ceases to hold or approved invalid-input fallback applies |
| Out of service | Authorized maintenance workflow with operations coordination | Work order, reason, responsible person, risk review, alternative monitoring, review deadline and escalation | Explicit restoration after appropriate checks and recorded functional test |
| Engineering disable or retirement | Approved change | Impact review, justification, effective revision, history and remaining coverage | New approved change and commissioning where applicable |

- Keep each applicable reason independently. Closing a shelf while an out-of-service record remains does not restore annunciation. Show all reasons, responsible people, expiry and the one preventing return.
- Starting a suppression must never silently acknowledge an existing demand. Keep outstanding obligations discoverable in a dedicated view and include them in handover. Record transitions during suppression when input is available. Mark periods of unavailable detection explicitly.
- On removal of the final reason, re-evaluate against fresh quality. If an unpresented abnormal condition remains, generate one demand. If an existing occurrence already covers it, apply the approved reminder policy without duplicating the occurrence. If it cleared while suppressed, retain the evidence without manufacturing an operator demand.
- Require a defined fallback for missing, stale, conflicting or oscillating mode signals. The pilot default is to withdraw unproven automatic suppression and show the dependency issue, subject to site review. Simulate simultaneous restoration of many alarms. Never introduce an undisclosed rate limiter.
- Track extensions as new actions. Notify the responsible position before expiries and escalate overdue maintenance. Never return an untested maintenance condition to service simply because a deadline passed. Block indefinite shelving and unapproved bulk suppression.
- Keep legacy `alarmDisabled` in the inventory as an unresolved disposition until reviewed. It contains no reliable explanation of intent. Never repurpose it as an automatic shelf or maintenance authorization.

#### 6.4 Worked commissioning scenario

Use a synthetic temperature point in a simulator. The following values exercise software behavior only. They have no plant design significance.

| Event | Expected outcome |
|---|---|
| HI at 80, HIHI at 90, symmetric hysteresis 1, HI qualification 3 seconds, immediate HIHI, initial value 75 | Stable normal. Equality at 81 alone does not enter HI |
| At second 1 value rises to 82, then reaches 78 at second 3 | Pending HI cancels. No occurrence or audio |
| At second 5 value reaches 83 and stays valid | At second 8 one HI demand appears even without another sample |
| At second 10 value reaches 93 before HI acknowledgement | HI is superseded with acknowledgement outstanding. HIHI receives its own identity, priority and sound |
| At second 11 acknowledge the earlier HI row from another workstation | HIHI remains unacknowledged. Point summary remains set |
| At second 15 value reaches 75, with zero off-delay | HIHI returns to normal but remains visible until acknowledged. Final acknowledgement clears the point summary |
| Repeat while HI is shelved and HIHI remains eligible | No HI presentation during the shelf. HIHI still annunciates. Another eligible level cannot silently inherit HI's shelf |
| Repeat with leader failover during qualification and duplicate delivery after commit | The same qualifying occurrence and demand counts result. Any uncertainty in the input interval is explicitly reported |

### 7. Two interfaces and their handoff

Use separate sidebar entries and independently navigable pages. Keep the existing `/alarms-viewer` under Operation. Put the proposed `/alarm-management/issues` and `/alarm-management/issues/:issueId` under Engineering. They may share the AdminUI shell, authentication and components. Opening a case must not replace a running operator console. Users with both roles can open the other workspace in a separate tab. Each screen retains its own filters, position and refresh behavior.

The viewer follows occurrence IDs and a live feed. Issue pages follow stable issue IDs and dated evidence, with an explicit refresh to add newer observations. No engineering query, analysis job or issue lock belongs on the realtime path. Reserve independent capacity for live reads and actions, cap report queries and test overload isolation.

#### 7.1 Operator interface

Extend the Vue Alarms Viewer, Point Info, Tabular Viewer, Dashboard and SVG display alarm box. Keep direct links to the relevant display, trend, raw SOE and response instructions. Preserve current screen paths and settings in legacy mode.

- **Live list.** Show priority in text and symbol, state, acknowledgement, tag, description, condition, value and units, area, start, age, quality and position. Provide pinned visibility for counts of active unacknowledged, active acknowledged, returned unacknowledged, impaired and stale alarms. Show filtered versus authorized totals, data freshness and truncation.
- **Interaction.** Keep selection stable while rows arrive. Avoid accidental acknowledgement from row reordering. Use explicit acknowledgement controls in managed mode. Make the active shortcut scope visible. Offer a preview and confirmation for permitted bulk actions. Distinguish acknowledgement of a row from acknowledgement of the whole point.
- **Optional report.** Offer Report issue from a selected occurrence. Pin the identity at open, capture the evidence and accept a category and optional note. Allow a link to an existing authorized issue. Keep incoming rows and audio active, support immediate return to response controls and issue a receipt only after durable acceptance. No report is required to acknowledge or respond. Never turn an aggregate into an implicit report on every row.
- **Aggregated view.** Show outstanding count, highest unresolved priority, newest occurrence and the oldest waiting time. Expand to individual occurrences. Obtain authoritative counts on the server so a limited page cannot hide higher priority or unacknowledged rows.
- **Response panel.** Provide cause, consequence, response steps, available response time, escalation contact, successful recovery indications, applicable mode, response revision and procedure link. Keep essential text available when external document storage is unavailable. Allow timestamped notes independently of acknowledgement.
- **Impairment and handover.** Separate shelves, design suppression, out-of-service work, overdue reviews and unauthorized configuration discrepancies. Allow filtering by area and shift. Show outstanding actions, expiring shelves and alternate monitoring. Capture handover acceptance and exceptions.
- **History.** Show an occurrence timeline with source, alarm qualification, presentation, silence, acknowledgement, suppression, return, reset and revision changes. Label missing or unreliable timestamps. Preserve deleted and renamed point history. Export the authorized interval with time zone and filter metadata.
- **Flood operation.** Preserve incoming alarms, high-priority visibility, first occurrence information and operator control of scrolling. Offer grouping and filters with conspicuous hidden counts. No automatic acknowledgement, shelving or permanent discarding under load.
- **Usability.** Follow the current toolbar, sidebar, per-user settings, keyboard navigation, responsive layout, light and dark themes and all 13 locale files. Test color-independent status, reduced motion, long translations, right-to-left text, zoom, touch targets, audio permission failure and multi-monitor use.

#### 7.2 Alarm Management for asynchronous resolution

Open to a durable issue queue with owner, due date, workflow status, report source, category and evidence window. Include saved filters for my work, unassigned, overdue and awaiting verification. Users can start from a report, periodic assessment, shift handover, maintenance record or audit finding. Keep unsent edits when a newer version arrives and require conflict resolution. Never acknowledge, silence, shelve, change live point properties or reset equipment from the issue screen.

Each issue page should preserve an investigation log, selected evidence and explicit links to controlled work. Triage, assign, investigate, review, implement through the authorized process, verify and close or reopen. The review may lead to a maintenance work order, a procedure correction, training or a formal management-of-change request. Publishing a revision does not prove the problem was solved. Require comparable evidence, operator confirmation and reviewer disposition. See the [design walkthrough and transition table](#walkthrough).

Add a role-controlled Alarm Management workspace with an inventory, rationalization workbench, master database, philosophy editor, change review, deployment status, impairment register, test calendar, performance reports and audit findings. Preserve deep links between a point, its approved alarms and its change records.

Show effective, approved and draft values side by side, with source and revision. Inline tag editors should explain managed ownership and open a proposed change. Validate imports before publishing, preview additions, edits and retirements, and show row-specific errors. Prevent a partial import from becoming an effective revision. Provide compare, simulation and impact preview before approval.

#### 7.3 API and authorization

Use shared domain services behind the existing `/Invoke/`, authenticated admin routes and GraphQL. Keep existing response shapes for legacy callers and add explicit managed operations. Extend MCP and custom applications only through the same policy and visibility rules. Protect direct database readers with appropriate database permissions and filtered access.

| Operation family | Contract | Authority |
|---|---|---|
| Live, historical, detail and timeline | Stable cursor, filter, as-of sequence, authorized totals, completeness, stale indicators and effective revision | Existing station scope plus applicable view rights |
| Acknowledge and silence | Target occurrence or explicit position scope, expected version, request identity, result by target | Preserve `ackAlarms` for permitted actions. Gate bulk acknowledgement separately |
| Report issue and attach occurrence | Receipt ID, selected source identity, immutable snapshot, category, optional note and idempotency key | Station-scoped report permission independent of acknowledgement and full issue access |
| Assign, investigate, submit, verify, close and reopen | Expected issue version, allowed transition, actor, reason, evidence and audit receipt | Scoped triage, owner and reviewer permissions. No grant of live alarm actions or release rights |
| Shelf, unshelve and extension | Alarm identity, permitted duration, reason, effective expiry, eligibility and resulting reasons | New class-aware operating rights |
| Maintenance, return and local latch reset | Work reference, risk controls, evidence, approvals and expected current state | Separate maintenance, operations acceptance and reset rights |
| Propose, review, approve, release and rollback | Immutable base version, differences, affected scope, validation, evidence and outcome | Separate author, reviewer and deployer responsibilities according to policy |
| Performance, evidence and exports | Reporting window, policy, coverage, filters, data watermark and provenance | Scoped analyst and audit rights. Record sensitive exports |

1. Resolve current server-side rights at action time, including `group1List` and the existing convention that an empty list grants unrestricted station scope. Test mixed-role resolution. Apply scope to list, count, detail, history, subscriptions, exports and mutations. Resolve historical and current authorization when a point moves. Do not expose restricted counts through aggregates.
2. Require identified users for managed writes. Seed new rights conservatively. Update role models, effective rights, AdminUI role management, GraphQL types, MCP and role import/export. A user able to edit tags must not automatically gain release or suppression authority.
3. Validate IDs strictly. A malformed supplied occurrence ID must fail. It must never widen into point-wide acknowledgement. Bind bulk actions to an authorized snapshot of occurrence IDs, with a cutoff and expiry. Return applied, already applied, conflicted, skipped and rejected results. Later arrivals remain untouched.
4. Use idempotency keys and expected versions. Recheck authorization and eligibility at execution for queued actions. Preserve the first acknowledgement actor and time. Reject expired commands after reconnect. Distinguish queued, committed, rejected and unknown outcomes. Show success only after durable commit.
5. Keep operator notes, alarm actions, change history, security incidents and SOE separate, joined by correlation IDs. Preserve existing user-action logging. Record reason, origin, timestamp, actor, affected objects and before/after evidence. Sanitize displayed text and spreadsheet exports.
6. Review every alternate change path including point properties, `auth/updateTag`, GraphQL, Excel configuration, project imports, CLI, MCP, driver auto-creation, soft-PLC deployment and direct database maintenance. Reject unapproved managed changes or quarantine them for review. Detect out-of-band drift against the effective manifest and notify the owner.

### 8. Monitoring, assessment and continuous improvement

#### 8.1 Measurement contract

Count a logical annunciation when the engine commits a new operator demand to a position. Track successful delivery separately so a failed display cannot make alarm performance look better. Count one demand per assigned position and presentation generation, independent of the number of browsers or refreshes. For plant-wide occurrence counts deduplicate by occurrence identity. Distinguish reminders, reassignment, restoration, test events and raw changes. Never infer workload from current active rows, beeps, SOE counts or acknowledgement totals.

Version each metric, formula, threshold, inclusion rule, time base and operating-position mapping. Record actual staffing, mode and routing changes. Use complete aligned intervals for benchmark reporting and optionally rolling windows for live indications. Label missing data, partial windows and unstaffed periods. Publish coverage alongside results. A gap is never a zero-alarm interval.

| Report | Calculation | Follow-up |
|---|---|---|
| Workload | New demands per staffed position per 10 minutes, hour and day. Report mean, percentile, maximum and distribution | Compare shifts, areas and modes against approved targets |
| High-rate windows | Complete 10-minute windows over the configured count divided by all complete eligible windows | Drill down to contributing alarms and concurrent operational changes |
| Floods | Enter and exit using separately configured thresholds and consecutive-window rules. Measure duration, peak, total demands, time in flood and windows crossing report boundaries | Reconstruct the first demands, sequence, common dependencies and operator feedback |
| Priority balance | Compare configured distribution with actual annunciated distribution by position, class and operating mode | Investigate priority inflation and misrouted high-priority alarms |
| Frequent alarms | Rank alarm identities by count, top-ten contribution and recurrence after corrective work | Assign review owners and verify sustained improvements |
| Chattering and fleeting alarms | Repeated qualified cycles within the policy window and brief active durations respectively. Track cancelled candidates separately | Review instrumentation, mode logic, thresholds and response need before tuning |
| Standing and stale alarms | Active population at snapshot and continuous active age beyond policy. Track returned unacknowledged backlog separately | Identify continuing abnormal conditions, maintenance needs and unresolved demands |
| Operator timing | Presentation to first acknowledgement, documented response and process return as separate distributions. Include still-open counts and age | Acknowledgement alone cannot demonstrate correct action or timely recovery |
| Suppression exposure | Count, duration, repeated extensions, overdue work, suppressed transitions, expired shelves and unauthorized changes | Review impairments by shift, class and reason. Avoid double counting overlapping intervals |
| System integrity | Input gaps, lag, stale clients, failed audio, time uncertainty, delivery failures, missed deadlines and configuration drift | Open operational incidents and flag affected reports |
| Lifecycle health | Incomplete rationalizations, overdue tests, temporary changes, training gaps and audit findings past due | Management review and assigned corrective actions |

For planning, include a configurable comparison profile with historical examples of 1–2 demands per 10 minutes per position, fewer than 1% of complete 10-minute windows above 10 demands, and a stale-alarm review threshold of 24 hours. These examples come from the ISA Ireland presentation cited in section 1. They are starting points for review. Approve the actual thresholds, flood algorithm and exceptions locally. The percentage of high-rate windows and percentage of elapsed time in flood are different measures.

#### 8.2 Reporting pipeline and governance

- Build repeatable aggregates from the transition and presentation records with a checkpoint, a late-arrival correction window and idempotent recomputation. Preserve original signed reports when issuing corrections. Store the interval, exclusions, revision, input watermark, data coverage and calculation version.
- Provide a real-time workload indicator, shift handover summary, daily exception report, monthly assessment and on-demand audit package. Start with native views. Add an optional reporting projection to the established SQL and Grafana infrastructure once the metric dictionary is stable.
- Proposed cadence follows operating responsibilities. Operators review outstanding demands and impairments every shift. The alarm owner reviews frequent, fleeting and stale alarms weekly. Operations and engineering review policy targets, recurring floods and overdue actions monthly. Set the independent audit schedule in the philosophy.
- Every recurring problem receives a finding, accountable owner, due date, proposed correction, change record, test evidence and post-change review. Compare equivalent operating periods and confirm the reduction did not conceal lost input, missing delivery or additional suppression.

### 9. Management of change, deployment and audit

#### 9.1 Revision workflow

1. Create a request against an immutable approved baseline. Identify the operational problem, proposed change, affected alarms, stations, positions, users, procedures, displays, dependencies, interfaces and risk class.
2. Calculate and review changes in thresholds, units, priorities, delays, routing, suppression, permissions and active occurrences. Detect concurrent edits against the same baseline. Require an explicit resolution and invalidate previous approvals if reviewed content changes.
3. Replay representative normal, abnormal, impaired and recovery periods. Compare expected demand counts, presentation times and hidden conditions. Include direct jumps, stale input and maintenance transitions. Explain each difference against the proposal.
4. Obtain operations, engineering and class-specific approvals. Record the exact reviewed content, identity, time and evidence. Enforce separation where required. Define an expedited temporary change process with justification, expiry, restoration plan and retrospective review.
5. Stage the signed-off revision. Validate every required dependency and compatible node, verify operator training and backup, and select an effective sequence. Report readiness per node. Abort activation when readiness, authorization or current baseline differs.
6. Activate a complete approved scope. Record effective sequence and compare the installed configuration with the manifest. Resolve edits that touch open alarms, shelves, timers and work orders explicitly. Preserve historical responses and outstanding obligations.
7. Verify live delivery and response guidance with operations. Close the request only after post-deployment review. Rollback is another recorded release referencing a prior approved revision. Keep intervening events, acknowledgements and operator actions.

#### 9.2 Test, maintenance and audit evidence

Maintain a test plan per alarm class covering source stimulation, detection, timing, priority, visual and audible presentation, guidance, acknowledgement, return, suppression and recovery. Record tester, witness where required, expected and observed results, equipment or simulator used, time, revision, deviations, corrective work and next due date. Require an explicit failed-test disposition.

Provide an audit export containing policy versions, inventory and disposition, current and historical approved definitions, deployed-versus-approved comparison, representative occurrence timelines, change and emergency records, impairment intervals, training attestations, test records, performance reports with coverage, findings and closure evidence. Include a manifest and integrity check. Support authorized review without runtime write access.

### 10. Delivery backlog and sequencing

Use [the engineering phases](#build-order) for the software development tasks, component dependencies, proposed pull requests and automated release checks. The packages below also cover site responsibilities. Software release readiness and authorization to activate a managed runtime are separate decisions.

The following work packages are proposed development boundaries. Each ends with a reviewable deliverable. Field commissioning depends on site access and change windows. Do not use a calendar deadline in place of an acceptance gate.

| Package | Depends on | Primary owners | Deliverables and exit gate |
|---|---|---|---|
| 0. Baseline | None | Operations, QA, data engineering | Inventory report, source map, existing behavior fixtures, workload baseline, missing evidence and pilot scope signed off |
| 1. Philosophy and requirements | 0 | Operations and alarm engineer | Policy, priority matrix, position map, role matrix, traceability register and confirmed acceptance budgets |
| 1A. Independent issue pilot | 0, 1 | Server, UI, operations and engineering | Separate navigation, report receipts, queue, assignment, evidence, work references and reviewer closure against existing alarm history. Demonstrate live operation while the issue service is unavailable |
| 2. Capture and failover experiment | 0 | Processor and database engineers | Replay both processor paths under load. Prove transient preservation, stable identity, bounded lag, crash recovery and isolation from legacy output |
| 3. Master database | 1 | Backend and UI engineers | Versioned definitions, import preview, review workbench, validation, revision comparisons, approval records and pilot rationalization |
| 4. Durable runtime | 1, 2 | Runtime and processor engineers | Source adapters, timers, state machine, journal, checkpointing, ownership, reconciliation and deterministic replay in shadow |
| 5. Operator actions and security | 3, 4 | Server and security engineers | Shared action service, station authorization, idempotency, guarded configuration, bulk scope and negative tests across APIs |
| 6. Operator experience and audio | 4, 5 | UI, runtime and operations | Live and historical views, response guidance, position audio, shift handover and operator usability trial |
| 7. Suppression and maintenance | 3–6 | Runtime, UI and maintenance | Shelving, design suppression, out-of-service, return checks, overdue escalation, restart and overlap tests |
| 8. Assessment and audit | 1A, 3, 4, 5 | Data engineering and alarm owner | Independent metric fixtures, coverage, reports, finding-to-issue handoff, evidence export and replay comparison |
| 9. Deployment and recovery | 2–8 | Platform, QA and operations | Supported packages, upgrade checks, backup restore, failover, load and rollback rehearsals, training and factory acceptance |
| 10. Pilot | 9 | Commissioning lead | Shadow discrepancy resolution, site acceptance, controlled ownership transfer, shift observation and acceptance review |
| 11. Expansion | 10 | Site owner | Repeatable area rollout, lessons incorporated, periodic reviews and independent audit |

Start packages 1 and 2 in parallel. Prepare operator mockups and report definitions during rationalization. Build reporting against agreed fixtures while the operator workflow is being integrated. Defer effort commitments until package 2 establishes the cost of durable capture. Estimate software and site engineering separately. Size site work by candidate count, measured workshop throughput, unresolved exceptions, alarm classes, test effort per condition and shifts to train.

#### Repository implementation map for future changes

| Area | Planned work and verification |
|---|---|
| `src/cs_data_processor` and `src/cs_data_processor-go` | Add identical enrollment, normalized input, ownership and audio handoff rules. Review limits, alarm lists, queues, coalescing, retention, redundancy and metrics. Keep observable outputs and shared cases aligned. |
| Proposed `src/alarm-management-go` | Engine, durable input consumer, deadlines, action handling, journal, configuration activation, projections, leadership and health. Create its local DOX contract and update the source and root indexes when introduced. |
| `src/server_realtime_auth` | Shared list and action services, authenticated controllers, role definitions, rights resolution, GraphQL, configuration gates, audit, exports and project import. Exercise authenticated and legacy modes. |
| `src/AdminUI`, `src/alarm_beep` | Preserve the operational viewer and add a separate issue queue, investigation and verification pages. Extend dashboard, point properties, tag and role editors, navigation, audio health, all locales and browser benchmarks. Test physical audio endpoints as well as browser behavior. |
| `mongo_seed`, `docs/schema.md`, `src/mcp-json-scada-db` | New records, indexes, access rules, schema mirrors, tools and resources, seed and upgrade parity. Preserve existing historical readers. |
| `src/backup-mongo`, Excel service, CLI, custom apps, project import and external integrations | Export and validate approved configuration separately from operational recovery. Enforce managed ownership and eliminate alternate unreviewed write paths. |
| `src/benchmark`, optional `sql` and `conf-templates` | Add independent transition accounting, realistic bursts, optional rollups and dashboard provisioning. Keep reporting isolated from online alarm delivery. |
| Docker images, compile and demo Compose, Supervisor, Windows, Linux, Ubuntu and RHEL packaging | Add optional service build, version checks, startup order, service account, configuration, health, logs, allowed nodes, upgrade and rollback. Keep both Dockerfiles synchronized outside their existing differences. |
| Documentation and operations | Update architecture diagrams, installation and upgrade guides, per-component contracts, schema, role matrix, operator handbook, training cases, test procedures and incident runbooks. Recheck Markdown links and examples. |

### 11. Verification and release gates

#### 11.1 Independent verification strategy

Use a simulator with an externally recorded ordered input trace, deterministic clock, independently reviewed expected transition table and isolated replica set. Compare every transition and operator action with the expected ledger. Comparing only final point values misses brief alarms. Exercise both processor implementations separately. Define a normalization list for generated IDs and clocks while checking BSON types, order and meaning.

| Test area | Minimum scenario set | Pass condition |
|---|---|---|
| Existing behavior | Module absent, disabled, legacy-only, mixed deployment, old clients, older documents and mode switches | No unintended change to legacy alarm, SOE, historian, point, audio or API contracts |
| Detection | Boundary equality, missing limits, reversal, escalation, de-escalation, point changes during delay, digital states, single pulse and duplicate source messages | Exact expected condition, occurrence and demand sequence |
| Quality and time | Invalid, frozen, substituted, time drift, late packets, backfill, delayed delivery, idle input and daylight-saving changes | No invented normal, false live demand or silent uncertainty |
| Concurrency | Two operators acknowledge, a late action follows a new occurrence, shelf expires during acknowledgement, concurrent policy update | Deterministic versioned outcome, preserved first actor and no unintended scope |
| Suppression | Expiry while offline, overlapping reasons, bad mode input, unauthorized extension, active restoration and clear during shelf | Correct effective reason, timeline and demand count with no hidden outstanding action |
| Security | Restricted station, unrestricted role union, revoked rights, malformed ID, expired request, cross-area counts, direct edits and export access | No unauthorized data or action. Rejections are visible and attributable |
| Reliability | Kill after capture, before commit, after commit before audio, primary election, network partition, full queue, disk pressure, stale leader and lost resume token | No duplicate authoritative effects. Detect gaps and demonstrate reconciliation or declared degraded operation |
| Presentation | Rapid reorder, bulk snapshot, limited results, browser reconnect, blocked audio, physical speaker failure, multiple terminals, translations and high zoom | Users can identify the correct demand, see limitations and act on the intended occurrence |
| Reporting | Known synthetic day, overlapping floods, position transfer, duplicate tabs, gaps, incomplete windows, late events and revisions | Independent hand calculations reproduce all published metrics and coverage |
| Recovery | Restore configuration alone, restore full operational snapshot, replay outstanding inputs, downgrade attempt and reversal of ownership | No resurrection of stale shelves, silent acknowledgement, duplicate audio or unowned point |
| Audit | Pick a sample from each class, including retired and changed alarms | Reviewer can reconstruct approval, deployed configuration, operator evidence and subsequent action |
| Workflow independence | Report during a flood, retry after a timeout, acknowledge after reporting, close while another occurrence is active, stop the issue service | One report receipt, correct pinned occurrence, uninterrupted live actions and no cross-workflow state changes |
| Asynchronous resolution | Shift transfer, conflicting assignments, restricted evidence, expired history, failed work, inadequate coverage and recurrence after closure | Owner and history survive, scope enforced, closure blocked on missing evidence, reopening preserves the earlier decision |

#### 11.2 Performance and observability

- Before performance testing, assign numeric budgets for input-to-qualification overhead, qualification-to-display and audio, action commit, shelf expiry error, acceptable stale age, failover, recovery and reporting lag. Derive them from the shortest approved response budget and measured baseline. Measure intentional delays separately. An unset budget blocks pilot approval.
- Test baseline, measured normal traffic, observed peak, an agreed overload multiple, concentrated single-point chatter, many simultaneous points, mass restoration, concurrent historical queries, scheduled cleanup and loss of a database member. Include sustained operation long enough to exercise daily jobs and a shift handover.
- Capture throughput, p50/p95/p99 and maximum latency by stage, memory, CPU, disk growth, queue age, transaction retries, checkpoint distance, missed deadlines, stale clients, unconfirmed deliveries and reconciliation differences. Compare managed and legacy paths on the same hardware.
- Extend the repository's Node.js processor tests, Go tests and vet checks, processor parity comparison, disposable MongoDB integration checks and latency comparison. Use the existing end-to-end benchmark and AdminUI production build, lint and viewer benchmark suites. Retain the existing 5,000 realtime and 2,500 historical alarm-row scenarios and add larger flood and paging cases.
- Instrument a separate heartbeat and delivery-health path visible when the engine itself cannot raise a health alarm. Define a named on-call owner and response procedure for lost leadership, capture lag, stalled timers, stale configuration, unavailable audio, missing input and full storage.

#### 11.3 Minimum production acceptance

1. Every enrolled condition has a known source, owner, approved action, response-time rationale, priority, class, route, effective revision and passing test. No unexplained disabled point, source overlap or unsupported client remains in the cutover scope.
2. The reference traces have zero unexplained missing or duplicate managed demands, unauthorized changes or incorrect acknowledgements. Every intentionally induced unrecoverable input gap is detected and clearly displayed. Projection counts and the journal reconcile.
3. Both processors, all eligible standby nodes and required clients meet the agreed performance and recovery budgets under representative load. A healthy legacy-only installation remains operable without the new service.
4. Each affected shift demonstrates acknowledgement, silence, identifying the correct response, handover, shelving, impairment recognition, communications loss and emergency fallback. Maintenance demonstrates restoration. Supervisors approve the interface and instructions.
5. A reviewer can reproduce sample reports, identify incomplete intervals, verify the deployed release and trace a change from proposal to tested result. Restore and rollback rehearsals have named witnesses and recorded outcomes.

### 12. Migration and operating runbook

#### 12.1 Preparation and shadow

1. Inventory live software versions, processor assignments, redundancy settings, integrations and active users. Confirm that every writer understands the ownership epoch. Document rollback responsibility, maximum decision time and alternate monitoring arrangements.
2. Back up the database and release artifacts and perform an isolated restoration. A configuration export alone cannot recover outstanding occurrences, acknowledgements, audit history, checkpoints, work orders or timers.
3. Apply additive schema and index changes, then deploy compatible readers, API services, processors and the engine with legacy ownership intact. Verify ordinary traffic, SOE, historical export, beep and acknowledgement before starting shadow evaluation.
4. Import existing points as draft candidates. Preserve the original settings and priority. Resolve disabled, unmapped, conflicting and duplicate sources manually. Historical occurrences retain their old identifiers and uncertain fields. Never invent approval, delivery or response evidence.
5. Run shadow evaluation across representative conditions and shifts. Supplement missing scenarios with isolated playback. Classify differences as expected policy change, legacy behavior, input uncertainty or defect. Require a named disposition for every unexplained discrepancy.

#### 12.2 Controlled transfer

1. Announce the approved change window. Confirm staffing, current alarm coverage, healthy active and standby nodes, valid policy, recent backup, functioning audio and readiness of the alternative procedure.
2. Freeze configuration changes for the selected scope. Establish a cutover sequence, preserve incoming data and drain legacy writes through the boundary. Keep operator actions available through an ordered, reconciled handoff or use the approved alternate procedure.
3. Reconcile active acknowledged, active unacknowledged and returned unacknowledged rows. Bind each to an explicit managed identity or retain it as a visible legacy obligation. Never mass acknowledge, replay all historical alarms or silently discard an ambiguous open occurrence.
4. Transfer ownership in one fenced operation for the approved scope. Initialize the managed state from verified evidence, replay buffered inputs after the boundary, reconcile actions and verify summaries, lists, audio and history from each affected position.
5. Observe the first shifts with operations and engineering. Log issues, compare transition and delivery counts, review impairment registers and verify that the prior writer remains inactive for the scope. Expand only after the acceptance gate is signed.

#### 12.3 Rollback and disaster recovery

Trigger the agreed incident procedure for lost or duplicate demands, unbounded lag, stale leader writes, missing audible coverage, authorization failure, unresolved state divergence or inability to verify operator coverage. Distinguish rollback of a configuration release from transfer back to the legacy runtime.

- Place the affected position on its approved alternate monitoring arrangement. Stop further enrollment. Preserve logs, input records, current state, action receipts and deployment versions. Maintain alarm visibility during the decision.
- For a configuration defect, stage the last known approved revision and apply the normal controlled activation process. Keep intervening alarm history and operator actions.
- For a runtime reversal, fence the managed writer at a recorded boundary. Drain accepted work and reconcile open demands. Translate only representable settings. A legacy point cannot necessarily reproduce independent conditions, latches, active suppressions or class rules. Prepare a reviewed equivalent or maintain alternative coverage before releasing ownership.
- Restore legacy ownership and audio routing together, replay only the appropriate pending input interval, verify every open obligation and test a known alarm path. Retain the managed history read-only. Never restore an old database snapshot over newer operator actions as a routine rollback.
- For disaster recovery, restore a consistent verified backup in isolation, replay retained inputs and committed actions, check time and expiry handling, validate evidence continuity and compare live source state. Obtain operations acceptance before enabling presentation. Document unrecoverable intervals and corrective work.

### 13. Decisions and immediate work orders

| Decision | Proposed starting point | Required before |
|---|---|---|
| Applicable standard and site scope | ISA-18.2-2016 planning basis with a licensed requirements review and site-specific applicability register | Philosophy approval |
| Position and routing model | Named staffed positions mapped separately from station permissions | Workload assessment and pilot selection |
| Engine and durable input cost | Optional single Go engine plus matched processor adapters. Benchmark the handoff early | Runtime architecture commitment |
| Legacy behavior differences | Preserve unmanaged behavior. Review de-escalation, event reset, stale quality and return-before-acknowledgement explicitly | Managed definition approval |
| Priority, class and suppression policy | Preserve numeric priority ordering. Require approved site mapping and class controls | Operator trials |
| Service interruption and rollback | Predefined recovery and latency budgets, alternate coverage and tested equivalent for every pilot point | Live ownership transfer |
| Retention and evidence | Separate configuration, audit, operational, report and raw replay lifetimes | Storage procurement and production rollout |

**First development iteration**

1. Operations and engineering complete the pilot source inventory, classify a representative alarm set and produce a first philosophy draft.
2. QA records legacy traces for escalating analog values, digital events, return before acknowledgement, mixed station rights, backfill, disabled points, audio and restart.
3. Processor engineers demonstrate a brief abnormal excursion that returns within one coalescing interval. Compare raw input, converted values, stored occurrences, visible demands and audible requests in each implementation.
4. Database and runtime engineers measure recoverable input capture and leader takeover on a disposable replica set. Quantify storage, lost-input detection, maximum lag and impact on the existing historian.
5. The interface team walks operators through the worked example, including stale screens, aggregate acknowledgement, impairment and handover. Have another shift investigate and verify AM-142 without using live actions. Record misunderstandings and revise the acceptance criteria.
6. The project owner reviews the evidence, resolves the architecture decision, estimates the remaining work by package and approves or revises the pilot boundary. No production alarm changes are part of this iteration.

## Engineering phases

[Site proposal](#site-proposal) · [Measurement records](#measurement-records) · [Current qualification status](#alarm-management-implementation-plan)

- [Build order](#build-order)
- [A. Protect the existing alarm path](#a-protect-the-existing-alarm-path)
- [B. Build the issue service independently of realtime actions](#b-build-the-issue-service-independently-of-realtime-actions)
- [C. Deliver a complete issue across two UIs](#c-deliver-a-complete-issue-across-two-uis)
- [D. Integrate and release asynchronous issue tracking](#d-integrate-and-release-asynchronous-issue-tracking)
- [E. Rationalization, controlled revisions and assessment](#e-rationalization-controlled-revisions-and-assessment)
- [F. Decide whether durable capture is viable](#f-decide-whether-durable-capture-is-viable)
- [G. Run the alarm engine in shadow](#g-run-the-alarm-engine-in-shadow)
- [H. Integrate managed operation in a test environment](#h-integrate-managed-operation-in-a-test-environment)
- [I. Implement reporting and audit exports](#i-implement-reporting-and-audit-exports)
- [J. Package the software and implement upgrade tooling](#j-package-the-software-and-implement-upgrade-tooling)
- [K. Automate regression and release qualification](#k-automate-regression-and-release-qualification)
- [L. Resolve operational review findings](#l-resolve-operational-review-findings)
- [Suggested first pull requests](#suggested-first-pull-requests)

**Start with a single end-to-end feature.** Select an existing alarm occurrence in Alarms Viewer, send a report and retrieve the resulting issue in a separate Alarm Management page. Prove that the report leaves the live alarm untouched. Build assignment, investigation and verification on that foundation.

This backlog is for backend, frontend, database, runtime, test and build engineers. Each checkbox is proposed development work. Each phase ends with a reproducible software check. Site configuration, operator training, commissioning and authorization to change live operation remain in [the site proposal](#site-proposal), sections 3 and 9–13. Use synthetic inputs and isolated databases throughout development.

### Build order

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

### A. Protect the existing alarm path

- [x] **A1** Build a disposable MongoDB replica-set fixture from `mongo_seed/b_create-db.js`. Seed two stations, restricted and unrestricted users, a report-only user and a reviewer. Map display reference #70821 to a real BSON ObjectId. Include returned unacknowledged and active acknowledged rows, deleted tags and reused point keys.
- [x] **A2** Add regression cases around `src/server_realtime_auth/app/services/alarm-list.js`, `index.js` and `graphql-server.js`. Pin active-or-unacknowledged selection, station filtering before limits, historical behavior, occurrence and point acknowledgement and digital event reset.
- [x] **A3** Extend the AdminUI viewer test harness with a changing row order, a limited result set and an unavailable issue endpoint. Capture current Normal, Aggregated and Historical modes, F8 scope, selection and sound behavior.
- [x] **A4** Record baseline query plans, request counts, p95 and p99 live read and acknowledgement latency, refresh cost, heap and database load. Store fixture size, test hardware, versions and repeat count. Define regression tolerances in the benchmark configuration before comparing branches.
- [x] **A5** Specify independent capabilities for issue reporting, management pages, register editing and runtime mode. Default existing installations to legacy behavior. A missing capability on an older server hides the associated controls. Client visibility never grants server access.

**Merge check** — Run the suite against the unmodified legacy paths. With every added feature disabled, the viewer makes no issue requests and existing API responses, processor outputs and audio behavior remain unchanged.

#### Reproducing the legacy baseline

1. In `src/server_realtime_auth` with dependencies installed and local Docker available, run `ALARM_BASELINE=1 node --test alarm-regression.js`. The suite starts an isolated MongoDB 8 replica set and authenticated API. The synthetic reporter and reviewer have no live acknowledgement rights. Actual issue permissions belong to B. The digital event fixture uses the #70821 reference to test reset behavior.
2. In `src/AdminUI`, build with `npm run build`. Use the Playwright and Chromium setup in `tools/benchmark-alarms.mjs`. Run `ALARM_REGRESSION=1 RUNS=1 node tools/benchmark-alarms.mjs` independently. The stub returns 503 for issue requests. Missing capabilities must yield zero such requests. Playback assertions check browser audio calls, not physical speakers.
3. With regression mode unset, run `RUNS=3 node tools/benchmark-alarms.mjs` and separately `RUNS=3 HEAP_ONLY=1 node tools/benchmark-alarms.mjs`. The viewer figures use simulated responses. API percentiles use real sequential loopback requests over a shrinking list of outstanding occurrences. Database counters cover all activity in the temporary server during the sample.
4. Use `alarm-benchmark.json` as the comparison configuration. The recorded API run is an initial reference. Before comparing changes, collect at least three runs per build on the same host, alternating order. Compare median per-run percentiles for both read and acknowledgement, and median values for the other metrics. Investigate increases above the configured percentages and any change in query plan, acknowledgement targets or legacy issue traffic. These are proposed engineering tolerances, not production latency guarantees.

#### Capability contract for subsequent phases

Keep this contract dormant in Phase A. No production schema, endpoint or feature flag is required to run the baseline. In B, extend the authenticated session check with optional server capabilities separate from user rights. Resolve each independently and deny unknown values. Keep the old session fields compatible.

| Proposed capability | Missing or disabled | When enabled |
|---|---|---|
| `issueReporting` | No report control, duplicate lookup or issue request | Allow reporting only with station-scoped report permission, even without management access |
| `issueManagement` | No navigation, route access or background queue polling | Lazy-load the issue workspace for authorized users. Check each read, transition and evidence request on the server |
| `registerEditing` | No register mutation controls or writes | Permit authorized draft changes only. Approval and release need separate rights |
| `runtimeMode` | Legacy detection and acknowledgement | Shadow isolates outputs. Managed mode additionally requires server-confirmed ownership for each point. UI state cannot transfer ownership |

On logout, user change or revocation, invalidate cached permissions and cancel affected queries. During a session outage retain the current live alarm display with a freshness indication. Never switch a managed writer to legacy on a failed browser request. Server-side ownership and the established recovery procedure remain authoritative.

### B. Build the issue service independently of realtime actions

**Primary areas** — `mongo_seed`, `src/server_realtime_auth`, `docs/schema.md` and the MCP schema copies.

#### Persistence and API contract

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
| `transition` | Apply the [case state diagram](README.md#case-state-diagram). Validate required owner, work references, review evidence and reasons by transition | Reject skipped review, missing evidence, stale version and unauthorized closure |
| `evidence`, `history` | Page only authorized supporting records. Preserve original evidence if linked source rows expire | Missing evidence yields explicit incomplete coverage and blocks claims of verified improvement |

For the first release, constrain a case to one station. Cross-station analysis can link separately authorized cases later. Use atomic version checks and a transaction for the report, case, history and pending notifications. If an insert races a retry, resolve the unique submission key and compare its fingerprint. Return success only after commit. A notification retry must never repeat the original transition.

#### Implementation tasks

- [x] **B1** Define separate records for issues, submitted reports, evidence and append-only issue history. Bind a report to source occurrence ID, station, point generation when known, observation window, reporter and submission key. Keep a bounded immutable snapshot so routine history cleanup cannot erase the basis for a decision.
- [x] **B2** Add an idempotent upgrade for existing installations and matching fresh-install seeds. Index unique submission keys per principal, station and status by due date, owner and status, and evidence by occurrence. Test migration twice and on a database with older alarm rows.
- [x] **B3** Define report, search, detail, assign, comment, link duplicate, submit for review, record work, verify, close and reopen operations. Validate expected issue version, actor, allowed transition and required fields. Commit each transition with its audit entry. Return a durable receipt before notifying users.
- [x] **B4** Extend `app/models/role.model.js`, `app/services/user-rights.js`, role seeds and AdminUI role editing together. Separate report-only, triage, investigation, review and audit permissions. Intersect every read and mutation with current station rights. Check linked evidence, duplicate suggestions, counts, exports and notification recipients. A report-only user can retrieve a receipt without seeing restricted case notes.
- [x] **B5** Bound result pages, evidence periods, query times and concurrency. Give live reads and acknowledgements priority under contention. Prevent issue operations from invoking alarm acknowledgement, event reset, silence, suppression, configuration release or device commands.
- [x] **B6** Prepare backup and restoration of issue data and history separately from project configuration import. Expose pending receipt age, failed notifications, concurrency conflicts and unavailable evidence.

**Implementation status** — The service is opt-in. See `src/server_realtime_auth/README.md` for switches, payloads and recovery. The in-app inbox is transactional. Verification uses reviewer attestations. Phase C owns the two UI entry points. B5 has a four-request admission limit, bounded database reads and live-state isolation tests. The contention regression blocks all four issue slots, checks that additional issue work receives `BUSY` and requires a live list and acknowledgement to finish before the blocked reads return. This checks isolation on a disposable replica set. Site capacity testing remains part of rollout.

**Exit evidence** — Server tests show one accepted report after a lost response and retry, a conflict for concurrent owners, rejection after rights revocation and no live document changes from any issue action. Compare fresh and upgraded database indexes.

**Rollback** — Disable issue writes and preserve records for authorized read-only review. Revert application routes if necessary. Leave additive collections intact.

### C. Deliver a complete issue across two UIs

**Primary areas** — `src/AdminUI` viewer, navigation, role editor, locale files and separate Alarm Management pages. Use the five screen designs in this folder as review fixtures.

#### Vue component boundaries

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

### D. Integrate and release asynchronous issue tracking

- [x] **D1** Build a browser test with separate operator and investigator sessions against the seeded server. Select #70821, reorder the grid, submit the pinned occurrence, retrieve AM-142 from another session and verify exact source identity.
- [x] **D2** Interrupt the response after commit, retry and assert one receipt and one creation event. Try simultaneous assignments, role revocation, duplicate linkage, invalid transitions, missing evidence and reopening. Check version history after every operation.
- [x] **D3** Snapshot `alarmsData`, `soeData`, `realtimeData` including point −1 and `commandsQueue` with external producers paused. Exercise all issue mutations. Assert no writes to those collections. Then independently acknowledge and normalize the source and assert unchanged issue status.
- [x] **D4** Run an issue search and evidence query during a simulated flood. Inject slow queries, server errors and unavailable issue storage. Compare live behavior with A4. Verify no unbounded retries or blocking calls on the live refresh path.
- [x] **D5** Test older server with new UI, new server with older UI, upgrade twice, restore issue history and disable the feature after creation. Confirm no new engine, SQL service or processor upgrade is needed for release 1.

**Release 1 candidate** — The local server and AdminUI package, migration instructions in [Release 1](#release-1) and measurements in `phase-d-results.json` cover the software checks. External publication and site activation are separate decisions. A failure in issue storage must leave the existing alarm path usable. A rollback preserves all issue data.

### E. Rationalization, controlled revisions and assessment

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

### F. Decide whether durable capture is viable

- [x] **F1** Feed identical traces separately through `src/cs_data_processor` and `src/cs_data_processor-go`. Compare converted input before coalescing with final point values, SOE, occurrence rows and audio. Include multiple transitions within one flush interval.
- [x] **F2** Compare change-stream, batch lookup and enabled queue paths. Demonstrate recoverable event identity, order, checkpointing and gap detection for each candidate source. Exclude unsupported paths from managed enrollment.
- [x] **F3** Measure write amplification, storage per retained hour, maximum backlog, recovery speed and added latency. Interrupt capture before and after commit, force a leader change and exhaust the replay window.
- [x] **F4** Compare a dedicated Go engine with equivalent logic in both processors against A4, support burden and parity cost. Record the decision, rejected options, open risks and revised estimate.

**Exit evidence** — Independent accounting reconciles every expected transition or explicitly identifies an induced unrecoverable gap. No capture work changes legacy outputs. If the design fails, remove the experimental adapter and continue the independent issue and engineering releases.

**Decision** — Use an independent Go service for shadow evaluation of versioned supervised whole-payload updates. See [the capture decision](#phase-f-capture-decision) and `phase-f-results.json`. Queue enrollment and live ownership remain disabled. Reproduce with `npm run alarm-capture` in `src/benchmark`.

### G. Run the alarm engine in shadow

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

### H. Integrate managed operation in a test environment

Integrate `src/server_realtime_auth/index.js`, `graphql-server.js`, both processors, `src/alarm_beep` and AdminUI through an explicit point-ownership contract. Leave existing issue APIs independent. Make alarm actions separately testable from issue actions.

- [x] **H1** Route managed actions through a common authorization and sequencing service behind the existing realtime and GraphQL interfaces. Cover MCP and custom clients. Reject malformed occurrence IDs, stale versions and expired bulk snapshots. Prevent newly arrived alarms from being included in an earlier bulk request.
- [x] **H2** Add managed status, response guidance, priority and position counts to the live viewer. Test the dashboard, Tabular Viewer, point dialogs and SVG alarm box. Preserve existing history and station scoping. Keep issue submission optional.
- [ ] **H3** Coordinate legacy and managed audio at the position level. Exercise reserved point −1, physical speakers and browser playback. Verify that silencing one generation cannot mute later arrivals or another desk.
- [x] **H4** (isolated laboratory only, performance gate open) Implement bounded shelving, approved mode-based suppression and tracked out-of-service work as independent reasons. Test overlap, expiry during outage, uncertain mode input, manual restoration, functional testing and shift handover.
- [x] **H5** (isolated laboratory only, performance gate open) Protect managed configuration across tag editing, Excel, imports, CLI, GraphQL, MCP and automatic point creation. Report drift and require approved activation. Verify that issue closure never releases a revision.
- [x] **H6** Exercise ownership transfer in an isolated replica set. Fence stale writers and drain queued updates. Preserve unacknowledged and returned occurrences, timers, shelves and actions that cross the transfer boundary.

**Exit evidence** — The integrated system passes the state table in section 6 of the main plan and the independent workflow scenarios in the walkthrough. Stop integration on any duplicate writer, hidden demand or cross-station effect. Restore the isolated baseline and replay the failure before resuming.

#### H1 test boundary

The authenticated HTTP and GraphQL routes and opt-in MCP tool exercise a private acknowledgement ledger only. The fixture binds point generation, station and ownership epoch. Prepare freezes up to 100 exact occurrence versions for 30 seconds. Confirmation rechecks the login, current rights, row versions and owner, then commits point sequences, acknowledgements and one receipt together. A repeated confirmation returns that receipt. The lab cannot write live alarms, processor state, audio or issue records.

Run `npm run build` in `src/mcp-json-scada-db`, then `MANAGED_MCP=1 node --test alarm-regression.js` in `src/server_realtime_auth`. The isolated replica test covers competing confirmations, changed permissions, an expired snapshot, a changed owner, a stale row and a new demand after preparation. The separate legacy tests cover the viewer’s combined ACK and silence and station restrictions for reused point keys.

Keep managed operation disabled. H3 through H6 run only in the laboratory. Physical output qualification, continuous input and deadline processing, production configuration enforcement and a live writer transfer remain open. No installed processor, deployment configuration or database migration enables this experiment.

#### H2 viewer boundary

The **Managed alarms · Test** panel appears only in realtime Alarms Viewer mode when the server reports `managedAlarmTest`. Opening or refreshing it makes one `overview` request. Counts per position and priority are computed before the 100-row limit in the same snapshot. The panel adds no polling. The snapshot reads the private test ledger and, for configured audio routes, the test copy of point −1. A committed action refreshes the panel.

Run `npm run build` in `src/AdminUI`, then `MANAGED_UI=1 node --test --test-name-pattern='managed viewer' alarm-regression.js` in `src/server_realtime_auth`. The browser test covers station scoping, the count total beyond visible rows, F8 being inactive while the panel is open, a new arrival excluded from an earlier selection, a dropped acknowledgement response recovered as one receipt, and a reader without `ackAlarms` who gets no acknowledgement controls and a server `403`. It then visits the dashboard, Tabular Viewer, point dialog and SVG alarm box, and asserts they make no managed requests. The Phase A viewer regression (`ALARM_REGRESSION=1 node tools/benchmark-alarms.mjs` in `src/AdminUI`) asserts zero managed requests while the capability is absent.

#### H3 position audio laboratory

An authorized overview combines test point −1 with unacknowledged managed occurrences, including returned occurrences. The desk receives a point-shaped projection and a generation identifying the exact demand set. Silence rechecks station scope and acknowledgement permission. Its transaction stores the reviewed keys and a receipt against one route. A concurrent arrival remains audible even when it arrives just before commit. The other desk keeps its own state.

The legacy point alone cannot distinguish successive arrivals of the same tone. The fixture supplies a generation and tone per active station. If those inputs are missing, the panel warns and the server refuses silence. No live writer or automatic audio service is enabled. The workstation and browser monitors consume mutually exclusive routes. L4 adds continuous laboratory playback. Hardware audibility, fallback and live legacy generation capture still need qualification before mixed operation.

Run the H2 production build, then `MANAGED_UI=1 node --test --test-name-pattern='position audio|managed viewer' alarm-regression.js` with Playwright Core available. Exercise workstation speakers on an isolated bench before enabling any hardware. Linux automation uses the ALSA null device. Verify legacy and managed priority, silence, repeats, stale snapshots, blocked playback and scope changes. Stop on hidden demand or a cross-position effect.

##### H3 processor measurements

From `src/server_realtime_auth`, run `ALARM_AUDIO_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js`. The `phase-h3-results.json` run used the H1 topology with shadow enabled in both legs, 100 points, one enrolled contact and 2,000 offered updates/s. The loaded legs performed 69 position silences and acknowledged 846 occurrences. Each processor completed five alternating eight-second pairs. All 320,000 updates drained with correct final values and zero drops or errors.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 1,990 → 2,000 | 150.528 → 122.368 | 142.336 → 87.552 | 1,744.896 → 831.488 |
| Node.js | 2,000 → 1,996 | 132.096 → 128.512 | 104.960 → 91.648 | 651.264 → 774.144 |

The run passed the median screening thresholds. The worst Node.js receive window increased, and one idle Go window measured 1,449.984 ms end-to-end p99. Shared hardware remains unqualified. The comparison measures combined test API load and excludes continuous speaker or browser delivery. Preserve the earlier H1 failures and repeat on independent infrastructure before any live transfer.

#### H4 shelving, suppression and out-of-service laboratory

The test viewer shows independent restrictions per definition. The server charges the full requested shelf duration against the binding budget even after early removal. Approved mode rules require a fresh, stable, good-quality match. Missing, stale, conflicting or oscillating signals withdraw automatic suppression and display a warning. Overdue work remains open. A maintainer records the work reference, risk, coordination, alternative monitoring and test evidence. A different authorized operator restores service after a passing test. The outgoing operator records a handover and another operator accepts it.

The trusted fixture supplies the approved binding, mode evidence and one pending qualification per binding. The server checks deadlines on refresh or action. The L7 laboratory worker also checks them without a viewer, including after restart. The countdown is local. An active qualification requires fresh evidence and release of every restriction before presentation. An inactive qualification clears without presentation. The owner sequence, version, event history and publication commit together. Replay preserves earlier acknowledgements. Existing visible and returned demands retain their acknowledgement requirements.

After building AdminUI, run `MANAGED_UI=1 node --test --test-name-pattern='managed impairment|managed viewer' alarm-regression.js` in `src/server_realtime_auth` with Playwright Core available. Verify concurrent release, shelf expiry across downtime, failed testing, changed authority, shift acceptance and unchanged live collections. Production still needs a qualified input feed, independent deadline processing, escalation delivery and H5–H6 protection.

##### H4 processor measurements

Run `ALARM_CONTROL_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js` from `src/server_realtime_auth`. The `phase-h4-results.json` run kept shadow capture on in both legs and added 69 shelf and unshelve pairs, 69 position silences and 856 acknowledgements in the loaded windows. Both processors ran five alternating eight-second pairs with 100 points, one enrolled and 2,000 updates/s offered. All 320,000 updates drained. The lowest measured rate was 1,987 updates/s.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 2,000 → 1,992 | 119.296 → 122.368 | 80.384 → 90.624 | 91.648 → 121.344 |
| Node.js | 2,000 → 1,997 | 132.096 → 160.768 | 123.392 → 119.296 | 130.560 → 346.112 |

**Performance gate failed.** Node.js median end-to-end p99 rose 21.71%, above the 20% screen. Go median receive p99 rose 12.74%. Both processors met the throughput floor. This shared-host comparison combines overview, shelving, audio and acknowledgement traffic. It cannot isolate the cause of the increase. Keep live activation disabled and repeat with independent management compute and storage before any ownership transfer.

#### H5 configuration and release laboratory

Protect enrolled point keys in the disposable database. The tag API rejects edits, deletion and reuse. The GraphQL and Invoke property paths reject alarm changes, including CLI and MCP requests. Excel checks the full sheet before dispatch. Import, confirmed prune and connection deletion are blocked while keys are reserved. Automatic creation and direct maintenance are outside these request guards. Compare the observed point with a trusted baseline at inspection and activation. A changed source cannot replace the approved manifest. Retain the last release and report the drift for investigation.

Run `MANAGED_CLI=1 MANAGED_MCP=1 node --test --test-name-pattern='managed configuration' alarm-regression.js` from `src/server_realtime_auth` with the Excel dependencies, compiled MCP package and Python 3.10+ installed. Verify that an independently approved and staged definition stays inactive when its issue closes. Check replay, competing release attempts, stale ownership, changed permissions, altered approval evidence and generation reuse. The release transaction advances only a private owner sequence and pointer with its audit receipt. The register effective version and production ownership remain unchanged.

The fixture supplies deployment authority and readiness. A site still needs trusted readiness attestations, continuous drift notification, database access restrictions and the H6 writer fence. Keep managed operation disabled.

##### H5 processor measurements

From `src/server_realtime_auth`, run `ALARM_CONFIG_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js`. The `phase-h5-results.json` run used five alternating eight-second pairs per processor, 100 points, one enrolled contact, 2,000 updates/s offered and shadow capture in both legs. Loaded windows added 67 clean configuration inspections, 67 shelf and unshelve pairs, 67 silences and 842 acknowledgements. The inspection fixture had no effective releases. This test excludes release verification, drift writes and deployment.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 1,994 → 1,993 | 118.272 → 125.440 | 74.240 → 78.336 | 125.440 → 124.416 |
| Node.js | 2,000 → 2,000 | 144.384 → 129.536 | 104.960 → 115.200 | 350.208 → 1,400.832 |

**Performance gate failed.** In Node.js pair 2 (zero-based), both the idle and loaded windows missed the 1,960 updates/s minimum at 1,959 and 1,887 respectively. End-to-end p99 in that pair rose from 162.816 to 1,138.688 ms. All 320,000 updates drained with correct final values and zero processor errors or backpressure drops. Shared resources and combined API traffic prevent attribution to any one action. Preserve the failed run and repeat on isolated hardware before considering production use.

#### H6 writer transfer laboratory

`app/services/managed-transfer.js` simulates two producers of already-qualified transitions for one enrolled point: the outgoing writer (`from`) and the incoming writer (`to`), plus a capture writer that may only buffer during the transfer. The service refuses any database other than the local disposable `alarm_test` replica set inside the Node test runner. Every step runs in one majority snapshot transaction that replaces the point's sequenced owner document, so admission, barrier and cutover contend on the same record.

- **Approved plan** — The owner record carries a cutover plan with a plan ID, distinct `from`, `capture` and `to` writers and the current epoch. A request with another plan, station, generation or writer is refused (`NOT_APPROVED` or `STALE_OWNER`). Unresolved configuration drift blocks every step (`CONFIG_DRIFT`).
- **Admission** — Inputs carry consecutive offsets. The owner keeps `applied` and a separate `accepted` watermark; losing a buffered input fails with `INPUT_GAP` instead of moving the boundary. A repeated input returns its original receipt, and a different payload for the same offset fails with `INPUT_CONFLICT`. The queue is bounded to 100 entries.
- **Begin** — The outgoing writer drains its accepted inputs and records the boundary. Further direct writes are fenced. Only the capture writer may buffer, and only with rows bound to the next epoch.
- **Finish** — One transaction moves every active or unacknowledged occurrence and every shelf, suppression and out-of-service binding (including pending qualifications) to the next epoch, verifies the open return timers, switches the writer, increments the epoch and replays the buffered inputs in order. Occurrences keep their original audio identity, so a silenced alarm does not sound again after cutover. Acknowledged and returned rows, other points and other stations are untouched. Concurrent or repeated `begin` and `finish` requests return one stored receipt.
- **After cutover** — The old writer is fenced (`STALE_OWNER`). Acknowledgements prepared before cutover must be reviewed again. A timer expiry whose offset or due time does not match the scheduled timer fails with `STALE_TIMER` and changes nothing. A pinned H5 release keeps its evidence across the epoch change.

Run `MANAGED_MCP=1 MANAGED_CLI=1 node --test --test-name-pattern='managed transfer|managed configuration' alarm-regression.js` in `src/server_realtime_auth`. The tests cover drain to the boundary, buffering and replay, a forced failure after rows started moving (rolled back, then resumed on a new connection), competing completions, a lost buffered input, a changed plan, a stale writer, a race between admission and the barrier, stale timer expiry, closed rows and other points left unchanged, and the H5 release surviving the epoch change.

The fixture supplies the transitions. It does not prove that a live processor or the Phase G engine can stop, drain and hand over within the same barrier. A site still needs a qualified live input feed, an engine-side fence, deadline processing during the transfer and failover rehearsal on independent infrastructure.

##### H6 processor measurements

From `src/server_realtime_auth`, run `ALARM_TRANSFER_BENCH=1 ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js`. Each loaded window adds one complete private transfer (enqueue, begin, buffered expiry, finish) to the H5 workload. The `phase-h6-results.json` run used five alternating eight-second pairs per processor, 100 points, one enrolled contact, 2,000 updates/s offered and shadow capture in both legs. Loaded windows performed 10 transfers and 873 acknowledgements in total. All 320,000 updates drained with correct final values and zero processor errors or backpressure drops.

| Processor | Median processed/s idle → loaded | Median end-to-end p99 ms | Median receive p99 ms | Worst receive p99 ms |
|---|---:|---:|---:|---:|
| Go | 1,995 → 2,000 | 118.272 → 132.096 | 77.312 → 81.408 | 81.408 → 152.576 |
| Node.js | 1,995 → 1,987 | 136.192 → 130.560 | 109.056 → 112.128 | 280.576 → 158.720 |

All medians passed the screening thresholds; the largest change was Go end-to-end p99 at +11.69%. **The throughput floor failed in one idle window.** Node.js pair 2 (zero-based) without managed load offered 1,973 updates/s and sustained 1,936, below the 1,980 and 1,960 minimums. Every loaded window met the floor. The shortfall happened with the managed workload off, so this shared host cannot qualify the processors either way. Preserve the run and repeat on independent compute and storage.

#### H1 processor measurements

Run `ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js` from `src/server_realtime_auth`. Both legs keep shadow capture running. The loaded leg adds authenticated actions against a separate test replica set on the same computer. Five alternating pairs per processor offer 2,000 updates/s across 100 tags with one contact enrolled. The test records the rate before drain and verifies final values, counters, drops and errors after drain. See the benchmark README for the topology and limits.

- `phase-h-initial-results.json` covers four-second windows and 250 ms polling. All windows met the throughput floor. Node.js median receive p99 rose 23.60%, over the 20% screen. The loaded legs acknowledged 512 occurrences.
- `phase-h-batched-results.json` covers four-second windows with one-second batches and a sequence watermark. Node.js median receive p99 rose 50.93%. One Go baseline window measured 1,938 updates/s and one loaded Node.js window measured 1,950 updates/s, below the 1,960 floor. The loaded legs acknowledged 464 occurrences.

The eight-second comparison in `phase-h-results.json` kept the one-second batches and the same offered rate. All 320,000 inputs drained with correct final values, no drops and no processor errors. The loaded legs acknowledged 865 occurrences. All windows met the throughput floor. Values below are medians across five windows per condition, without actions → with actions.

| Processor | Processed/s | End-to-end p99 (ms) | Receive p99 (ms) |
|---|---:|---:|---:|
| Go | 1,999 → 1,994 | 129.536 → 130.560 | 85.504 → 77.312 |
| Node.js | 1,993 → 2,000 | 148.480 → 142.336 | 120.320 → 162.816 |

Node.js receive p99 rose 35.32%, failing the latency screen for the third comparison. The test does not isolate the cause within shared CPU, storage, replication or scheduling. Do not enable this workload on a processor host. Run the same comparison on independent compute and storage with the actual site enrollment and peak load before approving any deployment. No test here establishes zero impact or saturation capacity.

### I. Implement reporting and audit exports

- [x] **I1** (standalone worker, isolated evidence) Build a checkpointed aggregation worker over committed presentation, delivery and suppression events. Count logical demands by position and generation. Keep occurrence counts and delivery failures separate.
- [x] **I2** (offline calculations, isolated evidence) Version formulas for aligned intervals, flood entry and exit, repeat frequency, fleeting and stale alarms, acknowledgement delays and overlapping impairments. Retain coverage, inclusion rules and source watermark per calculation.
- [x] **I3** Implement scoped summary, drill-down and export endpoints. Connect the Performance page to issue creation through B. Attach a saved evidence window and calculation version so later recomputation cannot silently change a case.
- [x] **I4** Generate an audit bundle with policy revision, configuration differences, change decisions, occurrence timeline, delivery status and linked issue history. Apply access controls before export and bound memory use for large periods.

**Merge check** — Compare independently calculated fixtures with worker output across duplicate deliveries, late events, missing intervals, daylight-saving transitions and two browser sessions. Restart midway through aggregation and compare with a clean rebuild. Unavailable reporting must not interrupt alarm processing.

#### I1 reporting projection

Run `node alarm-report.js` in `src/server_realtime_auth` against an explicitly configured reporting replica set. The server README owns the event contract and recovery procedure. The worker consumes a bounded committed prefix in sequence order. It commits the cursor, normalized evidence, first successful delivery markers and UTC ten-minute counts atomically per batch. Position counts use the presentation generation. Occurrences have a separate global identity. Successful delivery credits the original demand window, while each failed or successful attempt remains in its own delivery interval. Gap ranges remain explicit.

Run `node --test --test-name-pattern='reporting replays|managed impairment' alarm-regression.js`. The fixture projects committed H4 actions with their historical binding and tests synthetic delivery events independently. Compare two browser sessions, multiple positions, repeated generations, out-of-order receipts, a missing offset, a known coverage gap, the repeated daylight-saving hour, worker contention and a process restart with a clean replay. A broken reporting journal must leave operator actions available.

Live export of committed events and browser receipts remains unqualified. The worker has no installed schedule or dependency on either processor. I2 applies eligibility, staffing, coverage and correction rules to the committed facts. I3 and I4 own user access and audit exports.

#### I2 performance calculations

From `src/server_realtime_auth`, run `node alarm-report.js --calculate request.json` after draining the reporting journal. The server README defines the request, event extensions and laboratory policy defaults. The `performance-v1` projection saves an immutable result per policy, station, position, time range, inclusion rules and source watermark. Later corrections receive a distinct ID. I3 authorizes each saved scope and links the specific result when opening a case.

Use `node --test --test-name-pattern='versioned alarm metrics' alarm-regression.js` for the independent fixture. Six complete ten-minute windows contain 3, 4, 2, 1, 1 and 0 demands. With entry after two windows above two and exit after two at or below one, two windows are high and five are in flood. The flood contains 11 demands over 50 minutes. A shelf, service interval and mode restriction overlap to yield 35 minutes of exposure including the final open shelf. A late five-minute gap excludes one workload window, interrupts the flood and reduces known exposure to 32 minutes. Check that the original report survives correction.

Keep the calculation offline until coverage, route history, staffing and timestamps are qualified. The fixtures also exercise daylight-saving fallback, incomplete boundaries, overlapping staffing claims, stale and fleeting thresholds, first acknowledgement, repeat frequency, a new profile and a rewound source.

#### I3 scoped performance review

Enable the read-only reporting connection on the authenticated service as described in its README. From Engineering → Alarm performance, review saved calculations by station and position, open the presentation list, export the ten-minute series or send a selected presentation to Alarm Management. A handoff pins the server-selected window, metrics, rules, policy, version and journal evidence in the case. A changed source blocks further drill-down. Existing case evidence and saved CSV data remain available.

Run `ISSUE_UI=1 node --test --test-name-pattern='performance API' alarm-regression.js` from the authenticated server with the production SPA built and Playwright Core available. Check scope changes, boundaries, CSV escaping, disabled and read-only modes, late arrivals, receipt replay, changed stream and the signed-in case workflow. Keep both processors outside this path. Recheck throughput and latency on isolated production-like infrastructure before deployment.

#### I4 audit bundles

Open a saved calculation and select **Audit bundle**. The server joins the authorized station and position timeline to register revisions, policy decisions and case history. Report facts stop at the saved watermark. The register and case snapshot reflects the export time, so later case actions can appear in a new export of the same report. Missing evidence stays explicit. Effective-to-approved differences require both revisions. A staged version alone cannot establish deployment.

Run the I3 authenticated browser regression with the server README prerequisites. Check the saved JSON with `node verify-alarm-audit.js FILE.json` from the server directory. The fixture covers multiple stations and positions, late evidence, failed and successful receipts, policy revisions, changed thresholds, case history, unavailable source, disabled modules, read-only access, tampering and the export ceiling. The digest detects changes against a retained checksum. It does not authenticate an issuer.

### J. Package the software and implement upgrade tooling

- [x] **J1** Add optional runtime build targets, configuration templates and service definitions for the selected topology. Keep both Dockerfiles, compile and demo Compose, Supervisor, Windows and Linux packaging consistent. Verify service-disabled startup without new dependencies.
- [x] **J2** Implement schema-version discovery, dry-run migration, restartable index creation and a compatibility report for active and standby writers. Refuse managed ownership when a writer lacks the required capability.
- [x] **J3** Implement a scoped ownership transfer tool with preview, checkpoint, pending-write drain, epoch update, reconciliation and an auditable result. Block reversal if open obligations cannot be represented. Never silently discard latches or impairments.
- [x] **J4** Extend configuration export for versioned definitions and permissions. Test full runtime restore separately with issue evidence, pending actions, timers, leases and retained input. Document which records each artifact contains.
- [x] **J5** Expose readiness, queue age, last committed sequence, timer lag, leader identity, delivery failures and projection drift. Include version and mode in diagnostics. Avoid tag IDs as unbounded metric labels.

**Merge check** — Build each supported target. Install fresh, upgrade from legacy, interrupt and repeat migration, start without the module and reverse a simulated transfer. Verify that only one writer can commit after restart and that stale binaries cannot take over.

#### J1 optional shadow packaging

The selected runtime is the independent shadow reader. Use the build and deployment instructions in `src/alarm-management-go/README.md`. Build the optional Linux or Windows target, select the Compose service explicitly or set the Docker build argument. Only the dedicated host receives site bindings and source and evidence credentials. Default service discovery excludes the shadow templates, including on installers that use Supervisor's bulk start. Keep the report worker a separate batch job and managed ownership disabled.

Run `platform-linux/check-alarm-shadow.sh IMAGE` with a local JSON-SCADA image. Verify the Compile and Demo service lists in both modes and inspect the stopped Supervisor process without configuration or network access. Check both Dockerfiles, compile Linux amd64, Linux arm64 and Windows amd64, then test native installation and upgrade on the intended operating systems before delivery. Use the paired shadow benchmark as a separate performance gate. Packaging does not qualify the shared-host topology.

**Packaging evidence** — Linux amd64 and arm64 static binaries and a Windows amd64 cross-build succeeded. Both Dockerfiles passed BuildKit checks. The isolated Compose build ran and the demo launcher refused missing credentials. Supervisor reported STOPPED with the template loaded and no binary, site manifest or network. Full Docker image rebuilds and native OS installer upgrades remain unverified.

Two shared-host shadow comparisons each drained 160,000 updates. The first missed the minimum sustained rate in one Node.js shadow-on window at 1,950 updates/s against a floor of 1,960. A repeat with packaging checks idle passed. Median throughput changed by −0.8% for Go and +0.7% for Node.js, and median p99 changed by −12.08% and +1.44% respectively. These tests cannot establish the cause of the first miss or guarantee zero production impact. Keep shadow off processor hosts.

#### J2 schema upgrade and writer compatibility

`src/server_realtime_auth/alarm-schema.js` discovers the schema version, previews and applies index creation, and reports writer compatibility for the engineering, reporting and shadow databases. See [Alarm schema upgrade](../../src/server_realtime_auth/README.md#alarm-schema-upgrade) for the commands. Index definitions live in one catalog shared with the services. The tool checks duplicate data before building a unique index, resumes from the live catalog after an interruption and records `alarmSchemaVersions` only after verification. It never drops an index or touches the shadow checkpoint.

The compatibility report lists active and standby writers. The database records a version for the active node only, so standbys are reported as unknown. Managed ownership requires the `alarm-ownership-v1` capability on every enabled writer and node. No released build has it, so `--check-managed` refuses on every installation, and the H6 transfer fixture now refuses a plan whose writers lack the fixture capability. Schema upgrades remain available with legacy ownership.

**Verification** — `node --test --test-name-pattern='alarm schema' alarm-regression.js` in `src/server_realtime_auth` covers a dry run with no writes, duplicate-key preflight, an interrupted build resumed from the catalog, counter initialization and an invalid counter, a conflicting index, the reporting and shadow domains, and writer refusal. The full regression suite passed 26 tests. The command-line tool refused a missing URI and a mismatched database, applied 19 indexes to a fresh replica set, made no change on a second run and returned exit code 2 for `--check-managed`. Neither processor changed, and no processor benchmark was rerun.

#### J3 scoped ownership transfer

The [transfer rehearsal](../../src/server_realtime_auth/README.md#alarm-ownership-transfer-rehearsal) covers one approved point generation at a time. Checkpoint and finish each require a fresh preview digest and a recorded actor and reason. The checkpoint drains admitted input and fences the producer. Finish verifies the checkpoint obligations, moves occurrences and controls, advances the epoch and replays captured input in one transaction. A retry returns the stored receipt. Immediate reconciliation compares the committed snapshot with the new owner's state.

**Qualification boundary** — Only the H6 fixture executes writes. Its operator gateway stays managed in both directions. Reversal to the simulated legacy writer requires a separate approved plan with no open demand, latch, impairment, timer, pending input or effective managed release. J2 still refuses every released writer. The offline CLI provides read-only preflight outside the fixture. Neither processor participates in the rehearsal.

**Verification** — Run `node --test --test-name-pattern='ownership tool|managed transfer' alarm-regression.js` in `src/server_realtime_auth`. Exercise altered input, missing obligations, stale previews, reconnect after checkpoint, simultaneous retries, reconciliation drift, blocked reversal and successful reversal with the former producer fenced.

#### J4 configuration export and runtime restore

The [configuration inventory](../../src/backup-mongo/README.md#alarm-configuration-scope) covers scripts and project ZIPs. Export roles, users, policy versions, register heads and revision history with their original IDs. Keep project import from replacing an existing register. Configuration alone cannot recover an issue, resume a timer or authorize a writer.

The separate [runtime recovery rehearsal](../../src/server_realtime_auth/README.md#alarm-runtime-recovery) restores three quiescent databases to a clean second replica. Compare BSON documents and indexes, recover the original issue receipt and next AM number, replay one buffered timer expiry, reject a stale writer and resume reporting. The shadow lease check uses a synthetic checkpoint. Live stream continuity and production takeover remain unqualified.

#### J5 shadow diagnostics

Run the [read-only diagnostics command](../../src/alarm-management-go/README.md#read-only-diagnostics) against the evidence replica. It reports readiness, mode and version, leader and epoch, the last committed decision, input watermark age, pending projection age and depth, overdue deadlines, failed private deliveries and sampled drift. The probe compares the latest 64 delivered journal entries and checks every active identity at a drained boundary. No point identifiers become metric labels. Live publishing remains disabled.

**Verification** — Run the Go tests and the [paired isolation check](../../src/benchmark/README.md#phase-g-processor-isolation-check). Exercise a missing checkpoint, changed projection, journal hole, failed recovery, successor and terminal gap outside timed windows. Use separate operator delivery evidence from Phase I for browser receipts.

**Local performance evidence** — Two shared-host runs each processed all 160,000 updates with one enrolled point out of 100. The first missed the Node.js minimum in one shadow-on window (1,925 against 1,960 updates/s). Median receive p99 increased 71.60% for Node.js. The repeat passed every existing threshold. These results compare the entire shadow reader off and on, with diagnostic probes outside the timed windows. They do not establish zero production impact.

| Run | Processor | Median throughput change | Median end-to-end p99 change | Median receive p99 change |
|---|---|---:|---:|---:|
| First | Go | −0.55% | +6.02% | −32.60% |
| First | Node.js | −1.00% | +12.16% | +71.60% |
| Repeat | Go | −0.30% | −1.36% | −8.00% |
| Repeat | Node.js | +0.91% | −18.79% | −4.26% |

### K. Automate regression and release qualification

- [x] **K1** Add fast per-change checks for the affected modules and a separate replica-set integration job. Use disposable data and synthetic identities. Record the test seed, build revision and exact failing sequence.
- [x] **K2** Extend `src/benchmark` to compare the complete expected transition ledger with actual results under burst load. Compare both processor implementations separately. Exercise all supported capture paths and retain latency, memory, storage and backlog measurements.
- [x] **K3** Automate failures before capture, between capture and commit, after commit before publication, during leadership transfer and during timer expiry. Check for duplicate effects, silent gaps, stale acknowledgements and lost pending obligations.
- [x] **K4** Run older clients against mixed ownership, multiple stations and multiple operating positions. Verify legacy outputs, independent issue failures, cross-position audio isolation and access controls after session changes.
- [x] **K5** Assemble a versioned release candidate with binaries, UI assets, migration tooling, compatibility matrix, schema documentation, reproducible test traces, performance comparison and known limitations. Keep managed activation opt-in.

#### K1 per-change checks and failure replay

The alarm management workflow uses independent fast and replica jobs. See [local checks and replay](../../src/benchmark/README.md#alarm-regression-checks) for prerequisites, invocation and trace fields. The fast job covers both processors, shadow race checks, server policy, syntax, UI and documentation. Replica integration runs the shadow recovery trace against both processors and the authenticated server suite against disposable data. Use the saved revision and seed for test order and the recorded operation sequence for failure analysis. Keep burst qualification and its timing thresholds outside shared CI runners.

#### K2 burst transition ledger

Run the [alarm burst ledger](../../src/benchmark/README.md#alarm-burst-ledger) separately from CI. The six cases in `phase-k2-results.json` used the repository schema and indexes. Each sent 1,024 alternating changes to one inverted contact in 16 bursts over approximately 800 ms. Both processors matched every input, 1,024 SOE inserts, 1,024 alarm inserts and 512 clears per case. All six drained with zero errors or drops and the expected final point and audio state.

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

#### K3 shadow pipeline faults

Run the [alarm fault injection](../../src/benchmark/README.md#alarm-fault-injection) check on disposable replica sets. The replica CI job includes it. A build tag adds the crash and pause points to a separate test binary. Release builds carry an empty stub. `phase-k3-results.json` records the seven scenarios against each processor, all passing:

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

#### K4 mixed versions, stations and positions

The `older clients share mixed ownership, stations and positions` regression runs the unmodified server from revision `74e6e5dc`, the last release before alarm management, next to the current server on one disposable replica set. The replica CI job extracts that revision and builds its viewer. It also enables the existing mixed-version viewer checks. The fixture has legacy points 1 to 3 and managed points 41 to 43 with legacy rows, stations `N01` and `S02`, and the `north`, `backup` and `south` operating positions.

- **Legacy outputs.** Both servers return identical scoped lists for each persona. Acknowledgements and silences from the older server change only legacy rows and the legacy beep point. Managed owners, occurrences, controls and snapshots stay byte-identical.
- **Station and position isolation.** An older `N01` silence removes only that station's legacy tone: `backup` goes silent and `south` keeps its tone. A managed silence on `north` leaves `backup`, `south` and the legacy beep point that older clients read unchanged.
- **Independent issue failures.** A storage refusal for `S02` reports fails cleanly while a concurrent `N01` report receives `AM-1`. Older acknowledgements, lists and managed audio keep working. The retried report receives `AM-2`.
- **Session changes.** With a shared `JS_JWT_SECRET`, the reference and current servers accept each other's sessions. The current writer checks persisted sign-outs, token versions, station restrictions and acknowledgement rights on each request. The reference writer and both list endpoints may retain cached rights until refresh.

The older server ignores occurrence IDs and acknowledges by point. For a point outside the user's stations it answers `GoodNoData` without changing anything. The current server answers `BadNodeIdInvalid`. Servers without a shared `JS_JWT_SECRET` refuse each other's sessions.

#### K5 component candidate and release decision

Run `npm run alarm-release` from `src/benchmark` using the [candidate assembly procedure](../../src/benchmark/README.md#release-3-candidate). The package includes the authenticated server, AdminUI build, offline migration and recovery tools, three normal shadow binaries, schema and compatibility notes, replay traces, source patch when needed, paired comparisons and checksums. See [the candidate guide](#component-candidate) for staging and rollback. No installer or service is activated.

**3.0.0-rc.1 remains blocked.** With seed 185 the fast checks, all 14 fault cases and all 32 replica tests passed. Both completed processor runs drained all 160,000 measured changes each. The rc.1 screen required 1,960 updates/s in every window and at most a 20% increase in the median of per-window p99 over five pairs.

| Run | Processor | Median updates/s off → on | End-to-end p99 change | Receive p99 change | Below minimum |
|---|---|---:|---:|---:|---|
| Initial | Go | 2,000 → 1,981 | −11.70% | +92.16% | 1,901 on |
| Initial | Node.js | 1,992 → 1,980 | +7.19% | +21.23% | None |
| Repeat | Go | 1,988 → 1,988 | −1.62% | +32.21% | 1,941 off |
| Repeat | Node.js | 2,000 → 1,978 | −1.53% | +0.83% | 1,950 off and on |

An intervening trial stopped at 8,177 processed changes against 8,000 offered in a Node.js window. The repeat verifies warm-up completion before resetting counters. The cause of the overcount remains unresolved.

**Performance investigation.** An A/A control without the shadow reader failed the same screen, so the misses came from the method and host noise rather than the shadow. Separate evidence storage did not change the outcome. rc.2 counts rate after pipeline fill and runs 15 pairs. It gates the paired Hodges-Lehmann estimate against the unchanged budgets, with a Bonferroni-corrected Wilcoxon bound, an A/A control and repeat of pairs whose generator fell behind. See the [paired gate](../../src/benchmark/README.md#phase-g-processor-isolation-check). Under this gate the control and both shadow runs (`phase-k5-control.json`, `phase-k5-paired.json`, `phase-k5-shared.json`) showed no regression. The largest estimate was Node.js receive p99 +9.67% with evidence on the shared disk. [the candidate guide](#component-candidate) records the details and the remaining false-alarm risk. rc.2 then passed the processor gate but stayed blocked on acknowledgement p99 +62.47%. That figure was a median of five per-round p99 values, each the second slowest of 100 requests. From rc.3 the API comparison pools 1,000 requests per side (`phase-k5-rc2-comparison.json`).

**3.0.0-rc.3 passed its historical screen.** With seed 185 the fast and replica jobs, A/A control, processor gate and all 13 API, query, viewer and heap comparisons passed. No pair needed a repeat. The largest shadow estimate was Go receive p99 +10.87%, and no metric regressed. In the control, Node.js receive p99 reached +23.65% with a bound of −1.20%, so the host alone sits near that budget. Acknowledgement p99 rose 7.66% over pooled requests. See `phase-k5-rc3.json`. Treat this as shared-host screening evidence, not site qualification. The K2 alarm-insert delay of 11–18 seconds in a 1,024-transition single-point burst also occurs without the shadow reader. It is existing processor behavior outside this backlog.

The 13 API, query, viewer and heap comparisons passed the A4 limits against `74e6e5dc`. Median read p95 rose 14.89% within the 20% allowance. Read p99 decreased 3.16% and acknowledgement p99 decreased 16.23%. See `phase-k5-comparison.json`, `phase-k5-initial.json` and `phase-k5-repeat.json` for rc.1. The archive passed extraction, hash, replay patch and missing-configuration checks. K5 assembly is complete. The separate Release 3 check remains open.

#### Verification by repository component

| Working directory | Existing check to retain | New automated coverage |
|---|---|---|
| `src/server_realtime_auth` | Node test runner and authenticated route checks | Issue transition matrix, database transaction retries, station scope and live-action isolation |
| `src/AdminUI` | `npm run build`, `npm run lint` and `node tools/benchmark-alarms.mjs` | Cross-session scenario, focus and keyboard safety, 5,000 live rows and 2,500 historical rows with investigation traffic |
| `src/cs_data_processor` | `npm test` | Capture, ordered replay, timer fixtures and legacy parity |
| `src/cs_data_processor-go` | `go vet ./...`, `go test ./...` and `gofmt -l .` | Same trace corpus, BSON type comparison and restart races |
| Proposed Go service if selected | Introduce unit, integration and race checks with the module | Deterministic clock, transactional journal, fenced leadership and replay |
| Repository root | `node docs/check-links.mjs` and applicable build jobs | Package smoke tests, upgrade and restore matrix |

**Release 3 check** — Require zero unexplained missing or duplicate demands on the reference corpus, explicit detection of injected unrecoverable gaps, no unauthorized mutations and no breach of the recorded A4 limits. The software artifact is ready for a separate site assessment. Installation and activation are outside this backlog.

### L. Resolve operational review findings

- [x] **L1** Enforce current permission, station and session checks on alarm actions. Keep read polling cached and both processors unchanged. See [alarm action authorization](../../src/server_realtime_auth/README.md#alarm-action-authorization).

Run the two-server L1 test with warmed caches and the K4 comparison with the original server. Verify the next action refuses withdrawn rights, a deleted account, an obsolete token version and a sign-out persisted on another server. Simulate primary lookup failure and verify no acknowledgement or silence occurs. Check that newly narrowed station scope applies to bulk actions and point writes. Changes after a successful check do not cancel an in-flight request. The rc.3 package predates L1.

- [x] **L2** Reject inconsistent shadow journal restores before replay. See [shadow recovery](../../src/alarm-management-go/README.md#semantics-and-recovery).

Run `npm run alarm-faults` from `src/benchmark` with both processors. Verify that an extra decision, invalid delivery bounds, missing tail or gap beyond the first batch leaves evidence, projections and the durable cursor unchanged. Restore consistent data and compare the replay with the K2 oracle. The disposable evidence replica uses a five-second transaction lifetime for crash tests.

- [x] **L3** Supply the committed reporting journal from live alarm changes. See [live reporting exporter](../../src/server_realtime_auth/README.md#live-reporting-exporter).

Run the standalone exporter against a dedicated non-voting secondary and a separate reporting replica. Test legacy and managed evidence, real change stream resumption, writer contention, conflicting journal writes and recovery through the I1 worker. Keep legacy routes explicit and leave delivery and staffing unknown without independent evidence. Scheduling calculations and enabling managed production writers remain separate.

- [ ] **L4** Continuous browser and workstation annunciation is implemented in the H3 laboratory. Physical commissioning remains open.

Build AdminUI and run `MANAGED_UI=1 node --test --test-name-pattern="position audio|managed viewer" alarm-regression.js` with Playwright Core available in `src/server_realtime_auth`. Verify scope, repeated playback, blocked audio, changed desk, player failure, restart and silence followed by a new generation. Follow the [workstation checks](../../src/alarm_beep/README.md#workstation-checks) on an isolated bench. Record actual audible delivery before closing H3. The laboratory does not supply live legacy generation tracking or automatic output failover.

- [ ] **L5** Both ordered alarm writers now batch repeated changes to the same point. The persistence backlog improved in the K2 burst. Sustained realtime performance qualification remains open.

#### L5 alarm persistence verification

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

#### L6 production managed ownership and writer compatibility

- [ ] **L6** Production previews now check active and standby artifacts, point identity, configuration, the approved transfer boundary and outstanding obligations. Legacy server writes exclude ownership-marked records. Live transfer remains disabled.

Run `node --test --test-name-pattern='production ownership|ownership tool|managed transfer|managed configuration' alarm-regression.js` from `src/server_realtime_auth` on disposable replicas. Verify that forged capability flags, stale standby evidence, changed builds, stale epochs, input gaps and outstanding alarms prevent acceptance. Exercise both acknowledgement APIs, configuration edits and broad maintenance jobs with marked and legacy records together.

Before enabling live ownership, supply trusted deployment evidence, qualify each writer artifact, fence every write across failover and implement a coordinated capture and transfer adapter. Rehearse interruption, rollback and reconciliation with real writers. Repeat both processor latency and throughput comparisons before release. H6 fixture receipts cannot qualify a deployment.

#### L7 shelving, suppression, impairment and deadlines

- [ ] **L7** Read-only point inspection and ownership previews now report expired shelves, overdue service, mode changes and pending releases. Independent deadline processing runs in the isolated laboratory. Production control writes remain disabled.

Use the [deadline inspection and worker checks](../../src/server_realtime_auth/README.md#deadline-inspection-and-independent-reconciliation). Race two workers, interrupt execution and resume without a viewer. Verify that blocked bindings cannot hold up other stations, shelf expiry preserves other restrictions, stale mode evidence withdraws suppression, overdue service remains open and a fresh pending qualification publishes at most once. Reconcile again after the ownership barrier clears.

Live operation still requires L6 writer qualification and coordinated ownership, a continuous trusted input feed, production authorization and escalation delivery. Verify maximum deadline delay under load, failover and both processor performance gates before enabling it.

#### L8 performance qualification and reproducible release evidence

- [x] **L8** The qualification and evidence checks are implemented. **rc.4 remains blocked** with an inconclusive processor result.

The fresh run used seed 185. The fast job, 16 fault cases, all 39 replica tests and 13 API and viewer comparisons passed. The isolated control missed the 1,960/s floor once on Go at 1,946/s. During the paired comparison Go sustained 1,959/s in one off window and 1,821/s in one on window. The Go rate, p99 and receive p99 intervals crossed their limits. Node.js passed all four shadow comparisons. Control latency intervals crossed the limits on both processors. These measurements leave the cost of shadow activity unresolved. Keep L5 performance qualification open.

`phase-l8-rc4.json` preserves the archive digest, raw processor windows, numeric API and viewer samples, comparisons and decision. The archive checksum, extracted file checksums and both independent replays passed. The release command returned nonzero as required for a blocked candidate.

The rc.4 gate requires every accepted throughput window and the adverse confidence bound for each processor metric to satisfy the existing limits. Crossing a limit is inconclusive. Keep candidates blocked on failures or uncertainty. Recompute the measurements from the extracted archive using the [release replay procedure](#evidence-and-replay).

Run `node --test alarm-qualification.test.js` in `src/benchmark`. It checks missing pairs, invalid samples, selective rejection, boundary decisions, control failure and pooled request replay. The rc.3 recovery in `phase-l8-replay.json` supplements the original K5 report. Node.js sustained 1,934 and 1,952 updates/s in two shadow-on windows and 1,941/s in one control window. This evidence cannot establish compliance or isolate the cause.

#### L9 upgrade, failover, recovery and rollback

- [x] **L9** Exercise the authenticated server and viewer upgrade on three voting MongoDB members, lose the primary, recover retained records on a separate replica and roll back the application with its previous role assignments.

Run the [upgrade and primary loss rehearsal](../../src/server_realtime_auth/README.md#upgrade-and-primary-loss-rehearsal) with the reference tree and Chromium. The replica job tests the checkout. Run the pinned rc.4 archive separately. Check that AM-1 retries exactly once in history, AM-2 commits while one voter is down, the returning voter replicates the new receipt and acknowledgement, and an empty restore retains both IDs before assigning AM-3. Verify scoped legacy acknowledgement and silence after rollback.

Keep `phase-l9-results.json` alongside the L8 evidence. L9 covers the application and database lifecycle on one Linux host. Independent host loss, native installer upgrades, site-specific recovery objectives, live managed ownership and physical delivery require separate qualification. The rc.4 performance block remains in force.

#### L10 combined performance and recovery evidence review

- [x] **L10** Reproduce the L8 decision and verify that the L9 archive rehearsal covers the same component, reference and archive digest. Reject missing stages, inconsistent issue IDs, invalid timing sequences and mismatched samples.

Follow the [combined rc.4 evidence review](../../src/benchmark/README.md#combined-rc4-evidence-review). The original rc.4 archive and the recorded measurements matched. Both recovery runs passed. The processor comparison remains inconclusive and rc.4 remains blocked. The fast suite checks the saved records and invalid input cases without requiring the local archive.

#### L11 throughput floor diagnosis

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

#### L12 storage diagnosis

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

#### L13 longer throughput window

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

**Release prerequisite.** The [candidate procedure](../../src/benchmark/README.md#release-3-candidate) requires independent control evidence through `ALARM_HOST_CONTROL`. The preflight replays the 60 windows and rejects missing or ambiguous evidence before launching workloads. Assembly checks placement, versions and chronology against both later runs. Archive replay verifies the saved confirmation separately from the release performance decision. Both recorded controls still fail. No new measurement on this host is authorized by this check.

### Suggested first pull requests

| Order | Scope | Review proof |
|---|---|---|
| 1 | A fixtures, historical query regression and baseline | Results from unchanged runtime and viewer |
| 2 | B collections, migration and repository tests | Identical indexes after fresh install and repeated upgrade |
| 3 | B authorization, report submission, receipt and scoped read | Retry after lost response, inaccessible station and audit assertions |
| 4 | C report panel and read-only issue route | End-to-end report from a row that moves during refresh |
| 5 | B transition validation and C assignment, evidence and review pages | Two-session conflict, failed verification, closure and reopening |
| 6 | D regression suite, upgrade compatibility and release documentation | Release 1 runs with both existing processors unchanged |

Keep each change independently buildable. Land feature controls before exposing incomplete routes. For every change, record the task IDs, affected contracts, migration behavior, tests, disabled-mode behavior and recovery steps in its review description. Update owning DOX files when the implementation changes a durable contract.

## Proposed screens and case walkthrough

These mockups follow fictional case AM-142. Proposed controls, notifications and side panels can differ from the running UI. See the [field guide](README.md#report-from-the-live-viewer) for current row behavior and [case transitions](README.md#case-state-diagram).

### Two workspaces

| | Alarms Viewer | Alarm Management |
|---|---|---|
| Primary question | What needs my attention right now? | What is causing this problem, who owns it and did the correction work? |
| Navigation | Operation → Alarms Viewer | Engineering → Alarm Management → Issues |
| Unit of work | One occurrence, such as #70821 | One issue, such as AM-142, with one or many linked observations |
| Time model | Live updates, audible demands and immediate response | Saved evidence, assignments, due dates and reviews across shifts |
| Main actions | Inspect, acknowledge, silence, consult response instructions, use permitted shelving and optionally report | Triage, assign, investigate, coordinate work, verify, close or reopen |
| Done means | The condition has cleared and the required acknowledgement and reset obligations are satisfied | The responsible reviewer accepts the evidence and records a disposition |
| When the other system is unavailable | Keep monitoring and responding. Show the report failure separately | Continue working on saved evidence. Label unavailable live context and incomplete data |

The pages share the existing navigation and identity system. Each has its own permissions, data requests, keyboard shortcuts and saved layout. Users can leave the console on one monitor and review work on another. The dark operator and light engineering examples illustrate different working contexts. Both interfaces should respect theme preferences.

### Walkthrough

#### 1. Respond to the occurrence

![Alarms viewer design](mockups/01-alarms-viewer.png)

[Editable SVG](mockups/01-alarms-viewer.svg)

At 14:31:52 on 14 December, the North desk receives occurrence #70821, Transformer 2 oil temperature HI. At 14:32:08 the operator selects the row. The list stays visible beside a response panel that names the occurrence, value, threshold, quality and procedure. The top strip shows three active unacknowledged, three active acknowledged and two returned unacknowledged occurrences. The separate shelving count can overlap the operational population.

Selection follows the occurrence ID when rows move. Selecting a row in this proposed managed view opens details. The acknowledgement button names its target explicitly. Silence affects the authorized audible demand. The operator follows approved site procedures regardless of whether anyone reports a recurring issue. A return before acknowledgement leaves an outstanding row.

#### 2. Hand off evidence without interrupting operation

![Report issue design](mockups/01b-report-issue.png)

[Editable SVG](mockups/01b-report-issue.svg)

The selected alarm has occurred 37 times in 24 hours. The operator chooses **Report issue**, selects **Repeated alarm**, adds an optional observation and sends it. A compact side panel leaves the list and desk audio active. Escape or Back to live response immediately restores the response panel. The shortcut for a live action must never fire while typing a note.

- Capture the occurrence ID, stable alarm and revision where available, point generation, tag, station, value, units, quality, priority, source and server timestamps and a bounded evidence window. Show exactly which occurrence is pinned. Never silently retarget a form when a new alarm arrives.
- Offer only permitted matches for an existing issue. Allow the operator to append evidence or create a separate report for a different symptom. A repeated alarm must not automatically create one ticket per occurrence.
- On acceptance, show a brief receipt such as “Reported as AM-142” and return to the selected live context. If the occurrence has cleared, preserve the receipt and offer read-only history. Opening the issue is optional and subject to permissions.
- On timeout, display an unconfirmed submission, retain the draft for the current authorized session and check its receipt before retrying. A retry must reuse its submission identity. No alarm state change, loss of audio or wait for a case owner is allowed.

#### 3. Triage asynchronously

![Issue queue design](mockups/02-issue-queue.png)

[Editable SVG](mockups/02-issue-queue.svg)

At 14:33, AM-142 enters the engineering queue. At 14:40 it still has no owner. The queue shows six of twelve open issues. Unassigned, overdue and verifying are overlapping views. The operator who reported it can continue working without waiting for engineering.

The coordinator checks for duplicate work, confirms the problem category, sets work urgency independently of alarm priority and assigns L. Costa. The corrective action is due 18 December. A. Reis will review the result. Reassignment preserves the prior owner and reason. Shift changes never drop open work.

Issues can also originate from a performance review, an audit, maintenance, a shift handover or an explicit engineering observation. A recurring performance finding should update a matching open issue after scope and evidence checks. New alarms continue to be evaluated individually.

#### 4. Investigate and choose corrective work

![Investigation design](mockups/03-investigation.png)

[Editable SVG](mockups/03-investigation.svg)

At 15:20, the owner reviews the saved 24-hour period ending at 14:32. The 12 two-hour bars total 37 occurrences. Compare the actual process trend, quality, operating mode, alarm history, sequence of events, applicable definition revision and operator notes. A high count alone cannot establish a cause. Record hypotheses, contradictory evidence and the test that would distinguish them.

| Finding | Route | Evidence before verification |
|---|---|---|
| Measurement or equipment fault | Authorized maintenance work order | Work record, functional test and documented return to service |
| Alarm setting, priority, routing or suppression design needs revision | Formal management of change | Reviewed difference, simulation, approvals, release and installed revision |
| Incorrect response guidance or training gap | Procedure owner and operations | Approved revision and training evidence |
| Duplicate report | Link to the responsible issue | Named parent, preserved report and notification to the reporter |
| Expected behavior or insufficient evidence | Document a reasoned disposition or request more evidence | Reviewer decision. Missing evidence cannot support a claim of verified improvement |

In this example maintenance confirms intermittent measurement noise. Work order WO-88 records corrective work and a functional test on 16 December. No threshold changes are needed. The **Propose change** action shown on the earlier investigation page would only create a draft for review. No issue action can deploy a configuration or operate equipment.

#### 5. Verify, close or return the issue

![Verification design](mockups/04-verification.png)

[Editable SVG](mockups/04-verification.svg)

On 24 December, A. Reis compares 9–15 December with 17–23 December. The work day is deliberately excluded. Both intervals represent seven comparable operating days. This is a different measurement window from the original 24-hour report.

| Measure | Before | After | Review question |
|---|---:|---:|---|
| Occurrences | 142 | 8 | Was the operating exposure comparable? |
| Confirmed nuisance repeats | 128 | 0 | Did review of the trace support this classification? |
| Expected demands delivered | 14 of 14 | 8 of 8 | Did independent evidence identify any missed demand? |
| Input coverage | 100% | 100% | Is the comparison complete? |
| New suppression intervals | 0 | 0 | Could suppression or an existing impairment explain the reduction? |

The reviewer checks the functional test, delivery records, existing impairments, data continuity and operations confirmation. The owner cannot declare success on the basis of fewer alarms alone. The example uses seven comparable days for this issue. The approved verification window depends on the failure mode and exposure.

If the evidence passes, close AM-142 with the reason, reviewer, time and signed-off evidence. Notify the owner and authorized reporter through the work queue. If evidence fails, **Return to owner** preserves the failed review and requires a next action. A later recurrence can reopen the issue with fresh evidence. Neither outcome touches live alarm state.

### Issue lifecycle and exceptions

![Workflow design](mockups/05-workflow.png)

[Editable SVG](mockups/05-workflow.svg)

| From | Decision | To | Required record |
|---|---|---|---|
| Report or approved finding | Accept | New | Source, scope, reporter or assessment, timestamp and receipt |
| New | Assign | Assigned | Owner, work urgency, due date and reviewer |
| Assigned | Start investigation | Investigating | Question, baseline and evidence references |
| Investigating | Submit proposed resolution | In review | Finding, recommendation, verification criteria and appropriate work route |
| In review | Approve route or request revisions | In progress or Investigating | Decision, authority, work reference or requested corrections |
| In progress | Record completed work | Verifying | Work result, independent test, comparison period and review date |
| Verifying | Accept or return | Closed or Investigating | Reviewer, comparison, decision, reason and further action if returned |
| Closed | Reopen | Investigating | New evidence, accountable owner, due date and prior closure reference |
| New or Investigating | Confirm duplicate | Linked to parent | Preserved report and link to the controlling issue. Count the corrective work once |

An overdue badge is derived from the current milestone deadline. It never advances the issue. Blocked work keeps its owner, blocker, escalation contact and next review date. Assign an independent reviewer for every case. A reviewer accepting a route does not replace maintenance authorization or management-of-change approval.

### Design acceptance scenarios

1. Open a report during a flood, then receive a higher-priority alarm. Confirm the list and sound continue, the new demand is visible and the draft still points to the original occurrence.
2. Simulate a lost receipt and retry. Confirm a single report exists and the live acknowledgement record is unchanged.
3. Acknowledge and normalize the original occurrence. Confirm AM-142 stays open. Close AM-142 while a new occurrence is active. Confirm that occurrence remains visible and independently actionable.
4. Switch users at handover, revoke access to a station and retry a stale action. Verify scope on details, counts, duplicates, evidence, notifications and exports. Preserve an audit record without disclosing inaccessible data.
5. Disconnect issue processing and run an expensive evidence query. Verify that live reads, audio and acknowledgement remain within their operating budgets. Restore service and reconcile unconfirmed submissions.
6. Attempt closure with an incomplete comparison or failed test. Require more evidence or return the issue. Verify that closing and reopening preserve the earlier review.
7. Introduce the issue UI against existing history before changing the runtime. Show unavailable revision, presentation and delivery data explicitly. Never manufacture missing evidence.

## Measurement records

The JSON files in `evidence/` are independent inputs to tests and replay. Keep the original runs, including blocked candidates and diagnostic controls. See [offline review](../../src/benchmark/README.md#combined-rc4-evidence-review) for reproducible checks.

| Phase | Records |
|---|---|
| A · Baseline | [alarm-benchmark](evidence/alarm-benchmark.json) |
| D · Issue tracking | [phase-d-results](evidence/phase-d-results.json) |
| F · Capture | [phase-f-results](evidence/phase-f-results.json) |
| G · Isolation | [phase-g-results](evidence/phase-g-results.json) |
| H · Managed tests | [phase-h-batched-results](evidence/phase-h-batched-results.json) · [phase-h-initial-results](evidence/phase-h-initial-results.json) · [phase-h-results](evidence/phase-h-results.json) · [phase-h3-results](evidence/phase-h3-results.json) · [phase-h4-results](evidence/phase-h4-results.json) · [phase-h5-results](evidence/phase-h5-results.json) · [phase-h6-results](evidence/phase-h6-results.json) |
| K2 · Burst ledger | [phase-k2-results](evidence/phase-k2-results.json) |
| K3 · Faults | [phase-k3-results](evidence/phase-k3-results.json) |
| K5 · Candidates | [phase-k5-comparison](evidence/phase-k5-comparison.json) · [phase-k5-control](evidence/phase-k5-control.json) · [phase-k5-initial](evidence/phase-k5-initial.json) · [phase-k5-paired](evidence/phase-k5-paired.json) · [phase-k5-rc2-comparison](evidence/phase-k5-rc2-comparison.json) · [phase-k5-rc3](evidence/phase-k5-rc3.json) · [phase-k5-repeat](evidence/phase-k5-repeat.json) · [phase-k5-shared](evidence/phase-k5-shared.json) |
| L5 · Persistence | [phase-l5-results](evidence/phase-l5-results.json) |
| L8 · Performance | [phase-l8-rc4](evidence/phase-l8-rc4.json) · [phase-l8-replay](evidence/phase-l8-replay.json) |
| L9 · Recovery | [phase-l9-results](evidence/phase-l9-results.json) |
| L11 · Timing | [phase-l11-results](evidence/phase-l11-results.json) |
| L12 · Storage | [phase-l12-results](evidence/phase-l12-results.json) |
| L13 · Controls | [phase-l13-control-ssd](evidence/phase-l13-control-ssd.json) · [phase-l13-control](evidence/phase-l13-control.json) |

## Release 1

**Asynchronous alarm issues**

### Scope and migration

Deploy the authenticated Node server and the built AdminUI together. This release uses the existing alarmsData feed. It adds no process, alarm engine, SQL service, driver or data processor requirement. Keep the existing live alarm configuration and any site-specific static assets.

1. Back up the current server, static UI and role configuration. If an earlier trial has issue data, drain issue writes and back up all six issue collections, including the sequence counter when present, together as described in `src/server_realtime_auth/README.md`. Keep user IDs stable.
2. Confirm transaction support on the MongoDB replica set, majority writes and permissions to create collections and indexes. The application creates missing indexes idempotently on the first issue write. Compare the resulting indexes to `docs/schema.md`. Do not rerun the full database seed on an existing site.
3. Stage the replacement `src/server_realtime_auth` with its lockfile and run `npm ci --omit=dev` there. Stage `src/AdminUI/dist` in full, preserving site overrides. Retain the previous pair for rollback. Restart all authenticated server instances with the issue switches off. Verify live list, audio, filters and acknowledgement in a test environment.
4. Assign explicit report, triage, investigation, review and audit rights to the appropriate station-scoped roles. Verify assignments using separate operator, investigator and reviewer accounts. Existing roles receive no automatic grants. Fresh seed grants are a separate installation path.
5. In staging, enable `JS_ALARM_ISSUE_MANAGEMENT=true` and `JS_ALARM_ISSUE_REPORTING=true` on every authenticated instance and restart. Use a synthetic occurrence to confirm receipt recovery, exact source identity, history, independent review and continued live operation. Check the audit health endpoint. Keep the switches consistent across nodes.
6. Obtain site acceptance before rollout. A reviewer must establish source continuity, delivery and impairments separately. Fewer retained rows cannot establish improvement on their own.

### Rollback

Set `JS_ALARM_ISSUE_READ_ONLY=true` across instances and restart to preserve authorized queue and receipt reads while stopping mutations. Drain in-flight requests and verify the last accepted receipt and history version. Turn both feature switches off to hide the entry points. If necessary restore the previous server and complete static build together. Keep issue collections, indexes, identities and backups intact. Re-enable only after verifying scoped reads and recovery. If the shared database itself fails, normal SCADA database recovery applies.

### Local qualification results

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

### Reproduce the release checks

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

### Interpreting the evidence

- The API comparison alternates five pairs on the same host. Each process handles 100 sequential list and acknowledgement pairs against a burst of 100 demands. The candidate also runs a queue search and evidence query every 20 iterations. Database counters include the extra work. The test separately blocks all four issue slots, rejects overflow and checks the live list and ACK before releasing the slots.
- Browser timing uses seven alternating pairs with 5,000 simulated live rows and 2,500 historical rows. Heap runs are separate. The interaction run checks exact write targets, server correction of a local acknowledgement, changes in hidden aggregate rows, keyboard controls and audio requests.
- The real browser workflow uses separate reporter, investigator and reviewer sessions. It inserts a newer row after selecting #70821. AM-142 identifies the walkthrough. Tests use the generated reference and the exact BSON occurrence ID. A lost response must recover one receipt and one creation entry.
- The results file stores legacy samples first and candidate samples second. A nonzero comparison exit requires investigation. Review the Phase A tolerances before changing them. These local measurements do not certify site load capacity, physical annunciation, or production recovery.

## Phase F capture decision

**Proceed to an isolated Go shadow engine for supervised inputs with complete source updates. Keep every point under legacy authority.** The experiment establishes that an independent cursor can recover this fixture within MongoDB history. The benchmark reader is a Node.js experiment. No runtime publisher, enrollment switch or production checkpoint was added.

### Evidence

Run `npm run alarm-capture` in `src/benchmark` following its README. The recorded run is in `phase-f-results.json`. Keep raw results for each run because disk scheduling and checkpoint timing affect these measurements.

The generator sends 16 alternating updates to a supervised digital contact with inversion, a common acquisition time, distinct source timestamps and two invalid samples. An outstanding alarm is present at the start. Both Go and Node.js produced 16 converted values, 16 SOE rows, 16 unacknowledged occurrences, 16 beep requests and a final value of zero in each mode. All occurrences were inactive at the end. Reserved point −1 retained the priority-zero beep for LAB. The writer coalesced updates, including system points. Its merge counter is not a count of lost transitions. This checks the audio request and projection only.

The reader stores the original payload and converted value with a fixed point generation, configuration revision, stream token and contiguous sequence. In each fresh database one source and one point form a partition. Commit the rows and checkpoint in one majority-journaled transaction conditional on the prior sequence and leadership epoch. Resume after the last committed event token. Never advance to the end of a fetched batch before committing its rows.

- Aborting immediately before commit left zero rows and the original cursor. Reopening yielded identical event identities. Reopening after commit resumed at sample 5. A stale owner failed to commit its buffered rows after an epoch change. All six replays reproduced the 16 expected inputs and left the point, SOE, occurrence and audio documents unchanged.
- A forced single-member stepdown and re-election changed the database term during recovery. Reader interruption used cursor disposal and transaction abort. Multi-host failover, process termination during an uncertain commit, and partitions remain qualification tests.
- A second observer confirmed inputs 17 and 18 before forced queue deletion and oplog rollover. Both together returned the contact to its prior state. Every resume failed with history-loss code 286 and the checkpoint remained at 16. The generator supplies the exact missing count. A real expired token alone cannot supply that count. Halt the affected partition, preserve outstanding obligations, report coverage unknown and require reconciliation before restarting.

### Source eligibility for shadow

| Source | Evidence and restriction |
|---|---|
| Standard and batch lookup | Both consume the same raw update operation. Use the full `updateDescription.updatedFields.sourceDataUpdate` from each event in stream order. A lookup can return a later value. Restrict the first adapter to validated whole-payload updates with a versioned point binding and verified conversion. |
| Queue | Watching inserts retained the queue ID and stream order. A two-second late insert escaped the default one-second overlap predicate but appeared on the insert stream. Exclude polling. Keep queue enrollment disabled until late acquisition versus commit order, producer retries and TTL recovery are specified. |
| Other paths | Exclude partial updates, replacements, calculated and system points, historical backfill and unversioned configuration changes. Require an explicit adapter and parity trace before each is admitted. |

A token distinguishes database operations. It cannot identify an upstream retry recorded as a new operation or detect input lost before MongoDB. Phase G must bind generations and conversion revisions at the input boundary, test analog scaling, invalid quality, inversion, repeated timestamps and mode changes, and expose cursor age and retention headroom. Never infer completeness from the latest point or rely on the processor's in-memory resume state.

### Capacity and architecture

The separate reader drained 2,048 pending inputs per trial in 16 transactions of 128. Each sample added one journal row and 1/128 of a checkpoint write, or about 2.008 total logical document writes including the source. Single-input transactions instead add two writes. The peak backlog is imposed by the fixture and gives no upper capacity bound.

| Input | Replay samples/s | Batch commit p95 ms | Live capture p95 ms | Logical MiB/hour at 1,000/s |
|---|---:|---:|---:|---:|
| Standard | 3,789 | 22.31 | 14.42 | 1,346 |
| Batch lookup | 4,256 | 20.08 | 15.09 | 1,346 |
| Queue inserts | 4,290 | 22.99 | 14.85 | 1,474 |

Live capture covers 32 serial source acknowledgements through durable capture on a warm cursor. Storage excludes indexes, oplog, replication and filesystem costs. No new input arrived during backlog drain. The two update trials use identical reader code. Their difference illustrates run variability. Size retention with ongoing peak traffic and the longest supported outage before proposing managed use.

**Dedicated Go service.** One owner implements sequencing, timers, fencing and recovery for either processor. This adds a deployment, MongoDB reader, journal capacity and conversion parity tests. Independent checkpoints keep replay away from legacy SOE, history and audio. Bound batch age as well as size so a quiet point cannot wait indefinitely.

**Embedded alternative.** Both processors already have converted values, which saves another conversion and read. Embedding would require two equivalent durable state machines and recovery paths, or a shared service plus two durable publishers. Synchronous writes would put the measured commit cost on the processing path. An in-memory handoff would reopen the crash gap. Reject both embedded variants for G.

**Phase A4 comparison.** Neither topology has an integrated runtime build yet. The independent reader leaves viewer requests and acknowledgement handling untouched but competes for database resources. Embedding also risks blocking the processor writers. Capture timings cannot establish API or viewer parity. Before enabling any live ownership, repeat at least three alternating pairs on the same host with capture active, applying the A4 limits of 20% latency, 10% heap and query work, unchanged plans and acknowledgement targets, and zero extra legacy issue requests. Stop progression on a breach.

**Revised engineering estimate.** Allow 6–9 developer-weeks for G with one supervised adapter, including 2–3 for conversion parity and bindings, 2–3 for durable evaluation and recovery, and 2–3 for shadow comparison and load tests. Budget another 2–4 for queue ordering and replay if required. These planning ranges exclude site commissioning, live publication and multi-site validation. Re-estimate after analog parity and sustained load results.

## Component candidate

<!-- candidate-readme:start -->
### ISA-18.2 component candidate 3.0.0-rc.5

**For isolated evaluation only, not for deployment.** `manifest.json` records the candidate status and any performance failures. rc.1, rc.2 and rc.4 remain blocked. This package supports isolated evaluation with an existing JSON-SCADA installation. Both data processors retain live ownership. No released writer qualifies for managed takeover. The package neither installs services nor activates features. It makes no site acceptance or standards certification claim.

#### Compatibility matrix

| Component | Included or required | Tested boundary |
|---|---|---|
| Authenticated server and AdminUI | Server source and npm lockfile, compiled static UI | Node 26.15, MongoDB 8 replica sets and Chromium on Linux. Keep site configuration separate. |
| Older server and viewer | Reference revision `74e6e5dc` for replay | Both viewer combinations and both servers on one disposable database. Older clients address points, ignore occurrence IDs and cannot operate private managed state. |
| Go and Node.js processors | Separate installation, benchmarked from the checkout | Legacy streams, batch lookup and TTL queue. No managed writer capability. |
| Shadow comparison | `bin/linux-amd64`, `bin/linux-arm64`, `bin/windows-amd64` | Linux x64 exercised locally. ARM64 and Windows are cross-builds only. Whole supervised source updates only. No queue enrollment. |
| Reporting and audit | Separate Node worker and audit verifier in the server directory | `alarm_reporting` on the JSON-SCADA MongoDB by default. A separate reporting replica set and read-only API account are recommended. Opt-in reporting exporter. No scheduler. |
| Managed controls and transfer | Test-only server paths and rehearsal CLI | Disposable laboratory only. No live acknowledgement, audio, suppression or ownership transfer through these paths. |

List polling and older servers may cache rights for ten seconds. Current alarm actions recheck the session and authority on the primary. Shared sessions require a common protected `JS_JWT_SECRET`. Recheck roles and station scope on each server. The two-station laboratory checks three positions with synthetic owners. Physical annunciation, actual mixed-writer handover, native installer upgrades and production failover remain unqualified.

#### Verify and stage

1. Verify the adjacent archive checksum with `sha256sum -c isa18-2-3.0.0-rc.5.tar.gz.sha256`. Extract into a new empty directory. Inside the extracted version directory run `sha256sum -c SHA256SUMS`. Inspect `manifest.json` and its performance failures. Checksums detect corruption. They provide no publisher authentication.
2. Use isolated staging copies of the engineering, reporting and evidence databases. Quiesce writers and verify separate backups before any migration. Keep previous server, UI, role assignments and site configuration together. See the recovery procedures in `src/backup-mongo/README.md` and `src/server_realtime_auth/README.md`. Never reseed an existing database.
3. Run `npm ci --omit=dev` in the staged server and backup tool directories. Stage the complete `src/AdminUI/dist` alongside the matching server. Review local viewer configuration, authentication settings and static overrides before replacement. Set `JS_ALARM_ISSUE_REPORTING`, `JS_ALARM_ISSUE_MANAGEMENT`, `JS_ALARM_REGISTER` and `JS_ALARM_PERFORMANCE` to `false`, because packaged launchers enable them. Leave all alarm URIs unset.
4. From `src/server_realtime_auth`, set `JS_ALARM_SCHEMA_URI` privately to the matching staging database and run `node alarm-schema.js --dry-run NAME`. Review duplicates, indexes, writer roster and conflicts. Apply with `node alarm-schema.js --apply NAME` only after reviewing a clean preflight. Repeat the dry run. Use each database's own URI. Engineering holds the issue counter, register and audit indexes. `alarm_reporting` holds reporting data and `alarmShadow` holds private evidence. The marker is `alarmSchemaVersions` version 1. See `docs/schema.md` and the server's `app/services/alarm-indexes.js`.
5. On the engineering copy `node alarm-schema.js --check-managed NAME` must refuse with exit 2. Never bypass this refusal. Verify legacy lists, station scope, beep and acknowledgements with optional features off. The separate issue switches and register permissions are documented in the server README. Investigation must leave live state unchanged.
6. For a manual comparison use only the binary matching the isolated host. Follow `src/alarm-management-go/README.md`. Require a dedicated non-voting priority-zero secondary, separate compute and independent evidence replica set. The templates contain synthetic bindings. Keep credentials external and avoid automatic restarts. Never share the processor host or storage.

#### Rollback

Stop the optional comparison and reporting jobs. Set `JS_ALARM_ISSUE_READ_ONLY=true` on every staging server, restart and drain pending requests. Verify the final issue receipt and audit trail. Disable issue, register and performance access. Restore the previous server and static assets together with their configuration. Retain collections, counters, schema markers and indexes. Verify legacy reads, acknowledgement, audio and station scope again. If data recovery is needed, follow the separate store recovery procedure and check evidence continuity before restarting any job.

##### Qualification boundary

The L9 rehearsal ran the original checksum-verified rc.4 archive on a disposable three-voter engineering replica set. The same authenticated session recovered AM-1 after primary loss. AM-2 replicated after the former primary rejoined. An empty restore target recovered both receipts and issued AM-3. The prior server, viewer and role resumed legacy operation without discarding the issue history or upgraded schema. See `phase-l9-results.json` in the planning folder and the upgrade and primary loss rehearsal in the current server README. This follow-up evidence is external to the original archive.

This single-host exercise leaves production failover, installer upgrades and performance qualification open. The rc.4 archive remains blocked.

#### Evidence and replay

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
<!-- candidate-readme:end -->
