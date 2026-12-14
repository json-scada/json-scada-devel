# Alarms Viewer and Alarm Management

**Keep the operator on the live console. Give the team a separate place to solve recurring problems.** The link between the two is a report containing evidence from a specific occurrence. Reporting is optional. Responding to a live alarm always takes precedence.

Open `visual-walkthrough.pdf` for the workflow diagram and five screen designs. The corresponding PNGs and editable SVGs sit beside this guide. The full proposal is in `ISA18_2_ALARM_MANAGEMENT_PLAN.md`, especially sections 4, 5, 7, 10 and 11. The examples use fictional plant data, dates, identities and procedures. The screens illustrate a proposed design.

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

An overdue badge is derived from the current milestone deadline. It never advances the issue. Blocked work keeps its owner, blocker, escalation contact and next review date. Use an independent reviewer wherever site policy requires one. A reviewer accepting a route does not replace maintenance authorization or management-of-change approval.

## Design acceptance scenarios

1. Open a report during a flood, then receive a higher-priority alarm. Confirm the list and sound continue, the new demand is visible and the draft still points to the original occurrence.
2. Simulate a lost receipt and retry. Confirm a single report exists and the live acknowledgement record is unchanged.
3. Acknowledge and normalize the original occurrence. Confirm AM-142 stays open. Close AM-142 while a new occurrence is active. Confirm that occurrence remains visible and independently actionable.
4. Switch users at handover, revoke access to a station and retry a stale action. Verify scope on details, counts, duplicates, evidence, notifications and exports. Preserve an audit record without disclosing inaccessible data.
5. Disconnect issue processing and run an expensive evidence query. Verify that live reads, audio and acknowledgement remain within their operating budgets. Restore service and reconcile unconfirmed submissions.
6. Attempt closure with an incomplete comparison or failed test. Require more evidence or return the issue. Verify that closing and reopening preserve the earlier review.
7. Introduce the issue UI against existing history before changing the runtime. Show unavailable revision, presentation and delivery data explicitly. Never manufacture missing evidence.
