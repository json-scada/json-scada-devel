# PostgreSQL connection settings

The JSON-SCADA programs that use the PostgreSQL/TimescaleDB historian share one
setting, `postgresqlConnectionString` in `conf/json-scada.json`:

```json
{
  "nodeName": "mainNode",
  "mongoConnectionString": "mongodb://127.0.0.1:27017/json_scada?replicaSet=rs1",
  "mongoDatabaseName": "json_scada",
  "postgresqlConnectionString": "postgresql://json_scada@127.0.0.1:5432/json_scada"
}
```

Restart the programs after changing it. Without the field they connect as the
value above shows.

## Precedence

1. A program's own full connection string, which replaces everything below (see the table).
2. The libpq environment variables `PGHOST` (or `PGHOSTADDR`), `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` and `PGSSLMODE`. Each one replaces only its own part of the URI.
3. `postgresqlConnectionString`.
4. Defaults: `127.0.0.1:5432`, database and user `json_scada`.

A variable set for one service therefore overrides the file for that service.
Check the service's environment when a change to the file has no effect.

## The URI

`postgresql://user:password@host:port/database?sslmode=verify-full&sslrootcert=/path/ca.crt&sslcert=/path/client.crt&sslkey=/path/client.key`

* Percent-encode special characters of the user and password (`@` is `%40`, `:` is `%3A`, a space is `%20`).
* Only URIs are accepted, not `host=... user=...` strings.

## Password

Prefer a URI without a password and a password file: `~/.pgpass` of the service
user, `%APPDATA%\postgresql\pgpass.conf` on Windows, or `PGPASSFILE`. The order
is `PGPASSWORD`, the URI, then the password file. A password written in
`json-scada.json` requires restricting read access to that file.

When none of them has a password, the web server, the OPC UA server historian
and the MCP server send `json_scada`, the password of a standard installation.

## Programs

| Program | Own connection string |
|---|---|
| [Web server](../src/server_realtime_auth/README.md) | none |
| [SQL loader](../src/process_pg_sql/README.md) | `JS_PGSQL_CONNECTION_STRING` |
| [UNS publisher](../src/uns-publisher/README.md) | `JS_MQTTUNS_PG_CONNECTION_STRING` |
| [OPC UA server historian](../src/OPC-UA-Server/README.md) | `postgresConnectionString` of its protocol connection |
| [Alarm analytics](../src/alarm-analytics/README.md) | none |
| [MCP server](../src/mcp-json-scada-db/README.md) | `JS_MCPJSDB_POSTGRES_URL` |

## What does not read the file

Set these separately when the database moves:

* Grafana: the historian data source (in Grafana's settings) and its application database (`grafana.ini` or `GF_DATABASE_*`).
* Metabase: the `json_scada` database connection (in Metabase's settings) and its application database (`MB_DB_*`).
* `psql`, the schema scripts, the installers and the shell SQL loaders of the Docker Compose demo: `PG*` variables or command options.
* DBX Web of the all-in-one Docker image, which has a local profile.

## Docker

* **All-in-one image:** its `conf/json-scada.json` connects as the `postgres` superuser to the local database, and the image sets no `PG*` variables. A configuration volume kept from an older image gets the field at startup. For `psql` inside the container use `psql -h 127.0.0.1 -U postgres json_scada`.
* **Docker Compose demo:** `demo-docker/conf/json-scada.json` points to the `jsdemo_timescaledb` service. The shell SQL loaders, Grafana and Metabase keep their variables in the compose file.
* **Swarm:** the [deployment commands](docker_image.md#three-node-redundant-docker-swarm) pass `PG*` variables and a password file, which override the file.

## For developers

The rule is implemented in `pg-config.js`, identical in `server_realtime_auth`,
`process_pg_sql`, `uns-publisher/lib` and `OPC-UA-Server`, with a TypeScript copy
in `mcp-json-scada-db/src/jsonscada`, and in
`alarm-analytics/internal/store/connstring.go`. Change them together.
