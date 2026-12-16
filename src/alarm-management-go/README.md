# Alarm management shadow engine

This optional development executable evaluates a frozen group of supervised points for comparison. Both data processors retain full live ownership. The optional packaging targets provide a manual comparison service. It has no operator API, acknowledgement handler, audio, notification or live publisher.

## Isolation

Use an existing dedicated, non-voting, priority-zero MongoDB replica member on its own host. Use independent compute and storage for the engine and its evidence replica set. Adding a secondary changes replication traffic and must be assessed separately. Sharing CPU, network or storage with SCADA can introduce contention even when no processor code changes.

The source URI must name one secondary directly. The reader checks its replica configuration and has no primary fallback. Grant only the reads needed for `realtimeData`, its change stream, `alarmDefinitionRevisions`, `alarmPhilosophies` and the topology check (`replSetGetConfig`). Use separate credentials for read/write access to `alarmShadow` on a different replica set with a distinct name. The process verifies both names before writing. Never give the source identity write privileges.

## Running a comparison

For a disposable example run `npm run alarm-shadow` in `../benchmark`. That harness creates the required topology and synthetic approvals. For an isolated test deployment build with `go build -o /tmp/alarm-shadow .` in this directory. Supply the two URIs via `SHADOW_SOURCE_URI` and `SHADOW_STORE_URI`, then run `/tmp/alarm-shadow /path/to/manifest.json`. No default configuration is loaded.

Copy `conf-templates/alarm-shadow.json` to `conf/alarm-shadow.json` on the isolated host. Replace the fictional point, generation, rule, approval and policy identifiers with the exact approved records. Set `sourceDB` to the telemetry database, `sourceSet` to the secondary’s replica set and `storeSet` to the independent evidence replica set. Keep URIs out of the manifest, source control and image layers.

- Use one partition per evidence store with 1–64 distinct positive point keys. Each point needs a positive integer `pointGeneration`, explicit conversion coefficients, enabled alarms, supervised origin and a corresponding approved definition revision and station policy. The rule ID is the stable definition ObjectId. The revision is the approval version. The engine pins the specified approved snapshot and ignores the effective pointer. Temporary revisions are excluded. Delays are experimental manifest parameters, separate from the register's operator response time.
- A digital rule has level 1, alarm value 0 or 1 and scale 1 or −1. Momentary points require zero delays. Analog rules use signed levels −3 through −1 and 1 through 3, strictly increasing limits by level and one nonnegative `hysteresis`. Scale and offset convert the source value before qualification. Include all levels to be compared. The service does not infer additional conditions from the live point.
- The first launch begins after the observed majority boundary. It waits for new samples and never synthesizes prior occurrences. A restart resumes from the private checkpoint. Changing the manifest requires a fresh evidence store. Only one process should be supervised per store. Explicitly launching a successor increments the epoch and fences the old process at commit. Do not put competing processes in a restart loop.
- Stop with SIGTERM. Neither stopping nor losing the evidence store transfers ownership. Keep source oplog history longer than the planned outage and catch-up interval. Provision and monitor evidence storage independently. The experiment has no automatic evidence retention.

## Semantics and recovery

The reader uses whole `sourceDataUpdate` operation payloads, without a document lookup. Batches contain up to 128 change events. Small input batches allow up to one second between captures under load. This limits write frequency on the evidence store. Source order comes from MongoDB, including when source timestamps repeat. Stream tokens uniquely identify database operations. A producer retry written as a new operation has a new identity.

The engine uses MongoDB operation wall time. Equal-time deadlines fire before the incoming sample, ordered by point key. During quiet periods the engine advances on the secondary's majority timestamp after draining available events. Heartbeats and replication delay can defer observation of a deadline. The decision retains its logical deadline. An operation clock reversal exceeding one second stops comparison. Smaller reversals are clamped to the current evaluation time. Historical samples are recorded without qualifying a new alarm. Invalid, blocked, substituted, transient, overflowing or non-topical values cancel pending qualification and retain active obligations. A bad source timestamp alone leaves value validity unchanged.

