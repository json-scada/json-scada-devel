# Alarms Viewer and Alarm Management

Use **Operation → Alarms Viewer** to respond to a live alarm. Use **Engineering → Alarm Management** to investigate a recurring problem across shifts. A report saves evidence and returns a case reference. **Reporting, linking and closing leave the live alarm unchanged. Acknowledgement and return to normal leave the case unchanged.**

Open `alarm-management-walkthrough.html` in a browser for the offline screen-by-screen guide. It uses the English AdminUI with synthetic data in a disposable database. The first case is **AM-1**. The [design walkthrough](#walkthrough) below uses **AM-142** and proposed layouts. Use the instructions here for the implemented controls.

[Access](#roles-and-access) · [Report](#report-from-the-live-viewer) · [Triage](#triage-and-assign) · [Investigate](#investigate-and-authorize-work) · [Verify](#record-work-and-verify) · [Handover](#shift-handover-and-recovery) · [Register and performance](#engineering-and-audit)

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

**Administrator setup**

1. Check the [authenticated server prerequisites](../src/server_realtime_auth/README.md#asynchronous-alarm-issues). Writes need a transaction-capable MongoDB replica set and initial index creation privileges.
2. On each authenticated server enable `JS_ALARM_ISSUE_REPORTING=true` for reports and receipts and `JS_ALARM_ISSUE_MANAGEMENT=true` for the queue. Restart the servers. Both switches default off. `JS_ALARM_ISSUE_READ_ONLY=true` blocks issue and register writes while enabled reads remain available.
3. In AdminUI role management grant only the required rights, check station assignments and sign in with each intended role. Confirm that a reporter can see the flag, the coordinator can find the station and two eligible people appear for assignment. Check denied access with an out-of-scope account in a test environment.

## Report from the live viewer

1. Follow the approved site response procedure first. Check mode, filters, station, tag, value and event time. **Shift-click or Alt-click** a row for point information. In Historical mode a row click opens information.
2. Know the scope of realtime controls before using them. For an authorized operator, clicking an unacknowledged row in **Normal** requests acknowledgement of that occurrence and silence. In **Aggregated** it targets the point. **F8** requests acknowledgement of all realtime alarms and silence, regardless of the visible filter. **F9** requests silence alone. Use the dedicated **flag** for a report.
3. In **Aggregated**, choose **Select occurrence** by time, value and ID. Read the highlighted station, tag and occurrence again. The report window covers the preceding 24 hours ending at that occurrence.
4. Choose **Category** and add a factual **Note**, for example “OIL repeated during stable load. Check instrument history.” If a matching open case is offered, check that it concerns the same symptom before selecting it. Leave the target empty for a distinct problem.
5. Choose **Report issue** once. Record the reference and receipt time. **Close** returns to the viewer. With case access, **Alarm Management** opens the case in another tab. A receipt confirms recording only.
6. If confirmation is lost, reopen the pending report from the toolbar in the same authorized tab and choose **Refresh**. Keep the original submission intact. Session storage may be unavailable or cleared. If recovery fails, have triage check the queue before creating another report.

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

- **Engineering → Alarm register** requires `JS_ALARM_REGISTER=true`. Enter an exact station, preview differences, resolve binding diagnostics and import a candidate with a reason. Use **Policy and revision** to obtain an independently approved philosophy. **Edit draft** records consequences, response, timing, priority, routing, tests and change evidence. Link a same-station issue, save and submit. A separate approver reviews the differences and a third person stages readiness. Staging leaves the effective configuration unchanged. See the [register contract](../src/server_realtime_auth/README.md#alarm-definition-register).
- **Engineering → Alarm performance** requires audit access and the separate [reporting store](../src/server_realtime_auth/README.md#alarm-performance-api) configured through `JS_ALARM_PERFORMANCE_URI`. Enter a station or position, **Refresh**, compare window, version and offset, then **Open**. Check unknown coverage before interpreting floods or delays. **Export CSV** uses UTC. With reporting and management enabled and reporting rights, use **Report issue** on a presentation. Managed occurrences lack the legacy point baseline for automatic verification.
- **Audit bundle** also needs management and register access enabled. Protect the downloaded JSON, retain its checksum separately and inspect `payload.gaps`. Missing delivery evidence leaves delivery unknown. Decisions may postdate the calculation. Follow the [offline verification steps](../src/server_realtime_auth/README.md#alarm-audit-bundle).
- **Managed alarms · Test** is a separate opt-in laboratory panel. Its snapshots, acknowledgement, test tones, shelving, maintenance and restoration belong to the [laboratory workflow](../src/AdminUI/README.md#managed-alarms-laboratory). This guide does not authorize runtime transfer or production deployment.

---

## Design proposal and illustrative screens

The remainder describes the design proposal. Its side panels, sample notifications and proposed actions may differ from the running UI. Use the [current viewer instructions](#report-from-the-live-viewer) for row behavior and the [case state diagram](#case-state-diagram) for implemented transitions.

Open `visual-walkthrough.pdf` for the workflow diagram and five screen designs. The corresponding PNGs and editable SVGs sit beside this guide. The full proposal is in `ISA18_2_ALARM_MANAGEMENT_PLAN.md`, especially sections 4, 5, 7, 10 and 11. The examples use fictional plant data, dates, identities and procedures. These screens illustrate a proposed design.

For the Release 1 candidate, see `release-1.md` for migration, rollback and test reproduction, and `phase-d-results.json` for the paired measurements.

For the software development backlog, open `phased-implementation.md`. Phases A–D build and test issue tracking, E adds the definition register, and F–K cover the capture experiment, runtime, reporting, packaging and automated release checks. The experiment can start after A.

## Two workspaces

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

## Walkthrough

### 1. Respond to the occurrence

**Screen** — `01-alarms-viewer.png`

At 14:31:52 on 14 December, the North desk receives occurrence #70821, Transformer 2 oil temperature HI. At 14:32:08 the operator selects the row. The list stays visible beside a response panel that names the occurrence, value, threshold, quality and procedure. The top strip shows three active unacknowledged, three active acknowledged and two returned unacknowledged occurrences. The separate shelving count can overlap the operational population.

Selection follows the occurrence ID when rows move. Selecting a row in this proposed managed view opens details. The acknowledgement button names its target explicitly. Silence affects the authorized audible demand. The operator follows approved site procedures regardless of whether anyone reports a recurring issue. A return before acknowledgement leaves an outstanding row.

### 2. Hand off evidence without interrupting operation

**Screen** — `01b-report-issue.png`

The selected alarm has occurred 37 times in 24 hours. The operator chooses **Report issue**, selects **Repeated alarm**, adds an optional observation and sends it. A compact side panel leaves the list and desk audio active. Escape or Back to live response immediately restores the response panel. The shortcut for a live action must never fire while typing a note.

- Capture the occurrence ID, stable alarm and revision where available, point generation, tag, station, value, units, quality, priority, source and server timestamps and a bounded evidence window. Show exactly which occurrence is pinned. Never silently retarget a form when a new alarm arrives.
- Offer only permitted matches for an existing issue. Allow the operator to append evidence or create a separate report for a different symptom. A repeated alarm must not automatically create one ticket per occurrence.
- On acceptance, show a brief receipt such as “Reported as AM-142” and return to the selected live context. If the occurrence has cleared, preserve the receipt and offer read-only history. Opening the issue is optional and subject to permissions.
- On timeout, display an unconfirmed submission, retain the draft for the current authorized session and check its receipt before retrying. A retry must reuse its submission identity. No alarm state change, loss of audio or wait for a case owner is allowed.

### 3. Triage asynchronously

**Screen** — `02-issue-queue.png`

At 14:33, AM-142 enters the engineering queue. At 14:40 it still has no owner. The queue shows six of twelve open issues. Unassigned, overdue and verifying are overlapping views. The operator who reported it can continue working without waiting for engineering.

The coordinator checks for duplicate work, confirms the problem category, sets work urgency independently of alarm priority and assigns L. Costa. The corrective action is due 18 December. A. Reis will review the result. Reassignment preserves the prior owner and reason. Shift changes never drop open work.

Issues can also originate from a performance review, an audit, maintenance, a shift handover or an explicit engineering observation. A recurring performance finding should update a matching open issue after scope and evidence checks. New alarms continue to be evaluated individually.

### 4. Investigate and choose corrective work

**Screen** — `03-investigation.png`

At 15:20, the owner reviews the saved 24-hour period ending at 14:32. The 12 two-hour bars total 37 occurrences. Compare the actual process trend, quality, operating mode, alarm history, sequence of events, applicable definition revision and operator notes. A high count alone cannot establish a cause. Record hypotheses, contradictory evidence and the test that would distinguish them.

| Finding | Route | Evidence before verification |
|---|---|---|
| Measurement or equipment fault | Authorized maintenance work order | Work record, functional test and documented return to service |
| Alarm setting, priority, routing or suppression design needs revision | Formal management of change | Reviewed difference, simulation, approvals, release and installed revision |
| Incorrect response guidance or training gap | Procedure owner and operations | Approved revision and training evidence |
| Duplicate report | Link to the responsible issue | Named parent, preserved report and notification to the reporter |
| Expected behavior or insufficient evidence | Document a reasoned disposition or request more evidence | Reviewer decision. Missing evidence cannot support a claim of verified improvement |

In this example maintenance confirms intermittent measurement noise. Work order WO-88 records corrective work and a functional test on 16 December. No threshold changes are needed. The **Propose change** action shown on the earlier investigation page would only create a draft for review. No issue action can deploy a configuration or operate equipment.

### 5. Verify, close or return the issue

**Screen** — `04-verification.png`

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

## Issue lifecycle and exceptions

**Diagram** — `05-workflow.png`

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

## Design acceptance scenarios

1. Open a report during a flood, then receive a higher-priority alarm. Confirm the list and sound continue, the new demand is visible and the draft still points to the original occurrence.
2. Simulate a lost receipt and retry. Confirm a single report exists and the live acknowledgement record is unchanged.
3. Acknowledge and normalize the original occurrence. Confirm AM-142 stays open. Close AM-142 while a new occurrence is active. Confirm that occurrence remains visible and independently actionable.
4. Switch users at handover, revoke access to a station and retry a stale action. Verify scope on details, counts, duplicates, evidence, notifications and exports. Preserve an audit record without disclosing inaccessible data.
5. Disconnect issue processing and run an expensive evidence query. Verify that live reads, audio and acknowledgement remain within their operating budgets. Restore service and reconcile unconfirmed submissions.
6. Attempt closure with an incomplete comparison or failed test. Require more evidence or return the issue. Verify that closing and reopening preserve the earlier review.
7. Introduce the issue UI against existing history before changing the runtime. Show unavailable revision, presentation and delivery data explicitly. Never manufacture missing evidence.
