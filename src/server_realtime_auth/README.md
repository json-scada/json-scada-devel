## Realtime HTTP/JSON Data Server (with user authentication/RBAC/JWT)

This Node.js/Express module serves JSON-SCADA realtime data, the Admin UI API
(`/Invoke`), and the GraphQL endpoint for the web-based interface.

It can also serve the HTML files from the `src/AdminUI/dist` folder.

The server reads `../../conf/json-scada.json` (override with `JS_CONFIG_FILE`)
and listens on `127.0.0.1:8080` by default. Set `JS_IP_BIND` and `JS_HTTP_PORT`
to change the bind address and port.

    cd src/server_realtime_auth
    npm install
    node index.js

It is possible to route access Grafana on "/grafana" path by adjusting the _JS_GRAFANA_SERVER_ environment variable.

It is recommended to apply a reverse proxy (Nginx) on top of this service to serve securely (https) to clients on external networks. For best scalability static files should be served directly via Nginx or Apache, and redirecting _/Invoke_ (API calls) to this service.

This module also provides user authentication and role-based access control (RBAC) using JWT tokens and optional LDAP authentication.

### Example Nginx config as a reverse proxy

    # data API
    location /Invoke/ {
        proxy_set_header   X-Forwarded-For $remote_addr;
        proxy_set_header   Host $http_host;
        proxy_pass         http://127.0.0.1:8080/Invoke/;
    }

    # Grafana server
    location /grafana/ {
        proxy_set_header   X-Forwarded-For $remote_addr;
        proxy_set_header   Host $http_host;
        proxy_pass         http://127.0.0.1:3000/;
    }

    # Supervisor web access, if desired
    location /supervisor/ {
        proxy_set_header   X-Forwarded-For $remote_addr;
        proxy_set_header   Host $http_host;
        proxy_pass         http://127.0.0.1:9000/;
    }

    # Static files
    location / {
        root /home/username/json-scada/src/AdminUI/dist;
    }

## Data Services API

Access point : /Invoke/

Inspired by the OPC-UA material below:

- https://prototyping.opcfoundation.org
- https://www.youtube.com/watch?v=fiuamY0DzLM
- https://reference.opcfoundation.org
- https://github.com/OPCFoundation/UA-.NETStandard/tree/demo/webapi/SampleApplications/Workshop/Reference

### Read Service

This service is used to read realtime values from the MongoDB server. It is necessary to specify the nodes (data points) to be read by the numeric \__id_ key or by the _tag_ string key.

Reference documentation https://reference.opcfoundation.org/Core/docs/Part4/5.10.2/.

Read Request: call the Post method for the /Invoke access point with the following JSON structure:

    {
        "ServiceId": 629,
        "Body": {
            "RequestHeader": {
            "Timestamp": "2020-09-17T12:40:47.373Z",
            "RequestHandle": 54027318,
            "TimeoutHint": 1500,
            "ReturnDiagnostics": 2,
            "AuthenticationToken": null
            },
            "MaxAge": 0,
            "TimestampsToReturn": 2,
            "NodesToRead": [
            {
                "NodeId": { "IdType": 0, "Id": 6620, "Namespace": 2 },
                "AttributeId": 13
            },
            {
                "NodeId": { "IdType": 1, "Id": "KAW2AL-27XCBR5231", "Namespace": 2 },
                "AttributeId": 13
            }
            ]
        }
    }

Response example:

    {
        "NamespaceUris": [
            "urn:opcf-apps-01:UA:Quickstarts:ReferenceServer",
            "http://opcfoundation.org/Quickstarts/ReferenceApplications",
            "http://opcfoundation.org/UA/Diagnostics"
        ],
        "ServerUris": [],
        "ServiceId": 632,
        "Body": {
            "ResponseHeader": {
            "RequestHandle": 54027318,
            "Timestamp": "2020-09-17T12:40:48.305Z",
            "ServiceDiagnostics": { "LocalizedText": 0 },
            "StringTable": [
                "Good",
                "The operation completed successfully.",
                "Query time: 12 ms"
            ],
            "ServiceResult": 0
            },
            "Results": [
            {
                "StatusCode": 0,
                "NodeId": { "IdType": 1, "Id": "KAW2BC1--RBLK", "Namespace": 2 },
                "Value": { "Type": 1, "Body": false, "Quality": 0 },
                "_Properties": {
                    "_id": 6620,
                    "valueString": "NORMAL",
                    "alarmed": true,
                    "annotation": "",
                    "origin": "supervised"
                },
                "SourceTimestamp": "2020-09-17T12:40:36.168Z"
            },
            {
                "StatusCode": 0,
                "NodeId": { "IdType": 1, "Id": "KAW2AL-27XCBR5231", "Namespace": 2 },
                "Value": { "Type": 1, "Body": true, "Quality": 0 },
                "_Properties": {
                    "_id": 3279,
                    "valueString": "ON",
                    "alarmed": false,
                    "annotation": "",
                    "origin": "supervised"
                },
                "SourceTimestamp": "2020-09-14T17:51:12.547Z"
            }
            ]
        }
    }

The non OPC-UA standard \__Properties_ object from the response has extended attributes for the point.

### Write Service

This service is used to send commands from the web UI to the server.

Reference documentation: https://reference.opcfoundation.org/Core/docs/Part4/5.10.4/.