A qualified level change returns the previous occurrence. Entering another nonzero level creates an independent obligation, including on de-escalation. A momentary demand starts inactive. Each occurrence remains unacknowledged because shadow accepts no operator mutations.

The evidence store commits `inputs`, immutable `decisions`, condition state and the contiguous cursor in `checkpoint` together. Only IDs above `delivered` through `engine.serial` are pending. Each fenced transaction projects up to 256 contiguous decisions into private `occurrences` and advances the counter atomically.

After acquiring an epoch and before any replay, the engine checks the delivery bounds and the highest journal ID, even for a drained checkpoint. It streams IDs for the last 64 delivered decisions and all pending decisions to detect missing sequences before the first write. Startup time scales with the backlog. A mismatch stops the engine and preserves the cursor and projections. Stop all writers and restore the evidence collections and checkpoint together from a consistent backup. Never advance counters or discard decisions to force recovery. Restart manually and check diagnostics. The probe checks the journal maximum, delivered suffix and pending head only. A gap deeper in the backlog may surface only at startup.

On successful validation the engine drains pending work before reading more input. No legacy history is replayed.

Inspect logs for input watermark age, outstanding deadlines, decision count, projection lag and epoch. A retained `checkpoint.gap` blocks automatic continuation. Investigate the last token, input interval and point binding before starting a fresh comparison. Partial updates, replacements, deleted points, configuration drift, invalidated streams and expired resume history must never be treated as normal returns. Queue ingestion, double-point encodings, bitstrings, calculated points and system points are outside this pilot.

