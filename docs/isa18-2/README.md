# Alarms Viewer and Alarm Management

Use **Operation → Alarms Viewer** to respond to a live alarm. Use **Engineering → Alarm Management** to investigate a recurring problem across shifts. A report saves evidence and returns a case reference. **Reporting, linking and closing leave the live alarm unchanged. Acknowledgement and return to normal leave the case unchanged.**

## Find your task

| Team | Start here | What to hand over |
|---|---|---|
| Administrators | [Assign roles](#roles-and-access) · [Set up](#administrator-setup) · [Feature switches](#feature-switches) · [Reporting store](#reporting-store) | Tested station access for each role |
| Operators | [Report an occurrence](#report-from-the-live-viewer) | Case reference, receipt time and observations |
| Shift leads | [Triage and assign](#triage-and-assign) · [Hand over or recover a case](#shift-handover-and-recovery) | Owner, independent reviewer, due date and next action |
| Investigators | [Investigate and request approval](#investigate-and-authorize-work) | Baseline, findings and measurable verification criteria |
| Reviewers | [Verify work](#record-work-and-verify) · [Check allowed transitions](#case-state-diagram) | Evidence for closure or a reason to return the work |
| Engineers and auditors | [Register](#review-an-alarm-definition) · [Performance](#assess-alarm-performance) · [Audit bundle](#verify-an-audit-bundle) | Revision, reporting interval and known coverage gaps |

**Training.** Download the [offline walkthrough](alarm-management-walkthrough.html) and open it in a browser. It follows case AM-1 in the English AdminUI with synthetic data. For a shift exercise, have one person report an occurrence, another assign it and a third explain which evidence would justify closure.

**Planning and testing.** The [implementation plan](implementation.md) covers site rollout, engineering phases, proposed screens, release checks and [recorded measurements](implementation.md#measurement-records). Its AM-142 mockups illustrate the design. Use this guide for current controls.

## How the two workspaces connect

```mermaid
flowchart LR
  subgraph Live["Operation · Alarms Viewer"]
    A[Alarm occurrence] --> B[Inspect and respond]
    B --> C[Continue monitoring]
  end
  subgraph Cases["Engineering · Alarm Management"]
    D[Report with evidence] --> E{Matching open case?}
    E -->|Attach| F[Existing reference]
    E -->|Create| G[New reference]
    F --> H[Review evidence and history]
    G --> H
  end
  B -. Optional flag .-> D
  D -. Receipt to reporter .-> C
```

An **occurrence** is a single recorded event. A **point** can have many occurrences. A **case** collects reports, decisions and work against a problem. A **definition revision** describes a proposed alarm configuration. Keep the occurrence ID, case reference, work order and revision distinct in handovers.

## Roles and access

The following are responsibilities to assign through AdminUI roles. Access also depends on station scope, server capabilities, current state and assignment. Use individual accounts so decisions can be attributed.

| Responsibility | Grant | What the person does |
|---|---|---|
| Console operator | `ackAlarms` for acknowledgement | Respond under the site procedure. Check the scope before acknowledging. |
| Reporter | `reportAlarmIssues` | Report an occurrence and recover their own receipt. This alone gives no access to case notes. |
| Coordinator | `triageAlarmIssues` | Check duplicates, assign or reassign, add notes, link and reopen. |
| Investigator | `investigateAlarmIssues` | As assigned owner, establish a baseline, submit findings and record work. |
| Independent reviewer | `reviewAlarmIssues` | As assigned reviewer, approve the route, return work or decide closure. |
| Auditor | `auditAlarmIssues` | Inspect scoped cases, register records and available performance evidence. The audit grant alone permits no case changes. |
| Register author, approver and staging user | `editAlarmRegister`, `approveAlarmRegister`, `stageAlarmRegister` respectively | Prepare, independently decide and stage a revision with three different people. |

Triage, investigation, review and audit each allow scoped case reading. Give the reporting grant separately where needed. The owner and reviewer must differ. A reviewer cannot decide their own submission or verify work they recorded, even after reassignment.

### Administrator setup

1. Check the [authenticated server prerequisites](../../src/server_realtime_auth/README.md#asynchronous-alarm-issues). Writes need a transaction-capable MongoDB replica set and initial index creation privileges.
2. Check the [feature switches](#feature-switches). The Docker image and the Linux and Windows installers enable all four. `JS_ALARM_ISSUE_READ_ONLY=true` blocks issue and register writes while enabled reads remain available.
3. In AdminUI role management grant only the required rights, check station assignments and sign in with each intended role. Confirm that a reporter can see the flag, the coordinator can find the station and two eligible people appear for assignment. Check denied access with an out-of-scope account in a test environment.

### Feature switches

Each authenticated server reads these variables at start. Packaged deployments set them to `true`. A server started directly without them keeps them off.

| Variable | Feature |
|---|---|
| `JS_ALARM_ISSUE_REPORTING` | Report flag in the viewer, reports and receipts |
| `JS_ALARM_ISSUE_MANAGEMENT` | **Alarm Management** queue, cases and audit |
| `JS_ALARM_REGISTER` | **Alarm register** |
| `JS_ALARM_PERFORMANCE` | **Alarm performance**, reading the [reporting store](#reporting-store) |

To disable a feature, set its variable to `false` and restart the server:

- **Docker** — `docker run -e JS_ALARM_REGISTER=false ...`, or the same variable in the Compose `.env` file or Swarm service environment.
- **Linux** — add `environment=JS_ALARM_REGISTER="false"` to `server_realtime_auth.ini` in `/etc/supervisor/conf.d` (Ubuntu) or `/etc/supervisord.d` (RHEL), then run `sudo supervisorctl update`.
- **Windows** — change the value in `platform-windows\services\JSON_SCADA_server_realtime_auth.xml` and restart the `JSON_SCADA_server_realtime_auth` service. An upgrade adds missing switches as `true` and keeps existing values.

Sign in again after a change so the menu reflects the new capabilities.

## Report from the live viewer

1. Follow the approved site response procedure first. Check mode, filters, station, tag, value and event time. **Shift-click or Alt-click** a row for point information. In Historical mode a row click opens information.
2. Know the scope of realtime controls before using them. For an authorized operator, clicking an unacknowledged row in **Normal** requests acknowledgement of that occurrence and silence. In **Aggregated** it targets the point. **F8** requests acknowledgement of all realtime alarms and silence, regardless of the visible filter. **F9** requests silence alone. Use the dedicated **flag** for a report.
3. In **Aggregated**, choose **Select occurrence** by time, value and ID. Read the highlighted station, tag and occurrence again. The report window covers the preceding 24 hours ending at that occurrence.
4. Choose the most specific **Category** from the table below and add a factual **Note**, for example “OIL repeated during stable load. Check instrument history.” If a matching open case is offered, check that it concerns the same symptom before selecting it. Leave the target empty for a distinct problem.
5. Choose **Report issue** once. Record the reference and receipt time. **Close** returns to the viewer. With case access, **Alarm Management** opens the case in another tab. A receipt confirms recording only.
6. If confirmation is lost, reopen the pending report from the toolbar in the same authorized tab and choose **Refresh**. Keep the original submission intact. Session storage may be unavailable or cleared. If recovery fails, have triage check the queue before creating another report.

| Category | When to use it |
|---|---|
| Repeated alarm | The same demand recurs frequently. |
| Chattering alarm | The alarm rapidly switches between active and normal. |
| Fleeting alarm | The alarm clears almost immediately. |
| Standing alarm | The alarm remains active for an unusually long time. |
| Alarm flood | Many alarms arrive faster than the operator can respond. |
| False alarm | An alarm occurs without the indicated abnormal condition. |
| Missing alarm | An expected demand is absent. Identify the expected tag, time and supporting evidence in the note. |
| Alarm delivery | A recorded demand fails to reach the intended display, audible output or desk. |
| Incorrect priority | The assigned priority appears inconsistent with the required response. |
| Incorrect setpoint | The threshold, deadband or delay appears unsuitable. |
| Incorrect description | The message is misleading or unclear. |
| Operator response | Response guidance is missing or inadequate. |
| Suppression or shelving | An alarm appears improperly suppressed or shelved. |
| Instrumentation fault | A sensor, communications link or device appears faulty. |
| Other | Describe an observation outside these categories. |

The flag always requires a recorded occurrence. For **Missing alarm**, use a related occurrence only when it provides relevant evidence. If none exists, follow the site escalation procedure. Selecting a category records an observation and leaves alarm configuration unchanged.

## Triage and assign

1. Open **Engineering → Alarm Management** and choose **Refresh**. Read **Updated**. **Open**, **Unassigned**, **Mine**, **Overdue**, **Verifying** and **All** are overlapping views. Do not sum them. Use **All** to find closed or linked work.
2. Enter exact **Station**, **Tag** or **Issue** values and choose **Find**. Select the reference. Short numbers run across stations, so gaps are normal. Read **Source evidence** and **Activity history**, including earlier attempts and linked reports.
3. For a separately created duplicate in **New** or **Investigating**, choose **Link duplicate**, select an open parent at the same station, explain the match and save. The child becomes **Linked** and has no further actions. Continue on the parent. A case with children cannot become a child. Attaching during reporting avoids creating a second case.
4. Otherwise choose **Assign**. Select an eligible **Owner** and **Reviewer**, set **Urgency** and **Due date**, enter **Reason or note**, then **Save**. Urgency schedules corrective work independently of alarm priority. Reassignment preserves later workflow stages. Record the handover reason.

## Investigate and authorize work

Every case change needs a reason or note. After saving, check the status and activity entry. Refresh when another person has acted.

1. **Owner → Investigate.** Describe the **Baseline** with time span, source, operating conditions and known gaps. The fixture shows 37 retained occurrences in the report window. Compare trend, quality, event order and operator observations before inferring a cause.
2. **Owner → Submit for review.** Enter **Finding**, measurable **Verification criteria** and **Work type**. Choose **Maintenance** for a repair, **Procedure review** for instructions, **Training** for a skills gap or **Change request** for a design revision. Example criterion — no confirmed false repeats during comparable operation, with all expected demands delivered.
3. **Reviewer → Approve work.** Check the proposed test, evidence sources and responsibility. Enter the **External work reference**, such as WO-88. If the proposal is incomplete, choose **Return to owner** with a specific **Next action** and reason.
4. Carry out authorized work through the appropriate site process. Case approval records a decision. Equipment work, change approval and deployment require their own controls.

## Record work and verify

1. **Owner → Record work.** Enter **Work result** and **Functional test**, including evidence references. Set **Baseline end**, **After period start**, **After period end** and **Review date** in local time. The after period must have finished. The review date must be at or after its end.
2. Use comparable exposure. The server builds an equal-duration baseline ending at or before the after period starts. Each timeline has 24 bins for the original station, tag, point and generation. The end boundary is excluded. Keep repair downtime outside both periods.

```text
9 Dec 00:00       16 Dec 00:00     17 Dec 00:00       24 Dec 00:00
|--- Before ---------|--- WO-88 ------|--- After ----------| Review
    7 days, 142          excluded          7 days, 8
```

3. **Reviewer → Verifying.** Inspect **Before** and **After**, the functional test and supporting records. The example compares two seven-day windows. The 37-event report is a separate sample. Fewer retained records alone cannot prove improvement.
4. Choose the disposition below. Save and confirm the resulting status in **Activity history**.

| Decision | Required action |
|---|---|
| Verified improvement | On or after the review date, choose **Close issue → Verified improvement**. Enter **Resolution**, **Source continuity** (gaps or resets), **Alarm delivery** (expected versus observed demands) and **Impairments and suppression** (shelves, exclusions and downtime). Confirm **Coverage is complete** and **Verification criteria met** only with evidence. A nonempty baseline, after snapshot and intact case evidence are required. |
| Failed test, uncertain coverage or new concern | Choose **Return to owner**. Specify the missing proof or repeat test in **Next action**. Investigation resumes with the prior decision retained. |
| Administrative disposition | From **Verifying**, choose **Close issue → Administrative closure**. Document the resolution and reason. Both verification attestations remain false. Do not count this as a verified improvement. |
| Recurrence after closure | Triage opens the closed case under **All**, chooses **Reopen**, supplies **New evidence**, owner, reviewer, urgency, due date and reason. Review the previous closure before resuming investigation. |

### Case state diagram

```mermaid
stateDiagram-v2
    [*] --> New : Create report
    New --> Assigned : Assign
    Assigned --> Investigating : Investigate
    Investigating --> Review : Submit for review
    state "In review" as Review
    state "In progress" as Work
    Review --> Work : Approve work
    Review --> Investigating : Return to owner
    Work --> Verifying : Record work
    Verifying --> Investigating : Return to owner
    Verifying --> Closed : Verified or administrative closure
    Closed --> Investigating : Reopen with new evidence
    New --> Linked : Link duplicate
    Investigating --> Linked : Link duplicate
    Linked --> [*]
```

## Shift handover and recovery

At turnover, check outstanding live demands separately from the queue. Refresh **Unassigned**, **Overdue** and **Verifying**. Use **Note** on an open case when permitted. Give the incoming shift the case reference, station/tag, last confirmed evidence, outstanding action, accountable person and deadline with time zone.

> AM-142 · North / OIL · Verifying · WO-88 test passed. A. Reis to reconcile delivery logs by 24 Dec 10:00 UTC. Coverage still unconfirmed. Check current alarm state in Alarms Viewer.

| Symptom | What to do |
|---|---|
| Missing flag, menu or action | Check feature switches, station access, grants, assignment, current state and read-only mode. A receipt-only reporter may have no queue link. |
| Case changed while editing | Refresh and read the latest history. Reconsider the proposed action before resubmitting. |
| Save disabled | Complete required fields and the reason. Check distinct assignees, time ordering and the attestations appropriate to the disposition. |
| Evidence unavailable | Check retention, station, point generation and review date. Record the gap and obtain independent evidence. Never interpret missing data as zero demand. |
| Issue service unavailable | Continue live response. Preserve the occurrence ID and time through approved handover procedures, then recover the receipt or check for existing work. |

## Engineering and audit

### Review an alarm definition

With the register [enabled](#feature-switches), open **Engineering → Alarm register**. Assign three different people to author, approve and stage the revision.

1. **Author** — Enter the exact station, preview differences, resolve binding diagnostics and import a candidate with a reason. Use **Policy and revision** to obtain an independently approved philosophy.
2. **Author** — In **Edit draft**, record consequences, response, timing, priority, routing, tests and change evidence. Link a case from the same station, save and submit.
3. **Approver** — Review the differences and record the decision.
4. **Staging user** — Stage the approved revision for readiness review. Staging leaves the effective configuration unchanged. See the [register contract](../../src/server_realtime_auth/README.md#alarm-definition-register).

### Assess alarm performance

**Engineering → Alarm performance** requires audit access and saved calculations in the [reporting store](#reporting-store).

1. Enter a station or position and select **Refresh**. Compare the time window, version and offset before selecting **Open**.
2. Check coverage gaps before interpreting floods or delays. **Export CSV** uses UTC.
3. To investigate a presentation, choose **Report issue**. This requires reporting rights with reporting and management enabled. Managed occurrences lack the legacy point baseline for automatic verification.

### Reporting store

Calculations live in the `alarm_reporting` database. Choose where it runs.

| Option | Configuration | Use |
|---|---|---|
| Same MongoDB as JSON-SCADA | Default. No URI is needed. Server and jobs use the connection in `conf/json-scada.json`. | Small systems and evaluation |
| Separate MongoDB replica set | Set `JS_ALARM_PERFORMANCE_URI` on the server, plus `JS_ALARM_EXPORT_URI` and `JS_ALARM_REPORT_URI` for the jobs. | **Recommended** for production. Reporting load stays off the database used by the data processors. |

The data processors never write this database. Nothing fills it until an engineer starts the jobs. From `src/server_realtime_auth`:

1. Prepare the indexes once with `node alarm-schema.js --apply alarm_reporting`.
2. Approve the station routes and save them as `routes.json`. See the [exporter steps](../../src/server_realtime_auth/README.md#live-reporting-exporter). Only map a station where every new alarm list entry is a committed demand.
3. Start `node alarm-export.js routes.json` and leave it running. With the shared store it reads the change stream of the JSON-SCADA primary, which adds load to that server.
4. Run `node alarm-report.js` to process the captured journal. Then run `node alarm-report.js --calculate request.json` for each station, position and time window. Schedule both with the site's own job scheduler.
5. Open **Alarm performance** and select **Refresh**.

To move to a separate server later, copy `alarm_reporting` with `mongodump` and `mongorestore`, set the URIs and restart the server and jobs.

### Verify an audit bundle

Enable management and register access in addition to the performance prerequisites. Protect the downloaded JSON and retain its checksum separately. Follow the [offline verification steps](../../src/server_realtime_auth/README.md#alarm-audit-bundle) and inspect `payload.gaps`. Missing delivery evidence leaves delivery unknown. Decisions may postdate the calculation.

### Laboratory controls

**Managed alarms · Test** is a separate opt-in panel. Use the [laboratory workflow](../../src/AdminUI/README.md#managed-alarms-laboratory) for snapshots, acknowledgement, test tones, shelving, maintenance and restoration. These tests do not authorize runtime transfer or production deployment.