Write Request: call the Post method for the /Invoke access point with the following JSON structure:

    {
        "ServiceId": 671,
        "Body": {
        "RequestHeader": {
            "Timestamp": "2020-09-17T13:35:30.186Z",
            "RequestHandle": 94046531,
            "TimeoutHint": 1500,
            "ReturnDiagnostics": 2,
            "AuthenticationToken": null
        },
        "NodesToWrite": [
            {
            "NodeId": { "IdType": 0, "Id": 64083, "Namespace": 2 },
            "AttributeId": 13,
            "Value": { "Type": 11, "Body": 1 }
            }
        ]
    }

Response:

    {
        "NamespaceUris": [
            "urn:opcf-apps-01:UA:Quickstarts:ReferenceServer",
            "http://opcfoundation.org/Quickstarts/ReferenceApplications",
            "http://opcfoundation.org/UA/Diagnostics"
        ],
        "ServerUris": [],
        "ServiceId": 674,
        "Body": {
            "ResponseHeader": {
            "RequestHandle": 94046531,
            "Timestamp": "2020-09-17T13:35:31.115Z",
            "ServiceDiagnostics": { "LocalizedText": 0 },
            "StringTable": [],
            "ServiceResult": 0
            },
        "Results": [0],
        "_CommandHandles": ["5f6366233fabf37f071097e9"]
        }
    }

Next, use read requests (with AttributeId: 12) to monitor command feedback, using the \__CommandHandles_ value.

    {
        "ServiceId": 629,
        "Body": {
        "RequestHeader": {
            "Timestamp": "2020-09-17T13:35:30.396Z",
            "RequestHandle": 78655446,
            "TimeoutHint": 1250,
            "ReturnDiagnostics": 2,
            "AuthenticationToken": null
        },
        "MaxAge": 0,
        "NodesToRead": [
            {
            "NodeId": { "IdType": 0, "Id": 64083, "Namespace": 2 },
            "AttributeId": 12,
            "ClientHandle": "5f6366233fabf37f071097e9"
            }
        ]
        }
    }

Response as defined in https://reference.opcfoundation.org/Core/docs/Part4/7.20.2/

    {
        "NamespaceUris": [
            "urn:opcf-apps-01:UA:Quickstarts:ReferenceServer",
            "http://opcfoundation.org/Quickstarts/ReferenceApplications",
            "http://opcfoundation.org/UA/Diagnostics"
        ],
        "ServerUris": [],
        "ServiceId": 809,
        "Body": {
            "ResponseHeader": {
            "RequestHandle": 78655446,
            "Timestamp": "2020-09-17T13:35:31.325Z",
            "ServiceDiagnostics": { "LocalizedText": 0 },
            "StringTable": [],
            "ServiceResult": 0
            },
            "MonitoredItems": [
            {
                "ClientHandle": "5f6366233fabf37f071097e9",
                "Value": { "Value": 1, "StatusCode": 2159149056 },
                "NodeId": {
                "IdType": 1,
                "Id": "KAW2TR2-0XCBR5206----K",
                "Namespace": 2
                }
            }
            ]
        }
    }

When the StatusCode for the command is 0 (Good) the command was acknowledged ok.

### Alarm List Service

`POST /Invoke/auth/listAlarms` (signed-in user, token cookie) answers the alarm list of the Alarms Viewer as `{ "error": false, "alarms": [], "limited": false }` (`limited` true when the row limit was reached). Body: `mode` (`"realtime"` or `"historical"`), `timeBegin`, `timeEnd` (ISO dates, historical), `group1` (station list), `priorityMax`, `text`, `unackedOnly`, `limit`, with the same meaning and limits as the GraphQL _alarms_ query. Each alarm carries the _alarmsData_ fields, `_id` as a string. Realtime results require a matching point key and tag in _realtimeData_. Historical results include occurrences for deleted tags.

To acknowledge one alarm, send the WriteRequest alarm acknowledgement (AckOneAlarm) of its point with `{ "_Properties": { "alarm_id": "<_id>" } }` as the written value properties; without `alarm_id` every unacknowledged alarm of the point is acknowledged. The point's _alarmed_ flag is cleared when it has no unacknowledged alarm left.

### Asynchronous alarm issues

The Docker image, the Linux installers and the Windows installer set `JS_ALARM_ISSUE_REPORTING`, `JS_ALARM_ISSUE_MANAGEMENT`, `JS_ALARM_REGISTER` and `JS_ALARM_PERFORMANCE` to `true`. To disable a feature, set its variable to `false` in the container or service environment and restart. Linux services read it from the launcher environment, Windows from `platform-windows\services\JSON_SCADA_server_realtime_auth.xml`. A server started directly without these variables keeps them off. Inspect `capabilities` and `rights` on `/Invoke/test/user` before showing controls.

- `JS_ALARM_ISSUE_REPORTING=true` enables reporting and receipt lookup.
- `JS_ALARM_ISSUE_MANAGEMENT=true` enables investigation, inbox and audit operations.
- `JS_ALARM_ISSUE_READ_ONLY=true` rejects all issue writes, including inbox confirmation. Leave the relevant feature switches on for reads.

Use a transaction-capable MongoDB replica set for writes. On first write each process ensures the five collection index sets exist and initializes the issue counter. Provide index creation privileges for this upgrade. Existing roles need explicit grants in AdminUI. The fresh admin seed includes them. The server reloads roles and station scope for each request. Reporters need `reportAlarmIssues`. Any of `triageAlarmIssues`, `investigateAlarmIssues`, `reviewAlarmIssues` or `auditAlarmIssues` permits scoped case reading. Live acknowledgement rights remain independent.

New issues receive short references such as `AM-142`. The sequence starts at `AM-1` and is shared across stations in one database. A station-filtered queue can therefore have gaps. Only a committed new case advances the counter. Retries and reports attached to an existing issue return its reference. Older references remain valid. Use `ref` for display and exact search and `issueId` for links and mutations.

Send authenticated POST requests with a JSON object to `/Invoke/auth/alarmIssues/<operation>`. Use lowercase 24-digit hexadecimal IDs and ISO timestamps with an explicit offset. Successful responses carry `error` set to false and a `result`. Service errors carry a string in both `error` and `code`. Handle 400 for invalid inputs or actions, 403 for denied access or read-only mode, 404 for disabled or inaccessible resources, 409 for stale versions or changed submissions, and 503 for overload, unavailable storage or missing transaction support.

| Operation | Request and result |
|---|---|
| report | Supply a stable `submissionKey` (up to 128 characters), `occurrenceId` from alarmsData, `category` (80), optional `note` (2000) and optional `begin`, `end` enclosing the occurrence. To attach to an open case in the same station, include `issueId` and `version` and have case read access. Returns `issueId`, `ref` and `receivedAt` after commit. Retry an uncertain result with identical inputs. Changed content under the same key yields `KEY_REUSED`. |
| receipt | Supply the original `submissionKey` to recover your receipt without case notes. |
| list | Optional exact filters are `group1`, `status`, `category`, `tag`, `ref`, `owner`, `reviewer`. Sort by `updatedAt` (default), `createdAt`, `dueAt` or `ref` using `sort`. Set `ascending` to true for ascending order. Returns items and scoped total. |
| candidates | Triage supplies `issueId` and optionally an exact `username` to find eligible owners and reviewers at that station. Returns up to 100 names and IDs. |
| get | Supply `issueId`. Both list and get include current version and allowed actions. |
| evidence, history | Supply `issueId` and optional `begin`, `end`. Returns items and total. Evidence describes individual occurrences. Check unfiltered coverage for missing snapshots. |
| notifications, readNotification | List your pending in-app items or supply `notificationId` to mark your own item read. Entries are committed with the transition. No external messages are sent. |
| health | Auditors see scoped pending and failed inbox counts and oldest pending notification age. Unrestricted auditors also see per-process version conflicts, incomplete evidence rejections and oldest in-flight report age in milliseconds. Process counters reset on restart. |

For the management queue, send `view` on `list` with one of `open`, `unassigned`, `mine`, `overdue`, `verifying` or `all`. The result includes scoped counts, query time and a `next` cursor. Return that object as `cursor` with unchanged filters. This mode always sorts newest update first with descending ID as tie-breaker. Use `openOnly` with station and tag for duplicate suggestions. AdminUI sends the session check's opaque `issueSession` in `X-Issue-Session` so a stale tab cannot apply its form after a user or station change.

Pages use `limit` (1–100, default 30) and `skip` (0–10000). Windows include the beginning and exclude the end, up to 366 days. Each process admits four issue requests concurrently and limits reads to two seconds of database execution. Back off on `BUSY`. Refresh the case after `CONFLICT` before deciding whether to resubmit.

#### Case changes

Include `issueId`, current integer `version` and a nonempty `reason` for every change. Use the first three operations directly. For the rest call `transition` with the indicated `action`.

| Operation or action | Actor and additional fields |
|---|---|
| assign | Triage supplies distinct eligible user IDs `owner` and `reviewer`, `dueAt` and `urgency`. A new case becomes assigned. Reassignment preserves later stages. |
| comment | Triage, owner or reviewer uses the reason as the comment. |
| link | Triage supplies an open `parentId` in the same station for a new or investigating duplicate. Both versions advance. Chains and cycles are rejected. |
| start | Assigned investigator provides `baseline` to begin investigation. |
| submit | Investigator supplies `finding`, `criteria` and `route` (maintenance, procedure, training or change) for review. |
| approve | Independent reviewer supplies `workRef` to authorize tracked work. This cannot release a configuration change. |
| complete | Supply `result`, `test`, a completed comparison interval (`begin`, `end`), optional `beforeEnd` at or before its start and `reviewAt` at or after its end. The server snapshots 24 bins per interval from retained occurrences for the original station, tag, point key and generation. Baseline duration equals the comparison duration. |
| return | Reviewer supplies `nextAction` from review or verification to resume investigation. |
| close | The independent reviewer supplies `resolution`. For `verified` disposition, provide separate `continuity`, `delivery` and `impairments` findings and attest `passed` and `coverageComplete` after the review date. A populated baseline, comparison and stored evidence are required. Choosing `administrative` records closure with both attestations false. |
| reopen | Triage supplies `newEvidence` and the assignment fields to resume investigation of a closed case. |

#### Release checks

The Phase D procedure in [the Release 1 section](../../docs/isa18-2/implementation.md#release-1) covers migration, rollback, mixed-version tests, a seeded alarm burst and browser measurements. The release candidate pairs this server with the AdminUI production build. Existing live alarm collection indexes and data processors remain in service.

#### Issue backup and restore

Keep these collections together outside project configuration import. Enable issue read-only mode across all writers and drain outstanding requests before starting a sequential dump. For each of `alarmIssueCounters`, `alarmIssues`, `alarmIssueReports`, `alarmIssueEvidence`, `alarmIssueHistory` and `alarmIssueNotifications`, run `mongodump --db <db> --collection <name> --out <directory>` with the appropriate connection options. Use one new protected directory per backup. Record counts and verify all dumps before restoring normal access.

Restore to a separate empty database with `mongorestore --nsFrom '<db>.*' --nsTo '<restoreDb>.*' <directory>`. Verify counts, indexes, report receipts, evidence counts and latest IDs, consecutive history versions through each case version, and inbox history references. Verify that the `AM` counter is at least the largest stored issue `number` before resuming writes. Preserve original user IDs and verify current station permissions before serving restored records. Test scoped reads with the service in read-only mode before enabling writes. Never replace live alarm or command collections during issue recovery.

### Alarm definition register

Set `JS_ALARM_REGISTER=true` and restart the authenticated server to enable the engineering register. Packaged deployments enable it as described under [asynchronous alarm issues](#asynchronous-alarm-issues). Without the variable it stays off, independently of the issue UI. The session capabilities `alarmRegister` and `registerEditing` distinguish access from write availability. `JS_ALARM_ISSUE_READ_ONLY=true` blocks both workflows. Legacy detection remains active in every state. No register operation changes a live tag, alarm, point disable or command.

Grant `editAlarmRegister` for authors, `approveAlarmRegister` for reviewers and `stageAlarmRegister` for staging. All three default false, including on the seeded admin role. Any of these rights or `auditAlarmIssues` allows scoped reads. An author cannot approve their proposal. Staging requires a third person. The same transaction requirements, session consistency check, four-request concurrency limit and response format as the issue API apply.

Use authenticated POST under `/Invoke/auth/alarmRegister/` with exact station `group1`. Every write except assessment handoff requires a nonempty `reason`. Refresh after a version or preview conflict. Supply the current `version` for mutations and `definitionId` for operations on existing definitions.

| Operation | Contract |
|---|---|
| policies | Return the station policy `version`, the ten newest entries before the optional `before` version, the current `approved` entry and the caller's `allowed` actions. |
| policy | Supply the station policy `version` and `action`. `submit` (author) appends a proposal with `policy` text and supersedes an undecided one. `approve` or `reject` (a reviewer who did not author it) decides the latest proposal using its stored text. Simultaneous writes on one version conflict. |
| preview | Read up to 20 positive point keys after the optional numeric `after` cursor. Use `next` for subsequent pages. Compare each configured analog limit or digital alarm state with the saved source. Removed conditions and deleted points remain visible. No writes. |
| import | Send the preview's `pointKey`, `condition`, `version` and `token`. The server repeats the comparison. Matching rows cannot be duplicated. New or changed rows become drafts. Unknown generation plus rename is treated as possible key reuse. A matching generation permits a rename. |
| get | Return the head, allowed operations, incomplete fields, approved, staged and effective snapshots and ten history entries. Use `before` for older versions or `compare` for a specific historical revision. |
| activationPreview | Read a scoped snapshot for a definition using `group1` and `definitionId`. Reports staged state, source drift, incomplete fields, current policy, writer compatibility and actor separation. It always reports `PRODUCTION_ACTIVATION_UNAVAILABLE` and cannot activate a condition. |
| save | Send the complete `content` object. An optional `philosophyVersion` must name an approved station policy version; its text replaces `content.philosophy`. Partial rationalization is allowed in a draft. Saving invalidates current approval and preserves the previous staged snapshot. |
| submit | Require the policy and revision reference, cause, consequence, operator response, positive available seconds, priority 0–9 and rationale, classification, routing, positive test interval in days, explicit suppression eligibility, origin issue reference, impact, functional test evidence and restoration plan. The issue must exist at the same station. An expiry timestamp denotes a temporary proposal and must be in the future. Blank means permanent. Open exceptions and source diagnostics block submission. |
| reject, approve, stage | An independent reviewer may reject even an incomplete draft. Approval requires a submitted proposal. Recheck source settings, expiry and issue binding at decision time. Submit, approve and stage also require the definition to reference the current approved station policy; a newer approved policy returns `CONFLICT` until the draft is saved against it. Staging references the approved snapshot without setting an effective version. |
| restore | Supply an earlier `restoreVersion`. Copy its source and rationalization into a new draft with a new history entry. Approval must be obtained again. |
| assess | Supply an ISO `begin` and exclusive `end`, and integer `briefSeconds` and `repeatSeconds` from 1 to 86400. Limit the completed interval to 366 days and 5,000 starts. Reduce the interval on `NARROW_WINDOW`. |
| handoff | Return the assessment parameters, version and digest. Enable issue management and reporting and grant both case read and reporting rights. A changed result conflicts. Identical requests for the same definition version, interval and parameters share one issue receipt. The transaction stores the finding and original occurrence evidence. |

Assessments use retained `alarmsData` matching station, point, tag, type, generation and analog range where applicable. Frequency divides starts by elapsed hours. Recurrence counts starts within the selected interval of the preceding start in the window. Fleeting occurrences have a known nonnegative duration within the brief threshold and returned before window end. Standing includes earlier occurrences still outstanding at the end. Unknown durations are counted separately. The issue handoff needs at least one start within the window. Retention gaps, missing generation identifiers and absent delivery records limit interpretation. No metric proves delivery or completeness.

Back up the four register collections with the six issue collections under the same write freeze. Preserve user identities, revision IDs and references during recovery. Disabling the register hides its routes and leaves records intact. This release has no runtime publisher or automatic expiry action.

### Read History Service Request

At most 1000 NodesToRead; each tag is read once, and at most 200000 values are returned in all (a repeated node counts again).

### Request Unique Attributes Value

## GraphQL API

Access point: /apollo

An Apollo GraphQL server providing functionality similar to the OPC-like /Invoke API, with a typed, introspectable schema. Authentication uses the same JWT token from the /Invoke/auth/signin service, sent either as the _x-access-token_ HTTP header or cookie. User rights (RBAC) are enforced exactly like in the /Invoke API: group1 (station) access restriction lists, command rights per station, and per-property write rights.

One request may have at most 50 top-level fields (aliases and fragments included) and ask for at most 500000 rows in all (the limits of its list fields add up); a query nested deeper than 10 levels is refused.

The schema is self-documenting: use introspection or point any GraphQL client (Apollo Sandbox, Insomnia, Postman, etc.) to the /apollo endpoint.

### Queries

- _**serverInfo**_ - Server name/version and database connectivity status.
- _**me**_ - Authenticated username and combined role rights.
- _**tags(filter, limit, skip, sortBy, sortDesc)**_ - Flexible realtime points query. Filter by tag list, point key list, group1/group2/group3, type, origin, alarmed, invalid, frozen, substituted and more; substring search on tag name and description; pagination and sorting.
- _**tagsCount(filter)**_ - Count of points matching a filter.
- _**tag(tag) / tagById(id)**_ - Single point lookup by tag name or numeric point key.
- _**groups1(limit, skip) / groups2(group1, limit, skip)**_ - Distinct station/bay names with point counts.
- _**activeAlarms(group1, group2, limit)**_ - Currently alarmed or out-of-normal points (like the persistentAlarms filter of the /Invoke API).
- _**alarms(mode, timeBegin, timeEnd, group1List, priorityMax, text, unackedOnly, limit)**_ - The alarm list (_alarmsData_, one entry per alarm occurrence). Mode REALTIME (default): the alarms not acknowledged or still active, newest first (default 5000). Mode HISTORICAL: every alarm raised from _timeBegin_ to _timeEnd_ (default the last 24 h), oldest first (default 10000, at most 100000). _text_ is a case-insensitive substring of tag, description, alarm text or station (at most 200 characters). Restricted to the user's stations.
- _**soeEvents(filter, limit, ascending)**_ - Sequence of Events query with time range, station list, priority and tag filters; optional per-tag aggregation with counts; optional filtering/sorting by source timestamp.
- _**historicalData(tags, timeBegin, timeEnd, limit)**_ - Historical values from the PostgreSQL/TimescaleDB historian, restricted to points the user can access; _limit_ is the maximum number of values per tag (at most 50000, 500000 in one answer).
- _**commandStatus(commandHandle)**_ - Track command acknowledgment (PENDING/ACK_OK/ACK_FAIL/CANCELLED). A user sees its own commands; other commands only for points in a station (group1) it can see, special "$$" commands of others only when not restricted to some stations, admins all (others answer null, as for an unknown handle; the same applies to the /Invoke/ command acknowledgement read).
- _**protocolDriverInstances(limit, skip) / protocolConnections(limit, skip)**_ - Protocol configuration (credentials and certificates are never exposed).
- _**users(limit, skip) / roles(limit, skip) / systemSettings / userActions(filter, limit, skip)**_ - Administrative queries (require admin rights). Configuration and group lists default to 20000 entries. _userActions_ is the audit trail of user commands and changes.

### Mutations

- _**issueCommand(tagOrId, value, valueString)**_ - Issue a command (control). Requires the _sendCommands_ right and permission for the point's group1 (station). Returns a _commandHandle_ to track acknowledgment via the _commandStatus_ query. Command tags beginning with "$$" are queued directly without a point lookup. Commands are logged to the SOE list and to the user actions audit trail.
- _**ackEvents(action, tag, eventId)**_ - Acknowledge or remove SOE events (ACK_ONE_EVENT, ACK_POINT_EVENTS, ACK_ALL_EVENTS, REMOVE_ONE_EVENT, REMOVE_POINT_EVENTS, REMOVE_ALL_EVENTS). Requires the _ackEvents_ right.
- _**ackAlarms(action, tagOrId)**_ - Acknowledge alarms or silence beep (ACK_ONE_ALARM: every unacknowledged alarm of the point, ACK_ALL_ALARMS, SILENCE_BEEP). Acknowledges the _alarmsData_ entries and clears the point's _alarmed_ summary flag. Requires the _ackAlarms_ right.
- _**updateTagProperties(tagOrId, properties)**_ - Update point annotation, notes, limits, alarm disabling, or substitute (manually enter) the value. Each property requires its respective user right (_enterAnnotations_, _enterNotes_, _enterLimits_, _disableAlarms_, _substituteValues_). Annotations are at most 2000 characters, notes 10000, the hysteresis is not below zero (the same rules apply to /Invoke/ property writes, where a refused write answers _BadTypeMismatch_ and changes nothing). Changes are audited and generate SOE events where applicable.

### Examples

Query realtime data (POST to /apollo with the x-access-token header/cookie):

    {
      tags(filter: { group1: "KAW2", type: "analog" }, limit: 100) {
        tag
        value
        valueString
        invalid
        alarmed
        timeTag
        description
        unit
      }
    }

Query events and history:

    {
      soeEvents(filter: { priorityLte: 3, timeBegin: "2026-07-18T00:00:00Z" }) {
        eventId
        tag
        eventText
        timeTagAtSource
        ack
      }
      historicalData(tags: ["KAW2KPR21------A"], timeBegin: "2026-07-18T00:00:00Z") {
        tag
        values { value invalid timeTag }
      }
    }

Issue a command and check its acknowledgment:

    mutation {
      issueCommand(tagOrId: "KAW2AL-21XCBR5238----KCmd", value: 1) {
        ok
        commandHandle
      }
    }

    {
      commandStatus(commandHandle: "68f0...") {
        status
        ackTimeTag
        cancelReason
      }
    }

Acknowledge alarms and update properties:

    mutation {
      ackAlarms(action: ACK_ALL_ALARMS) { ok matchedCount }
      updateTagProperties(
        tagOrId: "KAW2KPR21------A"
        properties: { annotation: "under maintenance", hiLimit: 90 }
      ) { ok }
    }

### Environment Variables

- _**JS_GRAPHQL_AP**_ [String] - Access point (path) where the GraphQL API is mounted. **Default="/apollo"**.

## File Services API

Access point : /getFile

This API can be used to retrieve files stored in MongoDB Gridfs. Files can be manipulated using the _mongofiles_ tool.

- https://docs.mongodb.com/database-tools/mongofiles/

The MQTT client driver can be used to subscribe and save files published to MQTT topics on a broker. In this case, the file name is the MQTT topic name.

Parameters:

- _**name**_ [String] - File name (for files saved by the MQTT driver, use the MQTT topic name). **Required parameter**
- _**bucket**_ [String] - Gridfs bucket name. Default is "fs". **Optional parameter**
- _**mime**_ [String] - Mime type for the HTTP header, accepted only for passive content (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/bmp`, `image/avif`, `video/*`, `audio/*`, `text/plain`, `text/csv`, `application/pdf`, `application/json`, `application/octet-stream`); otherwise, and when not specified, the type comes from the file extension. HTML, SVG, XML and script files are served with `Content-Security-Policy: sandbox` (they cannot use the session of this site). **Optional parameter**
- _**refresh**_ [Integer] - Time interval in seconds to reload page automatically (using the refresh HTTP header). **Optional parameter**

Examples:

    /getFile?name=topicRoot/subtopic/document.pdf&bucket=fs
    /getFile?name=cameras/camera1/image.jpg&mime=image/jpg&refresh=5

## User Authentication / Authorization (RBAC)

When enabled, the user roles (Role Based Access Control - RBAC) and rights are configured in the collections _roles_ and _users_ in the MongoDB database.

### _roles_ Collection Schema

- _**name**_ [String] - role name.
- _**isAdmin**_ [Boolean] - right to create, alter and delete users and roles.
- _**changePassword**_ [Boolean] - right to change its own password.
- _**sendCommands**_ [Boolean] - right to send commands (controls) via protocol.
- _**enterAnnotations**_ [Boolean] - right to create blocking annotations.
- _**enterNotes**_ [Boolean] - right to create documental annotations.
- _**enterManuals**_ [Boolean] - right to alter manual values.
- _**enterLimits**_ [Boolean] - right to set limits for analog points.
- _**substituteValues**_ [Boolean] - right to substitute supervised values.
- _**ackEvents**_ [Boolean] - right to acknowledge and eliminate events.
- _**ackAlarms**_ [Boolean] - right to acknowledge and eliminate alarms.
- _**disableAlarms**_ [Boolean] - right to disable/enable alarms for points.
- _**viewSecEvents**_ [Boolean] - right to open the Security Events viewer (`POST /Invoke/auth/listSecEvents`, the `secEvents` collection). Not implied by _isAdmin_.
- _**editDisplays**_ [Boolean] - right to list, open and save the SVG displays with the SVG Editor (`/Invoke/auth/listDisplays`, `openDisplay`, `saveDisplay`), only the displays of _displayList_ when it is not empty. Admins always have it.
- _**group1List**_ [Array of String] - right to access only a limited set of data (from a group1 list). An empty list means no restrictions on groups.
- _**displayList**_ [Array of String] - right to access only a limited set of displays. An empty list means no restrictions on displays.
- _**maxSessionDays**_ [Double] - time in days for the maximum session period (after this, the JWT access token expires).

To each user can be attributed a set of roles. Each right in each user role are combined to be the less restrictive (except for arrays). The combination is a logical OR for booleans, maximum value for numbers and union for arrays. When arrays are combined, an empty array can be combined with a non-empty list leaving to a more restrictive result.

### Environment Variables

- _**JS_IP_BIND**_ [String] - IP address for server to listen. Use "0.0.0.0" to listen on all interfaces. **Default="localhost" (local host only)**.
- _**JS_HTTP_PORT**_ [Integer] - HTTP Port for server listening. **Default=8080**.
- _**JS_GRAFANA_SERVER**_ [Integer] - HTTP URL to the Grafana server (for reverse proxy on /grafana). **Default="http://127.0.0.1:3000"**.
- _**JS_CONFIG_FILE**_ [String] - JSON SCADA config file name. **Default="../../conf/json-scada.json"**.
- _**JS_TRUSTED_PROXIES**_ [String] - Comma separated addresses of reverse proxies whose _X-Real-IP_ / _X-Forwarded-For_ headers are believed (client address for the sign-in throttling, the audit trail and the command originator). **Default="127.0.0.1,::1,::ffff:127.0.0.1"** (a proxy on this host). Exact addresses only (no ranges). A proxy on another host (or another container) must be listed, written as the server sees it (e.g. `::ffff:10.0.0.5` for an IPv4 peer on a dual-stack socket); otherwise every user appears to come from the proxy address and 5 failed sign-ins of anyone lock that user name for every client of the proxy. Never list an address that clients can connect from directly.
- _**JS_ALLOW_FRAMING**_ [Boolean] - Use "true" to let other sites show the pages of this server in frames. **Default="false"**: pages are sent with _X-Frame-Options: SAMEORIGIN_ (the proxied apps such as Grafana keep their own policy). All responses carry _X-Content-Type-Options: nosniff_ and _Referrer-Policy: same-origin_.
- _**JS_JWT_SECRET**_ [String] - Signing key for the JWT session tokens. Must be unique per installation and kept private: whoever knows it can forge a valid admin token. **When not set, a random secret is generated at each start (a warning is logged): sessions then end when the server restarts. The value in ./app/config/auth.config.js is public (it is in the repository) and is never used for signing.** The docker demo generates one in demo-docker/.env (see demo-docker/generate-env.sh), the Windows services get one from platform-windows/create_services.bat and the supervisor setup from platform-ubuntu/start_server_realtime_auth.sh.
- _**JS_SERVER_REALTIME_AUTH_READ_FROM_SECONDARY**_ [String] - Use "TRUE" to change the preferred read to a secondary MongoDB server. By default all read operations are directed to the primary server.

#### Access control notes

- The session token only identifies the user. Rights are read from the database (cached for 10 seconds, immediately refreshed after a change of users or roles made through this server, and always fresh for commands and admin routes): a deleted user is refused and a role change applies without waiting for the token to expire. A sign-out revokes the token (also a kept copy, see the _revokedTokens_ collection) and a password change or a new user name ends all the other sessions of the user. Except for the strict alarm checks below, while the database is unavailable, recently cached rights are still used (up to 1 minute for commands and admin routes, 10 minutes otherwise), then requests are answered as unavailable; sign-outs made meanwhile are stored when the database is back. Sessions last the largest _maxSessionDays_ of the user's roles, at least one hour; LDAP users at most the configured LDAP session limit (the directory is consulted only at sign-in).
- Passwords set through this server (user creation/update, password change) need at least 8 characters. Hashes made with a lower bcrypt cost by older versions are upgraded at the next successful sign-in.
- No change through this server can leave the installation without a user holding an _isAdmin_ role (role update, role removal from a user, user deletion), and the `admin` user can be neither renamed nor deleted.
- The client cookie _json-scada-user_ carries the user's flags and _displayList_; when the list would not fit in a cookie it is left out (`rights.displayListTruncated: true`) and clients read it from `GET /Invoke/auth/userDisplays` (`{ "displayList": [] }`, an empty list means all displays).
- Tag names may not begin with a number (or a signed number): `createTag`/`updateTag` refuse them, because a point id that is a number or a digit string is read as a point key.
- The audit trail (_userActions_) never stores secrets: any field named like a password, passphrase, secret, token, credential or api key is replaced by `***`. Display saves are audited with name and size only, sign-outs only for a valid session.
- While MongoDB is unavailable, users whose rights are cached keep working; others get HTTP 503 with `unavailable: true` (the AdminUI keeps the session) or the OPC status _BadServerNotConnected_.
- Sign-in is throttled: 5 failed attempts of the same client address for the same user name lock that pair for 15 minutes, and 30 failed attempts of one client address (any user names) lock that address for 15 minutes (kept in memory). At most 8 password checks run at once, 2 per client address; more simultaneous sign-ins get HTTP 503 (try again).
- A local user (not created by LDAP) is checked against its stored password only, also when LDAP is enabled: its password is never sent to the directory, and an LDAP login can never take over a local account of the same name (it is refused). An LDAP user is checked by the directory only: a password stored for it is never accepted. Failures are audited as _signinFailed_ user actions and the answer does not tell whether the user exists. The client address is the connection's, unless the connection comes from a trusted proxy (_JS_TRUSTED_PROXIES_), whose _X-Real-IP_ / _X-Forwarded-For_ is then used.
- Users restricted to some stations (_group1List_) only get the rows of their points from _/queryJSON_, and the displays of their _displayList_ from _/svg_. Special `$$` commands need `$$` in _group1CommandList_ when the user is restricted by _group1List_ or _group1CommandList_.
- Commands (`/Invoke/` and GraphQL) are accepted only for points with origin `command`, in a station the user may command (its _group1CommandList_, or else its _group1List_; both when both are given), and never while the command point or its supervised point (_supervisedOfCommand_) is blocked by the operator (_commandBlocked_ true or a non-empty blocking _annotation_). A numeric command must carry a finite number. Command points, user rights, revoked tokens and token versions are always read from the MongoDB primary, also with _JS_SERVER_REALTIME_AUTH_READ_FROM_SECONDARY_.
- Uploads (project import, CIM-EMS model packages) are written to temporary files in the system temp folder (`json-scada-uploads`), not kept in memory, and removed when the request ends. A project import is refused when its _users.json_/_roles.json_ are missing or no user in it holds an admin role (the import replaces all users and roles).
- A user may have at most 20 CIM-EMS requests waiting for the driver (HTTP 429 beyond).
- Errors of admin routes are answered as short texts (invalid field, duplicate value, file error); the details go to the log. Log lines never start with request data: line breaks in a message continue on an indented line.
- GraphQL (_/apollo_): the token is checked before the body is read, queries nested deeper than 10 levels are refused (schema introspection, `__schema`/`__type`, has a limit of 30 of its own), and the protocol connection and driver instance queries are for admin users.
- The Node-RED editor (_/nodered_), n8n (_/n8n_), the log viewers (_/log-io_, _/supervisor_) and their websocket channels are for admin users only. The session token (_x-access-token_ cookie or header) is removed from every request forwarded to a proxied app (Grafana, Metabase, Node-RED, n8n, log viewers); they identify the user by _X-WebAuth-User_.
- The custom developments (_/custom-developments_) are for signed-in users; without a session the browser is sent to _/login_.
- The session cookies are _SameSite=Lax_ (and _Secure_ when the request came over https, also behind a proxy sending _X-Forwarded-Proto_, as the HTTPS nginx templates do: `proxy_set_header X-Forwarded-Proto $scheme;`). Creating, updating and deleting tags, connections and driver instances accept only POST.
- Request bodies are limited to 2 MB, except for the project import, CIM-EMS model upload/requests and display save routes (100 MB, token checked before the body is read).

#### LDAP Authentication Configuration

Open **Admin → System → LDAP / AD** with a local administrator account.

1. Enter the LDAPS URL, bind DN and password of a read-only search account, and the user search base. Leave both bind fields empty for anonymous search. The LDAP and AD buttons set the username attribute and filter to use `uid` or `sAMAccountName`.
2. Choose an existing default role. Map group DNs to additional roles as needed. Group names are matched case-insensitively against `memberOf`. If the directory returns no memberships, the server searches the group base (the user base when empty) for `member` or `uniqueMember`.
3. Use **Test connection** before enabling sign-in. Leave both test fields empty to check the service bind and search base. Enter a directory username and password to check the user search, password and resulting roles. Tests work while disabled and never save settings, synchronize users or start a session.
4. Enable LDAP sign-in and **Save**. Changes apply on the next directory sign-in across nodes without a restart. Disabling LDAP leaves existing sessions valid until they end. Keep a local administrator account available.

The saved `systemSettings` document with key `ldap` overrides the corresponding startup settings. Without that document, the following environment variables take precedence over `app/config/auth.config.js`. Advanced TLS settings such as CA and client certificates remain on the server.

A blank password keeps the current bind password for the same URL, bind DN and certificate verification setting. Clear both bind fields to remove it. An inherited startup password stays in the deployment configuration. A password entered and saved here is stored in MongoDB in recoverable form. Restrict access to the database and backups. The UI never receives the stored password.

Notes on how the login name is used:

- The value substituted for `{{username}}` is escaped per RFC 4515 before it is placed in the search filter, and per RFC 4514 when it is used to build a DN, so a login name cannot alter the shape of the filter or of the DN. Every occurrence of the placeholder is replaced, so filters naming it more than once work as written.
- A login attempt with an empty password is rejected before any bind is issued. A simple bind carrying a zero-length password is an *unauthenticated* bind (RFC 4513 5.1.2) that many servers answer with success, which would otherwise let any existing account in without a password.
- A search filter that matches more than one entry is rejected instead of authenticating the first match, so an ambiguous filter cannot be used to log in as another user.
- Prefer an `ldaps://` URL. With a plain `ldap://` URL, credentials cross the network unprotected and the TLS options below are not applied.

- _**JS_LDAP_ENABLED**_ [Boolean] - Use "true" to enable LDAP authentication. **Default="false"**.
- _**JS_LDAP_URL**_ [String] - LDAP server URL. **E.g."ldap://localhost:389"**.
- _**JS_LDAP_BIND_DN**_ [String] - LDAP bind DN. **E.g."cn=read-only-admin,dc=example,dc=com"**.
- _**JS_LDAP_BIND_CREDENTIALS**_ [String] - LDAP bind password. **E.g."secret"**.
- _**JS_LDAP_SEARCH_BASE**_ [String] - LDAP search base for users. **E.g."dc=example,dc=com"**.
- _**JS_LDAP_SEARCH_FILTER**_ [String] - LDAP search filter. **E.g."(uid={{username}})" or "(|(sAMAccountName={{username}})(cn={{username}}))"**.
- _**JS_LDAP_ATTRIBUTES_USERNAME**_ [String] - LDAP attribute for username. **E.g."uid" or "sAMAccountName"**.
- _**JS_LDAP_ATTRIBUTES_EMAIL**_ [String] - LDAP attribute for email. **E.g."mail"**.
- _**JS_LDAP_ATTRIBUTES_DISPLAYNAME**_ [String] - LDAP attribute for display name. **E.g."cn"**.
- _**JS_LDAP_GROUP_SEARCH_BASE**_ [String] - LDAP group search base. **E.g."ou=JSON-SCADA,dc=ad,dc=gpfs,dc=net"**.
- _**JS_LDAP_GROUP_MAPPING**_ [String] - LDAP group mapping as a JSON object. **E.g.'{"ou=mathematicians,dc=example,dc=com":"admin","ou=scientists,dc=example,dc=com":"user"}'**.
- _**JS_LDAP_TLS_REJECT_UNAUTHORIZED**_ [Boolean] - LDAP TLS reject unauthorized. **Default="true"**.
- _**JS_LDAP_TLS_CA**_ [String] - LDAP TLS CA file location. **E.g."/etc/ssl/certs/ca-certificates.crt"**.
- _**JS_LDAP_TLS_CERT**_ [String] - LDAP TLS cert  file location. **E.g."/etc/ssl/certs/client-cert.pem"**.
- _**JS_LDAP_TLS_KEY**_ [String] - LDAP TLS key file location. **E.g."/etc/ssl/private/client-key.pem"**.
- _**JS_LDAP_TLS_PASSPHRASE**_ [String] - LDAP TLS passphrase. **E.g."secret"**.
- _**JS_LDAP_TLS_PFX**_ [String] - LDAP TLS PFX file location. **E.g."/etc/ssl/certs/client.pfx"**.
- _**JS_LDAP_TLS_CRL**_ [String] - LDAP TLS CRL file location. **E.g."/etc/ssl/certs/crl.pem"**.
- _**JS_LDAP_TLS_CIPHERS**_ [String] - LDAP TLS ciphers. **E.g."TLS_AES_128_GCM_SHA256"**.
- _**JS_LDAP_TLS_SECURE_PROTOCOL**_ [String] - LDAP TLS secure protocol. **E.g."TLSv1_2_method"**.
- _**JS_LDAP_TLS_MIN_VERSION**_ [String] - LDAP TLS min version. **E.g."TLSv1.2"**.
- _**JS_LDAP_TLS_MAX_VERSION**_ [String] - LDAP TLS max version. **E.g."TLSv1.3"**.
- _**JS_LDAP_MAX_SESSION_HOURS**_ [Number] - Longest session of an LDAP user, in hours. The directory is consulted only at sign-in, so a disabled account or a changed group keeps working until its session ends. **Default=12**.

#### PostgreSQL Historian Environment Variables

For connection to the PostgreSQL historian, it is possible to use the standard _Libpq_ environment variables.

- https://www.postgresql.org/docs/current/libpq-envars.html

- _**JS_PG_CONNECT_TIMEOUT_MS**_ [Integer] - Time limit to open a historian connection. **Default=5000**.
- _**JS_PG_STATEMENT_TIMEOUT_MS**_ [Integer] - Time limit of a historian query (the client gives up 5 s later). **Default=30000**.

### Command line arguments

This server takes no command line arguments. User authentication/authorization is always enforced.

## Tool to create users and change password via command line

Use this tool to create new users or change passwords using the command line.

Usage:

    node updateUser.js username password [email] [config file name]

Username and password arguments are mandatory, email and config file are optional.

If the user is not found in the database it will be created a new user. This new user will not be able to login until an administrator assign him some role.

## Managed acknowledgement laboratory

Use only the disposable replica set from `node --test alarm-regression.js`. The server registers the laboratory routes and schema only with `NODE_ENV=test`, `JS_IP_BIND=127.0.0.1` and `JS_ALARM_MANAGED_TEST=true`. Operations require the database name `alarm_test`. There is no live importer, live audio action or change of processor ownership. Stop the test server and discard the fixture to reset it.

Use the same authenticated session for these POST requests under `/Invoke/auth/managedAlarms/` or their GraphQL equivalents.

| POST | GraphQL | Contract |
| --- | --- | --- |
| `list` | `managedAlarms` | Send an empty object. Returns up to 100 active or unacknowledged rows in station scope, newest first. Check `limited` before interpreting the result. |
| `audio` | — | Send an empty object. Read only the station-scoped audio projection with current session rights. No control reconciliation, row refresh or acknowledgement. At most two of the four concurrent managed requests can be audio polls. |
| `overview` | — | Send an empty object. Adds `summary` (active-unacknowledged, active-acknowledged and returned-unacknowledged counts per position and priority, counted before the row limit) and `asOf`. Rows sort unacknowledged first, then by priority. Includes a position audio projection on open, refresh and after confirmed actions. |
| `configuration` | — | Supply a numeric `point`. Returns the ownership epoch, changed field names in `drift`, `quarantined` and the private effective revision list. |
| `activate` | — | Supply `point`, `epoch`, `definitionId`, approved `version`, expected `previous` version (null for first release) and `reason`. Returns a sequenced test receipt. |
| `control` | — | Supply one `id`, `version`, `epoch`, `action` and the action fields below. Returns the revised control. Refresh on a conflict before making another decision. |
| `silence` | — | Send the exact `route` and `generation` from the audio projection. Requires `ackAlarms` and current station access. Returns a receipt for that generation. A stale selection requires a refresh. |
| `prepare` | `prepareManagedAck` | Send `targets` with 1–100 distinct reviewed occurrences, each carrying `id`, `version` and `epoch`. The ID contains the definition ObjectId, point generation and qualifying sequence separated by slashes. Returns `snapshot`, `count` and `expiresAt`. |
| `ack` | `ackManagedAlarms` | Within 30 seconds send the returned `snapshot`. The receipt contains the snapshot, count and commit action time `at`. Retry an uncertain result with the same snapshot and login. |

Preparation, acknowledgement and silence require current `ackAlarms` and station access. Re-read and review after expiry, an ownership change or a version conflict. Never substitute a point-wide legacy action. The server checks expiry independently of TTL cleanup. A majority transaction advances one sequence per selected point, acknowledges the exact versions, consumes the snapshot and stores a receipt. Concurrent confirmations return one result. The service limits concurrent operations to four and returns `BUSY` when saturated.

With the laboratory enabled, the session capability `managedAlarmTest` shows **Managed alarms · Test** in realtime Alarms Viewer mode only. The alarm snapshot remains manual. Only explicit browser monitoring polls the separate audio endpoint. The [workstation monitor](../alarm_beep/README.md#position-audio-laboratory) uses that same endpoint independently. F8 and other viewer shortcuts are inactive while it is open. Users without `ackAlarms` see counts and response guidance without selection controls.

The optional `managedAlarmAudio` fixture supplies one route per station and position with an immutable ID, a positive revision and one output (`browser` or `speaker`). The test copy of point −1 supplies the active station list and `audioGenerations` with one station, monotonic generation and tone per active station. The actual processors lack these generation IDs. A missing or ambiguous input shows an audio warning. Limits are 64 scoped routes and 4,096 unacknowledged occurrences. Exceeding a limit disables the projection instead of silently truncating it.

The coordinator reads all outstanding managed rows for each route, including returned rows. Priority zero selects the critical tone. Managed identity includes the occurrence, epoch, priority and `audioGeneration` (default 1). Increment the generation on each reannunciation. The strongest unsilenced tone wins. Silence stores only the demand keys reviewed at that position and a login-bound receipt. Removing one demand cannot replay another silenced demand. A new arrival has a different key. Never recycle a route ID or a source generation.

#### Test configuration and release

Use a fixed enrollment in the disposable database. The fixture stores a reviewed point `baseline`, generation, epoch and `deployers` user IDs in `managedAlarmOwners`. After staging, the fixture supplies `ready` per definition using the service's SHA-256 digest of the stored BSON approval and enrolled point identity, epoch and baseline. This simulates a readiness decision. Requests cannot set readiness, policy, content or permissions.

1. An editor, approver or stager with current station access requests `configuration`. Compare identity, source addressing, acquisition settings, conversions, limits and alarm settings. Ignore changing values and alarm state summaries. A missing or moved key reports only `missing`. A changed or missing pinned approval reports `revision`. Each observed change in drift status adds a sequenced action. Investigate, correct the source and inspect again to clear quarantine.
2. Submit and approve through the register, then stage with an independent account. A listed deployer with `stageAlarmRegister` may request `activate` when the register is enabled and writable. The deployer may also stage but must be independent of the authors and approver. Recheck the current station philosophy, unexpired evidence, staged head and snapshots, live baseline, ownership epoch, expected prior release and readiness. A retry of the same current release by the same actor returns its receipt. The private pointer and audit action commit together. Neither issue closure nor staging moves a pointer.
3. Use the authenticated tag, property and GraphQL APIs to verify refusals. The server blocks reserved point creation, update and deletion. Alarm limits and disabling are protected through both property APIs, including CLI and MCP callers. Notes remain available with the normal right. While any owner exists the lab blocks project imports, confirmed pruning and connection deletion. Set the same test flags on the Excel bridge to reject an entire mixed sheet before writes.

Automatic creation and direct database maintenance can change the test source. They cannot supply an effective revision through the point document. The next inspection reports drift and activation always rechecks the source. No background scanner, driver hook, production validator or ownership transfer runs. Keep direct access to the private ledger restricted to trusted fixture setup. These checks assume stable enrollment and do not fence concurrent external database writers. Run `MANAGED_CLI=1 MANAGED_MCP=1 node --test --test-name-pattern='managed configuration' alarm-regression.js` after building MCP and installing the Excel bridge dependencies. The CLI test generates the actual set-tag operation and sends it through the authenticated test client.

#### Test restrictions and shift handover

The test importer owns `managedAlarmControls`. Each binding uses the definition ObjectId string as its key and pins the station, position, point, generation, revision and epoch. A trusted, approved policy supplies eligibility, actor ID lists and time limits. Operators must be listed and have current `ackAlarms`. Maintenance access uses the separate maintainer list. All actions require current station access. Neither alarm acknowledgement nor issue rights alone authorize a restriction.

| Action | Required fields and behavior |
| --- | --- |
| `shelve` | `reason`, integer `minutes`. Respect the smaller of the single limit and remaining budget. Charge the requested duration to the binding even if ended early. No extension in place. |
| `unshelve` | `reason`. Removes the shelf only. |
| `service` | `reason`, `minutes` until review, `workRef`, `risk`, `alternative` monitoring and `coordination` with operations. The initiating maintainer is responsible. |
| `test` | Boolean `passed` and nonempty `evidence`. A failed test blocks return. |
| `restore` | `reason`. An authorized operator other than the tester must explicitly return the definition to service after a passing test. |
| `handover`, `accept` | The outgoing operator records `reason`. A different authorized operator accepts the current version. Changes invalidate prior acceptance. |

A single approved versioned equality rule can suppress new qualification in the configured mode. The trusted signal must match the source, remain stable long enough, have good quality and be within the configured age. Missing, future, stale, conflicting or oscillating evidence withdraws automatic suppression. The operator API cannot supply rules or samples.

The fixture stages one `pending` qualification and a matching timestamped `sample` per definition. Process each observation before replacing it. List, overview, silence and control requests evaluate server time and reconcile private state in a transaction. The next reconciliation following an outage expires shelves and flags overdue maintenance. Overdue work persists until explicit restoration. Changes advance the owner sequence and control version and append events to `managedAlarmActions`. Only a fresh active sample with no remaining restriction can publish the pending occurrence. A cleared sample is recorded without a new demand. Existing presented occurrences retain their acknowledgement obligations. Uncertain detection remains pending. The lab accepts at most 100 scoped bindings. An independent test worker can also reconcile deadlines. External notification delivery remains unavailable.

The fixture supplies `managedAlarmOwners` and `managedAlarmOccurrences`. The service also uses `managedAlarmSnapshots` and `managedAlarmActions`. These collections belong only to the laboratory. The issue workflow, shadow journal, processor state and audio remain independent.

#### Deadline inspection and independent reconciliation

Set `JS_ALARM_DEADLINE_URI` to a replica-set URI containing the selected database name. Keep credentials out of arguments. For read-only inspection run `node alarm-deadlines.js --inspect <database> <point> <station> <generation> <epoch>` with a read-only account. The command checks the primary, engine owner and corresponding point marker before examining up to 100 bindings in one snapshot. It requires no cutover plan. Unenrolled points return `STALE_OWNER`. Never create an owner or marker to make this check pass.

The output counts stored shelves, out-of-service records and suppressed modes independently. Expirations, overdue reviews, mode changes and uncertain inputs describe what needs attention now. A pending release can be an active presentation or an inactive clearance. The command reports no work references, names or samples. Exit 2 indicates blockers including unqualified writers. Exit 1 indicates a refused or failed inspection. The same control checks appear in the ownership preview when its manifest and plan pass validation.

Only the automated test runner can execute `--once` or `--watch` on the direct loopback `alarm_test` replica. The worker scans binding IDs in batches of 32 and waits one second between completed passes. Each pass reports checked, changed and refused counts. A single pass exits 2 on refusals. Watch mode accepts SIGINT or SIGTERM. Database errors stop the process. Restarting rechecks stored deadlines. There is no startup hook in the server or either data processor.

One snapshot transaction per binding commits the owner sequence, control version, audit events and any publication together with majority acknowledgement. A malformed deadline, ownership change, configuration drift or transfer barrier prevents that binding from changing. Other bindings can progress. Overdue maintenance records an event and stays in force until tested and explicitly restored. A stale mode sample withdraws automatic suppression. A stale qualification sample still prevents publication.

Run `node --test --test-name-pattern='independent deadlines|managed impairment|production ownership preflight' alarm-regression.js` with Docker available to verify inspection, concurrent workers, restart, expiry without a viewer, release and unchanged live collections.


In the legacy API, an explicit `_Properties.alarm_id` must be a 24-digit hexadecimal ObjectId paired with `AckOneAlarm`, optionally combined with `SilenceBeep`. An invalid or unavailable occurrence fails before silence or point reset. Omit the ID only for an intentional point-wide or other legacy action.

## Alarm reporting worker

Run `node alarm-report.js` as a separate job. It has two storage options.

| Reporting store | Configuration | Use |
|---|---|---|
| `alarm_reporting` database on the JSON-SCADA MongoDB | Leave `JS_ALARM_REPORT_URI` unset. The job uses the connection and TLS settings of `conf/json-scada.json`, or of the file named by `JS_CONFIG_FILE`. | Default. Suitable for small systems and evaluation. |
| Separate MongoDB replica set | Set `JS_ALARM_REPORT_URI` to its URI selecting `alarm_reporting`. Provision separate compute and storage from telemetry. | Recommended. Keeps reporting reads, writes and calculations off the server used by the data processors. |

This job uses a pool of two connections. It starts no listener and the realtime server never starts it. There is no installed scheduler.

Give the job read access to `reportSource` and `reportEvents`, and read/write access to `reportCheckpoints`, `reportFacts` and `reportBuckets` in this database only. Keep reporting evidence private. Only the separate performance API exposes scoped results to users.

### Live reporting exporter

Run `node alarm-export.js routes.json`. The exporter is opt-in and independent of the operators, the reporting worker and both processors. It follows new commits continuously. Run `node alarm-report.js` separately to drain the resulting journal, then run the calculation for each required window. Installing the server starts none of these jobs.

Set both URIs in steps 1 and 2 for the recommended separate deployment, and run the exporter on a separate host. Leave both unset to use the shared store: the exporter then reads the change stream of the JSON-SCADA primary named in `conf/json-scada.json` and writes `alarm_reporting` on the same replica set. Setting only one URI fails with `USAGE`. Shared mode adds a change stream and majority transactions to the server the data processors use. Prefer the separate deployment where processor latency matters.

1. Separate deployment: set `JS_ALARM_EXPORT_URI` to one dedicated, non-voting, priority-zero secondary and explicitly name the telemetry database. Grant database change stream and find access and the cluster `replSetGetConfig` privilege. Give this account no writes. The direct connection uses secondary reads and verifies membership and the majority boundary before enrollment. Keep this member dedicated throughout capture. The exporter rechecks identity and membership every ten seconds.
2. Separate deployment: set `JS_ALARM_REPORT_URI` to a separate writable replica set with a different set name and the database `alarm_reporting`. Give the exporter read and insert access to `reportEvents`, read, insert and update access to `reportSource`, and read access to `reportCheckpoints`. Start with an empty journal. Keep both URIs outside the manifest.
3. Approve the station routes and save the following example as `routes.json`. Only map a legacy station when every new alarm list entry constitutes a committed demand at each listed position. Omit stations where this assumption is false.

```json
{
  "stream": "north-v1",
  "legacy": [
    { "group1": "N01", "position": "north" }
  ],
  "managed": [],
  "evidence": false
}
```

- The first start captures changes strictly after the source member's initial majority timestamp. There is no historical scan. Record missing carry-in as unknown. Each `alarmsData` insert yields a qualification at `timeTag` and a generation-one presentation per configured route at the database operation wall time. An inactive insert represents a momentary event. Occurrence IDs use `legacy/` plus the ObjectId. Definition IDs use `legacy/pointKey/alarmRange` with zero for a missing range. Change streams require stable point identities and routes. Update lookups supply identity only. The update delta supplies the return and acknowledgement timestamps. Retention deletes create no events.
- For managed laboratory capture, add a binding such as `{"group1":"N01","position":"north","definition":"sensor","revision":3,"point":41,"generation":1}` to `managed`. The exporter reads `managedAlarmOccurrences` and immutable `managedAlarmActions` control records. The occurrence insert supplies the presentation at `presentedAt` or the database operation wall time. A control record can repeat the same qualification. The worker deduplicates it. Silence and repeated publication do not create new demands. This does not enable managed writers in production.
- Enable `evidence` only for an independently trusted, insert-only `alarmReportEvidence` collection in the source database. All positions in that collection are in scope. Supply explicit `coverage`, `gap` and `delivery` records using the committed input contract below, without journal offsets. The exporter never infers staffing or browser success from acknowledgements, audio or polling. Without evidence, coverage and delivery remain unknown.
- The manifest accepts at most 256 routes. Keep the stream, route array order, source replica identity and database fixed. Use a new reporting store and stream for a changed binding. A batch reads up to 32 changes and refuses more than 1,024 output events. One majority transaction inserts consecutive events and replaces the watermark, resume token and writer fence. A competing writer with an obsolete fence stops. Empty batches periodically persist progress to avoid losing quiet intervals to oplog rollover.
- Stop with SIGTERM. Restart with the same manifest after a transient failure. A missing update lookup, invalid route revision, collection replacement, lost history, inconsistent journal boundary or transaction failure stops capture. Preserve the last committed token. Investigate and restore a consistent journal and watermark together before resuming. When continuity is irrecoverable, enroll a new stream and document the uncovered interval. Never reset an existing offset or infer zero activity across a gap.

Run `node --test --test-name-pattern='live reporting exporter|shared reporting store' alarm-regression.js` with Docker host networking available. The first test creates a disposable source replica pair and an independent reporting replica. The second runs the schema tool, exporter, worker, calculation and API against one replica set without URIs.

### Committed input

A trusted exporter supplies an immutable stream. Insert `reportEvents` with consecutive positive integer `_id` values starting at 1. Each document carries the same nonempty `stream` identifier. The single `reportSource` record with `_id` equal to `committed` carries that identifier and the integer `through` offset. Publish the contiguous prefix with majority durability. Never advance the watermark past an uncommitted input. Never rewrite published records or recycle offsets.

Use BSON dates in UTC for `at` and `end`. Each event supplies `group1` and `at`. Use stable identifiers of up to 256 characters. The exporter must distinguish actual demands from browser refreshes, reminders, test events and raw changes.

| Kind | Additional fields | Counting rule |
| --- | --- | --- |
| `occurrence` | `occurrence`, optional `definition` and Boolean `momentary` | One globally unique qualification, independent of route count. |
| `return` | `occurrence` | One return per qualification. |
| `ack` | Presentation identity | Retain acknowledgement times separately from operator response evidence. |
| `coverage` | `position`, exclusive `end`, Boolean `staffed` | Declare known observation and staffing intervals. |
| `presentation` | `occurrence`, `position`, positive integer `generation` | One committed demand per station, position, occurrence and presentation generation. Retain the original presentation time on retry. |
| `delivery` | Presentation identity plus `session`, `attempt`, Boolean `success` | One result per session and attempt. A new attempt needs a new identity. Preserve failures after a subsequent success. |
| `suppression` | `position`, `definition`, `change`, `reason`, optional `occurrence` | Count each distinct change at that position. This counts events, not elapsed exposure. |
| `gap` | `position`, exclusive `end` after `at` | Retain the entire missing range. Absence of a bucket does not establish zero workload or complete coverage. |

The `controlEvents` adapter accepts a committed H4 control action with its historical route and revision. It translates a held qualification, first presentation and restriction changes. It never treats a repeated publication, acknowledgement or silence as another demand. The fixture has no delivery receipt feed. Delivery tests use explicit synthetic evidence.

### Recovery and interpretation

Each invocation fixes its input watermark, processes at most 100 batches of 32 records and prints the version, stream, checkpoint offset, target watermark and remaining count. Run again for the next prefix. A majority transaction commits each batch with its checkpoint. Missing offsets, mismatched streams, regressing watermarks and conflicting duplicates stop the job. Preserve the last successful checkpoint and investigate the source before resuming. To rebuild, replay the same immutable input into an empty reporting database on a separate replica set and compare results before switching consumers.

Version `presentation-v1` stores normalized evidence and first-success markers in `reportFacts`. UTC ten-minute buckets start at `begin`. Station occurrence counts use a null position. Attempt counts use delivery time. The first success credits the original presentation interval once, even if imported before the presentation or in a later interval. Missing success evidence is unknown delivery. Late inputs can correct any retained interval. A bucket's `offset` records its last change. Read the checkpoint for overall progress and consult gap facts before interpreting coverage.

Run `node --test --test-name-pattern='reporting replays|managed impairment' alarm-regression.js` with Docker available. The tests exercise the standalone job, interrupted batches, concurrent replay, two browser sessions, the repeated local hour at daylight-saving fallback and actual H4 fixture records.

### Versioned performance calculations

After draining the journal, run `node alarm-report.js --calculate request.json` with the same dedicated reporting URI. Grant the job read and upsert access to `reportCalculations`. The calculation reads one station and operating position from the immutable facts through the saved checkpoint. It does not advance the checkpoint. The command prints the saved ID, formula version and source watermark. The complete result stays in the reporting database for use by the scoped performance API.

A request can override any of the following laboratory defaults. These values are examples requiring local review.

```json
{
  "group1": "N01",
  "position": "N01-desk",
  "begin": "2026-11-01T00:00:00Z",
  "end": "2026-11-02T00:00:00Z",
  "policy": {
    "highAbove": 10,
    "enterAbove": 10,
    "enterWindows": 2,
    "exitAtMost": 5,
    "exitWindows": 2,
    "repeatMs": 60000,
    "fleetingMs": 10000,
    "staleMs": 86400000
  }
}
```

Use explicit time offsets and at most 31 days per request. Use whole nonnegative counts, positive durations in milliseconds and 1–144 consecutive windows. The exit threshold cannot exceed the entry threshold. The worker refuses a calculation beyond 50,000 matching historical facts, 100,000 ten-minute windows including carry-in, or 1,000 definitions with counted starts. It never truncates a result to fit those bounds.

#### Evidence required for performance-v1

- Add a stable `definition` to each `occurrence` for repeat analysis and set `momentary` to true for an event with no continuous active state. Export one `return` with the same station and occurrence identity when a condition clears.
- Export an `ack` with the original presentation identity and the acknowledgement timestamp. Preserve separate presentations by position and generation. A delivery receipt, silence or issue closure cannot supply this event.
- Supply `coverage` with `position`, inclusive `at`, exclusive `end` and Boolean `staffed`. A coverage assertion must include the carry-in state and relevant transitions for that position. Missing declarations, conflicting staffing and explicit gaps give unknown coverage. Mark gaps when that evidence is unavailable.
- Include prior presentations, active qualifications, restriction changes and returns needed to reconstruct the starting state. The worker orders ties by journal offset. A position's lifecycle cohort includes occurrences presented there before the report end. A missing qualification is reported separately.

#### Formula and correction rules

- Aggregate UTC-aligned ten-minute, hourly and daily windows in the half-open request range. Exclude partial, unknown and partly or wholly unstaffed windows from workload statistics. Count a covered and staffed quiet window as zero. Report count, mean, nearest-rank p95 and maximum. Empty distributions have null statistics.
- Count high windows strictly above `highAbove`. Confirm a flood after `enterWindows` consecutive windows above `enterAbove`, dating entry to the first. Include the `exitWindows` consecutive windows at or below `exitAtMost` that confirm exit. An excluded interval breaks the run. Clip carry-in and still-open floods to eligible windows. Report peak, total demands, elapsed milliseconds and percentage of eligible time separately from high-window percentage.
- Count qualifications and repeats by definition per known hour, including unstaffed time. A repeat needs the preceding cycle to have ended, a start-to-start distance at most `repeatMs` and continuous evidence between starts. Reannunciating the same occurrence does not add a cycle. A returned cycle starting within the range is fleeting below `fleetingMs`. A condition still active immediately before the end is stale from `staleMs` onward. Exclude momentary events from both durations.
- Measure presentation to first acknowledgement for demands committed in the range. Report open ages separately. Missing continuity or an acknowledgement before presentation makes timing unknown. Qualification, return and acknowledgement counts can be incomplete when evidence is missing. Review the coverage and unknown counts alongside every result.
- Pair `shelve` with `expired` or `unshelve`, `service` with `restore`, and `mode/suppressed` with withdrawal of that mode. Keep reasons independent per definition, then take the union across the position. Count only known milliseconds inside the request. Held observations and overdue notices do not independently start or end exposure.
- The result ID covers the station, position, normalized range, formula and projection versions, inclusion rules, resolved policy, stream and offset. Repeating the same calculation reuses the stored result. New evidence or policy produces another result. Preserve earlier results when correcting reports. A changed or rewound source must be investigated before calculating again.

Run `node --test --test-name-pattern='versioned alarm metrics|reporting replays|managed impairment' alarm-regression.js` in this directory with Docker available.

## Alarm performance API

With `JS_ALARM_PERFORMANCE=true` and no URI, the API reads the `alarm_reporting` database on the JSON-SCADA MongoDB server, using the connection and TLS settings of `conf/json-scada.json`. The configured account then needs reads on that database. For the recommended separate reporting server, set `JS_ALARM_PERFORMANCE_URI` to a read-only account on that replica set selecting `alarm_reporting`. Grant reads on `reportCalculations`, `reportCheckpoints`, `reportSource` and `reportFacts`. `JS_ALARM_PERFORMANCE=false` disables the API even when a URI is set. With neither variable set, access is disabled. The first authorized request opens a dedicated pool of at most two connections. Reads use majority concern and a two-second query limit. No calculation, journal drain or telemetry scan runs on request.

Provision indexes on the reporting store before large imports. For station lists use `group1`, descending `end`, descending `watermark.offset`, then `_id` on `reportCalculations`. For global lists use the same sort without the station prefix. On `reportFacts` index `version`, `fact.group1`, `fact.position`, `fact.kind`, `fact.at`, `offset` in that order. Keep evidence immutable and never reuse a stream name after replacing a journal.

POST under `/Invoke/auth/alarmPerformance/` with the same authenticated session as Alarm Management. Every operation requires `auditAlarmIssues` and rechecks the current station list. List requests accept `skip` from 0 to 50000 and `limit` from 1 to 100, default 20. Results include `more` when another page exists.

| Operation | Inputs and result |
| --- | --- |
| `summary` | Optional exact `group1` and `position`. Returns scoped saved calculations ordered by end, watermark and ID. |
| `detail` | Supply `calculationId`. Returns metrics, rules, policy and a page of presentations within the saved half-open window through its committed offset. Delivery sessions are excluded. |
| `export` | Supply `calculationId`. The `csv` field includes identity, policy, rules, metrics and all aligned ten-minute intervals. Ineligible demands are blank. Formula-like text is escaped. |
| `audit` | Supply `calculationId`. Returns an audit manifest and JSON payload. Requires enabled register and management services. |
| `handoff` | Supply `calculationId`, a presentation `offset` and optional `note`. Requires `reportAlarmIssues`, both issue switches enabled and read-only mode off. Returns the transaction receipt. |

The server resolves the presentation within the authorized calculation. A changed stream or a checkpoint or source behind its watermark blocks drill-down and handoff. Saved CSV and existing case snapshots remain readable. A retry by the same actor for the same calculation and offset returns the original receipt. A changed note conflicts. Evidence stores the selected presentation, original range, metrics, version, policy, rules and watermark. Its occurrence string identifies a reporting demand. It supplies no legacy point key, so automated before/after verification is unavailable for these cases.

Run `ISSUE_UI=1 node --test --test-name-pattern='performance API' alarm-regression.js` with Docker, a built AdminUI, Chromium and Playwright Core available.

### Alarm audit bundle

Use **Engineering → Alarm performance → Open → Audit bundle** or POST the saved calculation ID to `/Invoke/auth/alarmPerformance/audit`. The same audit grant and station checks apply before reading evidence. Enable `JS_ALARM_REGISTER=true` and `JS_ALARM_ISSUE_MANAGEMENT=true` alongside the performance URI. Reporting write permission is unnecessary. The export works with `JS_ALARM_ISSUE_READ_ONLY=true`. Responses use `Cache-Control: no-store`. Protect downloaded files as case records.

The `alarm-audit-v1` payload separates these evidence sources.

- `calculation` contains the saved scope, resolved thresholds, rules, coverage, metric summary and watermark. The timeline includes position events in the half-open window, overlapping gaps and staffing declarations, and matching station qualifications and returns through the window end, including earlier onsets. It covers identities observed at this position during the window. It does not reconstruct every standing condition carried in from older windows.
- `timeline` orders ties by journal offset. Each presentation records successful and unsuccessful receipts in the selected window by occurrence and generation. A success establishes delivery even after failed attempts. Failed attempts alone do not prove permanent failure. No receipt means unknown. Browser session IDs, attempt IDs and raw journal keys are omitted.
- `registerSnapshot` identifies the MongoDB snapshot used for register and issue reads, separate from the reporting watermark. Use a replica set supporting snapshot reads. A new download of an older calculation can contain more recent decisions. A changed or rewound reporting source blocks the request.
- `policies` includes referenced station philosophy revisions and the current approved revision. The latter is an export-time reference. `decisions` records full register revisions with changes to source settings and engineering content since the previous retained revision. `configurations` compares the register’s effective and approved pointers. A null comparison means evidence is unavailable. No live point or private laboratory deployment is inferred from a staged approval.
- `issues` and `history` include cases handed off from this calculation and cases referenced by related definition revisions. Definitions are matched by exact register ObjectId in journal evidence or a recorded case link on a revision. Every query retains the station filter. `gaps` flags unresolved bindings, missing qualifications, policy or revision evidence and history discontinuities. Review coverage and unknown deliveries separately.
- Cursor batches contain at most 16 documents. The export rejects a working set over 5,000 charged records including lookups and gaps, or 2 MiB of serialized evidence. HTTP 413 with `AUDIT_LIMIT` returns no partial result. A shorter calculation may reduce the timeline. Full linked histories still count. Provision compound indexes on `alarmIssueEvidence` for `group1`, `source`, `performance._id` and on `alarmDefinitionRevisions` for `group1`, `issueId` before large deployments. Provision the reporting indexes described above. The endpoint creates no indexes and writes no records.

For offline verification, run `node verify-alarm-audit.js FILE.json` from this directory with the original download. The verifier checks the format, section counts and SHA-256 of the UTF-8 bytes of `JSON.stringify(payload)` in original field order. It prints the digest on success and exits nonzero on mismatch. Retain the digest in a separate trusted record and compare it when reviewing a copy. Anyone who can replace the entire file can also replace its embedded checksum. This format provides no digital signature.

## Alarm schema upgrade

`alarm-schema.js` is an explicit offline tool. The server, report worker and processors never run it. It provisions the alarm management indexes, the `AM` issue counter and a schema marker in one database per run, using the catalog in `app/services/alarm-indexes.js` that the services also use.

Set `JS_ALARM_SCHEMA_URI` to a connection string whose database matches the name you pass, and connect to the writable primary of a replica set. Without it, the tool opens the named database on the JSON-SCADA server configured in `conf/json-scada.json`. For example, `node alarm-schema.js --apply alarm_reporting` prepares the shared reporting store. The database `alarm_reporting` is treated as the reporting store, `alarmShadow` as the shadow evidence store, and any other name as the engineering database.

| Command | Effect | Exit code |
|---|---|---|
| `node alarm-schema.js --dry-run <db>` | Reads the collections, index catalog, issue counter and writer roster. Prints missing indexes and conflicts. Writes nothing. | 2 on conflicts |
| `node alarm-schema.js --apply <db>` | Builds the missing indexes one at a time with majority write concern, initializes the counter from the highest issue number, rereads the catalog and writes `alarmSchemaVersions` (`_id: "schema"`, `domain`, `version: 1`) only when every definition is present. | 2 when not ready |
| `node alarm-schema.js --check-managed <db>` | Same report as the dry run, plus whether managed ownership is allowed. | 2 when refused |

- **Restart** — The index catalog is the progress record. Rerun `--apply` after an interruption. Completed builds are kept, and the marker is not written until the result verifies. Each created index is logged to standard error as JSON.
- **Conflicts** — The tool never drops or rewrites an index. It refuses an index with the same name or key but different options (`INDEX_CONFLICT`), an index build still in progress (`INDEX_BUILD_IN_PROGRESS`), existing duplicate values for a required unique index (`DUPLICATE_KEY`, without printing the values), capped or collated collections, an unknown marker version (`UNSUPPORTED_SCHEMA`), a counter below the highest issue number (`INVALID_ISSUE_COUNTER`) and a malformed shadow checkpoint. Resolve the cause and rerun.
- **Writer compatibility** — The engineering report checks enabled instances of `CS_DATA_PROCESSOR`, `SERVER_REALTIME`, `ALARM_PROCESSOR` and `ALARM_BEEP`, plus `CS_CUSTOM_PROCESSOR` and `MONGOWR` when enabled. Each instance requires an explicit, unique node roster with an active member. The inventory refuses more than 256 matching instances or 2,047 enabled roster entries. No released artifact is qualified for `alarm-ownership-v1`. The compatibility check refuses managed ownership while legacy operation and schema upgrades remain available.

The offline tools read `alarmWriterEvidence` from the engineering database. A trusted deployment inventory must independently identify each deployed artifact, including standby copies. The string key `_id` is the compact JSON serialization of the array containing process name, numeric instance and node name in that order. Each record supplies `version`, a lowercase hexadecimal SHA-256 artifact digest in `sha256` and a BSON date in `observedAt`. The active version must match `softwareVersion`. Both observation and active heartbeat must be at most 60 seconds old and cannot be in the future. Restrict evidence writes to deployment tooling. This release provides no automatic publisher. Only the release catalog can qualify a digest for its process and version.

Back up the engineering, reporting and shadow databases before `--apply`. The tool reports only error codes and never prints connection details or document values.


## Alarm ownership transfer rehearsal

Run `node --test --test-name-pattern='ownership tool' alarm-regression.js` from this directory with Docker available. The test creates a disposable local replica set, exercises the CLI, reconnects after a checkpoint, races two finish requests, reconciles the result and reverses a quiet point. It uses synthetic writers and no running processor.

**Live transfer is disabled.** Outside the H6 test fixture the tool refuses every transfer step. For a read-only preflight, set `JS_ALARM_TRANSFER_URI` to the replica-set URI including the engineering database name and run `node alarm-transfer.js --preview <database> <request.json>`. The tool checks the selected database and writable primary. It reports the matching point identity or `null` in the engineering domain. A preflight neither approves a plan nor creates an owner. Keep the URI out of the request file.

On the engineering database, `--preview` and `--reconcile` read the roster, point, ownership manifest, private obligations and public alarms in one primary snapshot. Review `compatibility.blockers` and `blockers` together. Check station and generation, supervised source, epoch, writer, approved plan, baseline, input receipts and transfer boundary. Active acknowledged and returned unacknowledged rows both count as outstanding. More than 100 outstanding public rows returns `TRANSFER_LIMIT` with an unknown count. The digest identifies the inspection and grants no authority to transfer.

Legacy documents omit `alarmOwnership`. Reserve this field for a coordinated projection of generation and epoch on each affected point, occurrence and audio record. Invoke and GraphQL exclude marked documents from legacy alarm writes even if the field is null or malformed. Administrative edits reject marked points. Import, connection deletion and prune execution also refuse while marked points exist. Do not add markers manually. The guards operate per document and cannot fence other processes or coordinate a live transition across collections.

The request names exactly one station, numeric point, generation, current epoch, writer and approved plan ID. Example scope for a synthetic plan:

```json
{"group1":"N01","point":41,"generation":1,"epoch":7,"writer":"legacy","id":"000000000000000000000001"}
```

The following steps describe the isolated test runner on a direct loopback connection to `alarm_test`. The owner supplies the approved plan, destination and compatible writer roster. The request cannot select a destination or override the roster.

1. Use `--preview` to inspect the next step, accepted and applied offsets, obligations, blockers and SHA-256 digest. Resolve blockers before proceeding.
2. For `--checkpoint`, add the preview's `digest`, a nonempty `actor` and a `reason` to the scope. These are declared audit metadata in the simulation. The transaction verifies input receipts, drains the old queue, records the applied boundary and fences the old producer. Only capture can buffer new input.
3. Run `--preview` again with the original scope, including after restart. Submit `--finish` with the new digest, actor and reason. A changed snapshot requires another review. The transaction moves outstanding occurrences and controls, preserves audio identity and timers, advances the epoch once and replays buffered input. A failed finish leaves the checkpoint intact.
4. Use `--reconcile` with the same plan ID and the new writer and epoch, without review fields. Compare immediately, since subsequent activity can change the digest. The result includes the stored finish receipt and current snapshot. Retry a lost write response with the identical original request. A different review cannot replace the receipt in `managedAlarmActions`.

Reversal requires a separate approved plan and a quiet point at both steps. Active or unacknowledged occurrences, latches, impairments, timers, outstanding input and effective managed releases block reversal. A changed or missing checkpoint obligation requires investigation. Never clear the queue, controls or latch flags to force completion. Each queue, timer list, open occurrence set and control set is limited to 100 entries per point.

Exit code 0 indicates success, 2 indicates a blocked report or reconciliation mismatch, and 1 indicates an invalid request or failed operation. The tool has no HTTP route, service startup task or processor hook.

## Alarm runtime recovery

Run `node --test --test-name-pattern='alarm configuration export|alarm runtime restore' alarm-regression.js` with Docker and the server dependencies installed. The tests use disposable local MongoDB 8.0 instances and synthetic data. No installed database is selected.

| Artifact | Recovery scope |
|---|---|
| [Configuration scripts and project ZIP](../backup-mongo/README.md#alarm-configuration-scope) | Users, role permissions and the versioned register plus the configuration described for each format. No alarm replay boundary. |
| Issue-only archive | `alarmIssues`, `alarmIssueCounters`, `alarmIssueReports`, `alarmIssueEvidence`, `alarmIssueHistory`, `alarmIssueNotifications`. Retain original IDs, submission receipts and the AM counter. Restore matching identities separately. |
| Full engineering database | All collections and indexes, including configuration, assessments, issue records, current point and alarm state, process heartbeats and schema markers. The laboratory also keeps `managedAlarmOwners` with timers, transfer boundaries and queued inputs, `managedAlarmActions` with admission and action receipts, occurrences, controls, audio and snapshots. |
| Shadow evidence database | `checkpoint` with manifest, resume token, engine state and epoch, retained `inputs`, `decisions` and projected `occurrences` when present. |
| Reporting database | `reportSource`, `reportEvents`, `reportCheckpoints`, `reportFacts`, `reportBuckets` and saved `reportCalculations` when present. |

1. Establish alternate monitoring and isolate all writers. Record versions, point generations, outstanding actions, ownership epochs, source positions and reporting watermarks. Use a consistent backup across all stores. The test stops fixture writes before taking one `mongodump --db NAME --archive=FILE` per database. Independent dumps during active writes cannot guarantee that boundary.
2. Protect archives as credentials and operational evidence. Retain checksums, deployment configuration and the corresponding source history separately. Restore each archive with `mongorestore --stopOnError --archive=FILE` to an empty isolated deployment with services disabled. Never overwrite newer operator actions. Compare collection inventories, documents, indexes and evidence references before replay.
3. Treat restored heartbeats and leases as historical. Fence prior writers before allowing replay. Check the manifest and retained input interval against the source. A copied resume token alone cannot establish stream continuity on another replica set. Stop on gaps, changed generations, missing receipts or an unverifiable source boundary.
4. Reconcile pending actions, deadlines, alarms, audio and issue receipts. The test resumes a reviewed checkpoint, applies a buffered expiry once, retains the unacknowledged demand and rejects the previous writer. It checks a synthetic shadow epoch takeover, drains a partially processed reporting stream twice and verifies that a retried submission returns AM-1 before the next case receives AM-2.
5. Require operational acceptance and writer qualification before presentation or takeover. The rehearsal verifies MongoDB application data on two disposable replicas. It does not restore replica-set configuration, the oplog, external historians, service secrets or a live leader.

### Upgrade and primary loss rehearsal

The [replica suite](../benchmark/README.md#alarm-regression-checks) runs the checkout against the pre-alarm-management server, seed and viewer from `74e6e5dc`. It uses three voting MongoDB 8.0 members on separate loopback ports with Linux Docker host networking. A separate empty replica receives the recovery archive. All records and credentials are synthetic.

To repeat only this rehearsal from this directory, set `ALARM_LEGACY_ROOT` to the absolute path of the reference tree prepared by the replica job. Keep its matching server dependencies and both built viewers available. Set `NODE_PATH` to the absolute path of the benchmark's `node_modules` for Playwright Core. Run `ISSUE_UI=1 node --test --test-name-pattern='upgrade, primary loss' alarm-regression.js`. Without the reference the test skips. Without `ISSUE_UI=1` the server checks run without Chromium.

For the archived variant, also set `ALARM_L9_ARCHIVE` to the absolute path of the original rc.4 tarball. The test compares its SHA-256 with `docs/isa18-2/evidence/phase-l8-rc4.json` before extraction, checks every packaged checksum and compares server lockfiles before using the locally installed dependencies. It runs the extracted server, schema CLI and static viewer. This flag is only for direct test execution. The standard replica job clears external alarm settings.

1. Start the reference server on the legacy schema. Verify a station-scoped alarm list. Stop it, preview the upgrade, apply twice and confirm managed activation is refused. Compare the upgraded viewer and API with optional features off.
2. Enable issue reporting and create AM-1. Kill the actual primary container. After election, replay the submission through the same authenticated session. Require the same receipt and one history entry. Create AM-2 and acknowledge one legacy occurrence with two voters available.
3. Restart the former primary. Read its own copy of the new receipt and acknowledgement. Stop the writer, start read-only, verify receipt access and reject another submission. Stop the server before taking the dump.
4. Restore to an empty replica. Compare point state, alarms, roles, schema marker, issue records, evidence, notifications, counter and history. Verify index readiness and both receipts. A fresh request must receive AM-3.
5. On the original replica restore the old role and launch the previous server and matching viewer. A point acknowledgement and station silence must leave the other station's alarms and beep intact. Compare the retained issue records again and verify the upgraded schema remains ready.

Both elapsed times start immediately before the kill command. They end at observed primary discovery and successful receipt replay respectively. These local observations include client discovery and scheduling. They do not establish a recovery time guarantee. The rehearsal excludes host loss, cross-site partitions, native installers, physical sound delivery and managed writer takeover.

## Mixed-version operation

Servers from before alarm management and current servers can share one database during an upgrade. The K4 regression checks this with revision `74e6e5dc`.

- Set the same `JS_JWT_SECRET` on every server that shares sign-ins. Without it each process signs with a random secret and refuses sessions from other processes.
- Current servers check alarm actions directly against the primary. Older servers retain the 10-second rights cache for acknowledgements and the periodic sign-out refresh. During a rolling upgrade, route alarm writes to current servers to obtain immediate enforcement. Ordinary alarm list polling on both versions still uses the shared cache.
- Older servers and displays acknowledge by point and ignore occurrence IDs. For a point outside the user's stations an older server answers `GoodNoData` without writing. The current server answers `BadNodeIdInvalid`.
- An older client's silence clears only its stations from the legacy beep point. Managed laboratory audio and issue records are invisible to older servers.

## Alarm action authorization

The authenticated server checks the signed session ID, token version, user and current roles against the primary. It checks the local sign-out set and the `revokedTokens` collection. A token without a session ID requires a new sign-in. A rights change, account deletion, password change or persisted sign-out takes effect at the next authorization check. A sign-out during a database outage remains local until the server stores it. An action authorized before a change can still finish.

- Invoke checks each write batch containing an alarm or event acknowledgement, event removal, silence or point property write before processing its first node. GraphQL checks each corresponding mutation field. A single lookup supplies the permissions and station restrictions for that action.
- Issue, register, performance and managed laboratory operations use the same check. Transaction retries read the actor in the new snapshot. An intended recipient or assignee is looked up separately.
- If the primary lookup fails, cached rights cannot authorize the action. Invoke returns `BadServerNotConnected`, GraphQL reports `SERVICE_UNAVAILABLE` and the alarm services report unavailability. A denied right remains distinct from an unavailable database. Keep access to `users`, `roles` and `revokedTokens` on the primary.
- Run `node --test --test-name-pattern='alarm actions require' alarm-regression.js` on a development host with Docker for the two-server regression.