Run `go test ./...`, `go vet ./...` and `go vet -tags shadowfault ./...` here. The `shadowfault` tag builds a test-only binary with crash and pause points for the [fault injection](../benchmark/README.md#alarm-fault-injection) check. Never deploy it. Use the paired benchmark on the target class of hardware before expanding the enrollment.

## Read-only diagnostics

Set `SHADOW_STORE_URI` to the independent evidence replica set using a read-only identity for `alarmShadow.checkpoint`, `decisions` and `occurrences`. Run `/tmp/alarm-shadow --diagnostics evidence`, replacing `evidence` with the configured store replica-set name. The command prints one JSON object. It needs no source URI, manifest or running web server. It opens one snapshot session with a five-second timeout and never acquires an epoch, advances a timer or repairs records.

Exit 0 means ready for **shadow comparison only**. Exit 2 means no checkpoint or a failed readiness check. Exit 1 indicates usage, access, connection or decoding failure. Inspect `reason` and the measurements together. Treat missing measurements as unknown.

| Fields | Interpretation |
|---|---|
| `mode`, `version`, `diagnosticsVersion`, `leader`, `epoch` | Shadow mode, checkpoint writer format, probe format, opaque launch identity and fencing epoch. A legacy checkpoint needs a successful start with the current binary to publish identity and freshness. |
| `checkedAt`, `checkpointAgeMs`, `checkpointVersion` | Probe clock, time since the last stored commit and the version used by the ownership fence. Quiet readers save roughly every ten seconds. |
| `inputs`, `watermarkMs`, `inputLagMs` | Committed input count, event-time watermark and its wall-clock age. The watermark may advance during quiet periods. These values do not count unseen source events. |
| `lastCommittedSequence`, `delivered`, `projectionLag`, `queueAgeMs` | Highest committed decision ID, delivered ID, difference in decisions and age since the oldest pending decision's logical timestamp. Age includes prior capture delay. It is zero on an empty queue and null if the expected head is missing. |
| `pendingDeadlines`, `timerLagMs` | Count of scheduled deadlines and maximum overdue time relative to the probe clock. Zero lag includes future deadlines. Only the engine watermark can fire a deadline. |
| `deliveryFailures` | Cumulative failed private projection attempts recorded by the owning epoch, including journal gaps. A successful retry preserves this count. No live operator notifications are sent or counted. A store outage or forced kill can prevent recording a failure. |
| `projectionChecked`, `projectionDrift` | Unique expected occurrence records checked and how many were missing or inconsistent. The probe checks the last 64 delivered decisions and, when caught up, all active identities in the checkpoint. This bounded sample cannot detect every older discrepancy or orphan. |

Readiness requires a known running writer, a checkpoint and watermark no more than 30 seconds old, a contiguous checked journal, no recorded gap, pending delivery, overdue timer or observed projection difference. The 30-second threshold allows three quiet save intervals. A normal exit marks the current epoch stopped. A killed process can still appear healthy until freshness expires. Synchronize probe and engine clocks. A small backlog may be transient, so inspect successive samples before intervening.

Use only fixed labels such as mode and reason for metrics. Keep the leader and epoch as diagnostic values. The probe omits point keys, occurrence IDs, raw gap details, manifests and resume tokens. It has no scheduled polling, source query or dependency in either data processor.

## Optional packaging

Choose **one** launcher per evidence store. Builds never enable live ownership. Use Go 1.26 or newer for the standalone targets. They build the pinned module independently of the main Go workspace. No default installation requires the shadow executable, credentials, manifest or evidence database.

- **Ubuntu and RHEL** — From the checkout root run `./platform-linux/build.sh alarm-shadow` to produce `bin/alarm-shadow`. On a dedicated machine use the layout `/home/jsonscada/json-scada` with `bin`, `conf` and `log` accessible to the `jsonscada` account. Run the binary directly with the manifest path, or install `conf-templates/alarm-shadow.ini` in that host’s Supervisor include directory. Supply the URIs only to this service through protected service configuration. Run `supervisorctl reread`, `supervisorctl update alarm-shadow` and inspect `supervisorctl status alarm-shadow` before explicitly running `supervisorctl start alarm-shadow`. Use `supervisorctl stop alarm-shadow` to stop it. The normal Ubuntu and RHEL installers do not register this program. A bulk Supervisor start can override manual startup.
- **Windows x64** — Run `platform-windows\build.bat alarm-shadow` or `platform-windows\buildupd.bat alarm-shadow` before packaging. NSIS collects `bin\alarm-shadow.exe`, the example manifest and nested service template through its existing file globs. The default WinSW scan skips subdirectories. From the installed `platform-windows` directory on an isolated host, run `.\winsw-services.ps1 -Action Install -TemplateDir "$PWD\service-templates\alarm-shadow" -Name JSON_SCADA_alarm_shadow`. Provide the two URI variables through restricted service configuration, for example protected WinSW environment entries in the live XML under `services`. Restrict access to that file and its backups. Start with `Start-Service JSON_SCADA_alarm_shadow`, stop with `Stop-Service JSON_SCADA_alarm_shadow` and unregister with `.\winsw-services.ps1 -Action Remove -Name JSON_SCADA_alarm_shadow`. The service is manual with no failure restart.
- **Docker and Percona images** — Supply `--build-arg JS_BUILD_ALARM_SHADOW=1` to either root Dockerfile. The default is 0. Both images keep examples in `/app/json-scada/conf-templates` outside the Supervisor includes. On a separate host override the image command and disable the normal web health check. With both URI variables already exported and a readable site manifest, run the following from the installation root.

```sh
docker run --rm --no-healthcheck --user jsonscada \
  -e SHADOW_SOURCE_URI -e SHADOW_STORE_URI \
  --mount "type=bind,src=$PWD/conf/alarm-shadow.json,dst=/manifest.json,readonly" \
  IMAGE /app/json-scada/bin/alarm-shadow /manifest.json
```

- **Compose** — From `compile-docker` run `docker compose run --rm --no-deps alarm_shadow_compile`. Transfer the resulting `demo-docker/bin/alarm-shadow` to the same architecture on a dedicated host. From its `demo-docker` directory with the usual demo environment configured, run `docker compose run --rm --no-deps alarm_shadow`. Explicit service selection activates the optional profile. Avoid starting the whole demo. The runtime mounts the binary and `../conf/alarm-shadow.json` read-only. Set `SHADOW_MANIFEST` to override that file. Supply both URI variables in the launcher environment. The demo database does not provide the required secondary.

Container environment variables are visible to Docker administrators. Never put site URIs in the image or the shared demo environment file. Stop the service before replacing the binary. Preserve the manifest and evidence store across upgrades. Inspect a gap or fencing error before any manual restart.
