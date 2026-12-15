# {json:scada} backup-mongo

Command-line tool that connects to the JSON-SCADA MongoDB database and writes
mongo shell scripts that can recreate or refresh the configuration data later.

Use these scripts to reconstruct configuration on an isolated target. For
operational data, see [Alarm runtime recovery](../server_realtime_auth/README.md#alarm-runtime-recovery).
Keep historical data and SOE in the site's full backup.

## Output

The scripts are written to an `output/` directory created in the current working
directory:

| File | Content |
|---|---|
| `roles_insert.js`, `users_insert.js` | Complete role permissions, station scope, user identities and role references, including password hashes |
| `alarmPhilosophies_insert.js` | All station policy versions and decisions |
| `alarmDefinitions_insert.js` | Point bindings and revision pointers, including staged and effective versions when present |
| `alarmDefinitionRevisions_insert.js` | All revisions, including drafts, review decisions and issue references |
| `realtimeData_insert.js` | `insertOne` for every point in `realtimeData` |
| `realtimeData_update.js` | `updateOne` by `tag`, setting only the operator-editable fields the point actually has (`hiLimit`/`hihiLimit`/`hihihiLimit`, `loLimit`/`loloLimit`/`lololoLimit`, `hysteresis`, `substituted`, `alarmDisabled`, `annotation`, `notes`, `commandBlocked`) |
| `protocolConnections_insert.js` | `insertOne` for every document in `protocolConnections` |
| `iec61131Projects_insert.js`, `iec61131ProjectHistory_insert.js` | `insertOne` (Extended JSON, without `_id`) for every IEC61131 soft-PLC project and deploy history entry; written only when the collection is not empty |

File names use the configured collection names (`UsersCollectionName`,
`RealtimeDataCollectionName`, `ProtocolConnectionsCollectionName`); the names above are
the defaults.

The `*_insert.js` scripts recreate documents as they are, including stored
password hashes. Handle the output as sensitive data.

## Usage

    cd src/backup-mongo
    npm install
    node backup-mongo.js [config file name]

With no argument the tool reads `../../conf/json-scada.json`; the alternative
config path can also be set with the `JS_CONFIG_FILE` environment variable. The
tool rejects more than one argument. On a large point database the whole
`realtimeData` collection is loaded into memory, so run it during low activity.

Restore a generated script with the mongo shell (connect to the target
database):

    mongosh "mongodb://localhost:27017/json_scada" output/roles_insert.js
    mongosh "mongodb://localhost:27017/json_scada" output/users_insert.js
    mongosh "mongodb://localhost:27017/json_scada" output/realtimeData_insert.js
    mongosh "mongodb://localhost:27017/json_scada" output/protocolConnections_insert.js

    mongosh "mongodb://localhost:27017/json_scada" output/alarmPhilosophies_insert.js
    mongosh "mongodb://localhost:27017/json_scada" output/alarmDefinitions_insert.js
    mongosh "mongodb://localhost:27017/json_scada" output/alarmDefinitionRevisions_insert.js

## Alarm configuration scope

Run in a fresh, access-restricted directory and discard incomplete output after
any failure. The role, user and three register scripts share a MongoDB snapshot
session and use canonical Extended JSON to preserve BSON types and IDs. These
five scripts are rewritten even for empty collections. The remaining scripts
read separately. Freeze configuration changes for the entire export. Use a
replica set supporting snapshot reads and a current `mongosh`.

Restore trusted scripts only to empty collections with writers disabled. Prepare
the destination schema and indexes separately. Verify user-to-role links, station
scope, point generations, policy versions and each definition's revision pointers
before enabling access. A stored approval or effective pointer does not establish
ownership. Keep references to missing cases unresolved until the matching issue
history is available. Do not infer case identity from an AM number alone.

The Linux and Windows project ZIPs include the same five collections as
line-delimited JSON alongside point, process, driver and connection documents,
SVGs and the optional screen list. The register files use canonical Extended
JSON. Each collection is exported separately. Ordinary project import replaces
users and roles and leaves the register untouched. On a clean, isolated target,
load the three register files explicitly with `mongoimport --stopOnError` using
the matching collection names. Do not merge them into an existing register.
Neither format includes assessments, issue evidence, managed ownership, timers,
action receipts, shadow inputs or reporting databases. Existing point and
process documents can contain transient values. They cannot establish a recovery
boundary.

The `realtimeData_update.js` script is useful to reapply operator changes
(limits, annotations, inhibits) without overwriting the rest of the point
definition.
