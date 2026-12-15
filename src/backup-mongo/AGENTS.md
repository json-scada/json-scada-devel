# DOX: src/backup-mongo — MongoDB Configuration Export Utility

## Purpose

Node.js command-line utility that exports the JSON-SCADA configuration collections to mongo shell scripts (`roles`, `users`, versioned alarm register, `realtimeData`, `protocolConnections`, the IEC61131 projects `iec61131Projects` and `iec61131ProjectHistory` when not empty, plus an update-only script for operator-editable point fields). It is not a full backup tool.

## Ownership

- backup-mongo owns the configuration export scripts

## Local Contracts

- **Language:** Node.js
- **Main entry:** `backup-mongo.js`
- **Pattern:** standard Node.js app (`app-defs.js`, `load-config.js`, `simple-logger.js`)
- **Config:** JSON-SCADA config file (`../../conf/json-scada.json` or `JS_CONFIG_FILE`)
- **Output:** `output/` in the current working directory

## Work Guidance

- Generates `*_insert.js` scripts with `insertOne` per document and `realtimeData_update.js` with the operator-editable fields only
- Uses the MongoDB Node.js driver directly (no `mongodump`)
- Stream users, roles, alarmPhilosophies, alarmDefinitions and alarmDefinitionRevisions from one snapshot session. Preserve BSON types and IDs with canonical Extended JSON. Replace empty files and exclude assessments, issue history and managed or reporting state.
- Other exports load whole collections into memory. Run during low activity and protect the output (it contains password hashes).
- Full database backups are out of scope; use `mongodump`/`mongorestore` for those

## Verification

- Run `node --test --test-name-pattern='alarm configuration export' alarm-regression.js` in `src/server_realtime_auth` for the disposable replica and mongosh round trip.
