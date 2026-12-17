# Realtime data path benchmark

The benchmark measures throughput and latency through the {json:scada} realtime data path.

```
iec104loadgen --IEC 104--> iec104client
dnp3loadgen   --DNP3-----> dnp3-client
opcualoadgen  --OPC UA---> opcua-client
```

All three clients write to MongoDB, where the data processor updates `realtimeData`, `hist` and `soeData`.

The runner starts a throwaway MongoDB replica set in Docker (one or more images, such as MongoDB and
Percona Server for MongoDB) or uses an existing server given by URL, seeds the {json:scada} schema and
the selected protocol connections with the requested number of tags. For each supported mode it steps
the load generator through the requested rates and records what the data processor achieved.

## Requirements

- Docker, with permission to run containers on the host network (Linux); also with `--mongo-url`,
  where a throwaway `--tools-image` container runs `mongosh` to seed the schema
- Go (builds the selected clients and load generators and, by default, the Go data processor into `work/bin`)
- Node.js 20+; run `npm install` here once
- For `--processor node`: `npm install` in `src/cs_data_processor`
- Free local ports: 27117 (mongod), 2406 (IEC 104), 2407 (load generator control), 8091 (processor metrics), 4842 (OPC UA), and consecutive ports starting at 20000 for the DNP3 outstations. All can be changed.

## Usage

```bash
cd src/benchmark
npm install
node run-benchmark.js                 # IEC 104, 10k-200k tags, both modes
npm run quick                         # 10k IEC 104 tags, 2k values/s, short windows
node run-benchmark.js --protocols iec104,dnp3,opcua --sizes 200000 --rates 1000,3000
JS_CSDATAPROC_WRITE_QUEUE_SIZE=262144 node run-benchmark.js --protocols opcua --sizes 200000 --rates 1000 --duration 10 --warmup 3
node run-benchmark.js --sizes 50000 --modes queue --rates 5000,15000 --processor node
node run-benchmark.js --mongo-image mongo,percona          # MongoDB 9.0 and Percona, same tables
node run-benchmark.js --mongo-image mongo,percona9,percona9-inmemory --inmemory-gb 16
node run-benchmark.js --mongo-url 'mongodb://user:pw@db1:27017,db2:27017/?replicaSet=rs1&authSource=admin'
```

| Option | Default | Meaning |
|---|---|---|
| `--protocols` | `iec104` | Comma-separated list of `iec104`, `dnp3` and `opcua`. |
| `--sizes` | `10000,50000,100000,200000` | Tag counts; each protocol and size gets a fresh database |
| `--modes` | `changestream,queue` | `changestream`: the driver updates `realtimeData.sourceDataUpdate` and the processor reads the change stream. `queue` (IEC 104 only): the driver inserts into the TTL `sourceDataQueue` and the processor polls it (`JS_IEC104_SOURCE_DATA_QUEUE=1`, `JS_CSDATAPROC_SOURCE_QUEUE=true`) |
| `--rates` | `1000,3000,6000,10000` | Values per second the load generator sends, in steps |
| `--duration` | `30` | Measured seconds per rate |
| `--warmup` | `10` | Seconds at the new rate before measuring |
| `--digital-pct` | `20` | Share of digital points; the rest are analog |
| `--processor` | `go` | `go` (`src/cs_data_processor-go`) or `node` (`src/cs_data_processor`) |
| `--mongo-image` | `mongo:9.0` | MongoDB images, comma-separated; each gets a full run (every size and mode) and its own rows in the tables. `IMAGE#inMemory` runs Percona's [in-memory engine](https://docs.percona.com/percona-server-for-mongodb/9.0/inmemory.html) (no journal or checkpoints; the replica set gets `writeConcernMajorityJournalDefault: false`). Shortcuts: `mongo` (`mongo:9.0`), `percona` (`percona/percona-server-mongodb:latest`), `percona9` (`percona/percona-server-mongodb:9.0`), `percona9-inmemory` (`percona/percona-server-mongodb:9.0#inMemory`) |
| `--cache-gb` | `2` | WiredTiger cache size of the container |
| `--inmemory-gb` | `8` | In-memory engine size: all data must fit, the historian and the oplog included (use 16 for 200k tags) |
| `--mongo-url` | none | Use this server instead of a container: a replica set or sharded cluster (change streams need one), reachable from this host. `--mongo-image`, `--cache-gb`, `--mongo-port` and `--container` are then ignored |
| `--db-name` | `json_scada`; `json_scada_bench` with `--mongo-url` | Database the components use. With `--mongo-url` it is dropped and recreated for each size, and dropped at the end, only if this benchmark created it (it holds a `benchmarkInfo` collection); a database of that name without it stops the run. Do not point it at a production database name |
| `--tools-image` | `mongo:9.0` | Image whose `mongosh` seeds a `--mongo-url` server |
| `--cpu-container` | none | With `--mongo-url`, a local container whose CPU is sampled as "mongod CPU %"; without it the column shows `-` |
| `--mongo-port`, `--iec-port`, `--control-port`, `--metrics-port` | `27117`, `2406`, `2407`, `8091` | Local ports |
| `--dnp3-port` | `20000` | First DNP3 outstation port. Each additional outstation uses the next port. |
| `--opcua-port` | `4842` | OPC UA server port on loopback. |
| `--settle-timeout` | `900` | Maximum seconds to wait for the processor to go idle |
| `--workdir` | `work` | Binaries, logs, SQL output, results |
| `--container` | `jsbench_mongo` | MongoDB container name (removed and recreated) |
| `--keep` | off | Leave the last MongoDB container running (with `--mongo-url`, the last database in place) for inspection |
| `--skip-build` | off | Reuse the binaries in `work/bin` |

Environment variables `JS_CSDATAPROC_*` and `JS_IEC104_*` are passed to the processor and the driver
(for example `JS_CSDATAPROC_HIST_WRITERS=2`) and are listed in the report. The runner sets
`SOURCE_QUEUE`, `SOURCE_DATA_QUEUE`, `METRICS_PORT` and `SQL_FILES_PATH` itself.

For a 200,000-point DNP3 or OPC UA run with the Go processor, `JS_CSDATAPROC_WRITE_QUEUE_SIZE=262144`
provides room for the startup burst in the processor's output queues. Check the initial acquisition
table's Dropped column when comparing configurations.

## What a run does

For each protocol and size:

1. Starts `mongod` in Docker with the settings of the Docker image (`supervisord.conf`) and initiates the
   replica set, or, with `--mongo-url`, checks the server and recreates the benchmark database. Then
   loads `mongo_seed` (`b_create-db.js` with `mongosh`, `realtime_data.json` with every number a
   double, as `mongoimport` stores it).
2. Inserts the driver instance, connections and tags. IEC 104 uses connection 81 with a daily
   interrogation. DNP3 uses one connection per outstation, an integrity scan on startup and
   unsolicited class 1 events. The runner distributes the tags evenly, with at most 50,000 per
   outstation. A 200,000-tag run uses four outstations. Analog and binary inputs each start at index
   zero and use separate groups in the database. OPC UA uses one loopback endpoint with preconfigured
   Double and Boolean variables and a 100 ms publishing interval. The client distributes the
   variables across subscriptions of up to 10,000 data items each.

For each mode supported by the protocol:

1. Starts the load generator, the processor and, once the processor reports `processActive`, the driver.
2. Waits for the interrogation to finish or for the OPC UA server to register all monitored items.
   Then it waits for the data processor to settle and compares every point's `realtimeData.value`
   with the generator's initial value.
3. For each rate: sets the rate, waits `--warmup` seconds, resets the processor metrics, measures for
   `--duration` seconds while sampling mongod CPU, stops the load, waits until the processor is idle
   (drain time) and compares `realtimeData.value` with the last value sent for every point that changed
   during the step (from the rate change to the end of the drain).

The load generator picks random points; analog values drift by up to ±1 per change and digital points
toggle. Sends wait for room in the IEC 104 window, so when the driver cannot keep up, "Sent/s" falls
below the target. For DNP3, the generator limits outstanding events per outstation, reports
application-confirmed events as sent and waits for pending confirmations before the final value check.
OPC UA counts changes submitted to the simulator, which can combine changes to a variable before publishing.

## Results

`work/json-scada.json` holds the connection string the components use, credentials included: it stays
in the gitignored work folder; the console and the results show it with credentials hidden.

Each run writes `work/results-<time>.md` (two tables) and `.json` (all fields plus settings), and prints
them. The initial acquisition table gives, per protocol, size and mode, how long the processor took
to settle after interrogation or monitored item setup, how many points lack their initial value and how many processor operations
were dropped on backpressure. The spontaneous changes table has one row per rate. Process logs
are in `work/logs/`, and the first mismatches for a rate are in
`work/logs/mismatches-<protocol>-<size>-<mode>-<rate>.log`.

| Column | Source |
|---|---|
| Sent/s | Load generator: IEC 104 values sent, DNP3 events confirmed, or OPC UA changes submitted during the window |
| Processed/s | Processor `changesProcessed` over the window |
| End-to-end p50 / p90 / p99 ms | Processor `endToEnd`: driver receive time to the `realtimeData` write |
| Driver to processor p50 / p99 ms | Processor `sourceToRecv`: driver receive time to the processor reading it |
| realtimeData write p50 / p99 ms | Processor `bulkWrite` |
| mongod CPU % | Mean of `docker stats` samples during the window (100% = one core) |
| Drain s | Time for pending DNP3 confirmations and processor drain after the load stops |
| Dropped | Processor `droppedOnBackpressure` (historian, SOE or SQL queues full) |
| Wrong final values | Points changed during the step whose `realtimeData.value` differs from the last value sent, after the drain |

Latency measurement starts when the driver receives a value and includes MongoDB and data processor time.
When the IEC 104 driver's acquisition buffer (10,000 values) is full, the driver waits
for room and so slows the load generator ("Sent/s" below the target); it discards values only when the
buffer stays full for 10 s. Discarded values show as wrong final values when they were a point's last
change, and as points without their interrogated value.

## Alarm regression checks

The alarm management workflow runs on pull requests and pushes to `master`. It also accepts a seed on manual dispatch. Each matrix job has a fresh runner and can finish if the other fails. Run either suite from the repository root.

```sh
ALARM_TEST_SEED=182 node src/benchmark/alarm-checks.js fast
ALARM_TEST_SEED=182 node src/benchmark/alarm-checks.js replica
```

Use Node 26.15.0, npm, Git, Bash, Go 1.26 or later and a C compiler for the race detector. The replica job needs full Git history and requires identical server and AdminUI lockfiles at that revision. Append `--install` on a fresh checkout to run `npm ci` in the suite's packages. This replaces existing package installations. Omit it to use already installed dependencies. The replica job also requires Python 3.10+, Linux Docker host networking, the `mongo:8.0` image and a Chromium executable. Set `CHROMIUM` if the browser is outside `/usr/bin/chromium`. CI uses Google Chrome and the locked Playwright Core development dependency in this package.

- **Fast** runs link validation, formatting checks, vet and shuffled Go tests for the shadow engine and Go processor, the shadow race detector, the Node processor suite, LDAP and issue policy tests, syntax checks, read-only AdminUI lint and a production build. It also vets the shadow fault build. No MongoDB or Docker is needed.
- **Replica** builds MCP and AdminUI. It runs `node alarm-shadow.js --integration-only` with both processors on disposable telemetry and evidence replica sets. The run covers the fixed 16-sample trace per processor, interruption, journal repair, owner replacement, diagnostic checks and an input gap. It then runs the [fault injection](#alarm-fault-injection) matrix. It extracts the server and AdminUI of revision `74e6e5dc` from Git history, builds that viewer with this checkout's dependencies and runs the authenticated server regression suite with it as the older version with browser, Excel, CLI, MCP, migration, export and restore coverage. The harness generates synthetic accounts and private configurations and removes containers on completion. Keep `npm run alarm-shadow` separate for performance measurements.

### Replay a failure

The runner prints the Git revision, working tree state, trace path and replay command. Without an explicit seed it chooses an integer from 1 through 2147483647. The seed controls Go and Node test order. It does not fix random credentials, database IDs, wall time, process scheduling or ports.

Open `work/check-*/trace.jsonl` for the affected run. CI retains these traces for 14 days. The first line identifies the build and seed. Subsequent lines contain command boundaries and ordered test results, including failed test names and source frames when available. For replica scenarios, the trace includes shadow input batches, comparison results and the server test client's synthetic persona, request sequence, route and response status. Match overlapping requests by request number. Inspect the last started scenario on interruption. Refer to the job console for the assertion itself.

Use the recorded revision and Node version and run the recorded command with its seed. A dirty local run also needs the same uncommitted changes. The replay repeats the logical sequence. A race may complete in a different order. Preserve the original trace when retrying. Never upload the whole working directory, which contains temporary configs and process logs.

## Release 3 candidate

On an idle Linux x64 or ARM64 development host, install the dependencies for both alarm regression jobs above. Use Bash, GNU tar, sha256sum and a full Git checkout. Review the source tree for local settings first. Use the repository AdminUI public files, with no site overrides, environment files or custom build inputs. Keep the checkout unchanged throughout the run.

Before starting rc.5, use a different Linux host from the two unsuccessful L13 controls. Measure disk write latency first. Keep the Docker daemon and both storage directories fixed. Use absolute directory paths. Record the intended placement and run one independent control with `ALARM_SHADOW_PLACEBO=1 ALARM_SHADOW_PAIRS=15 node alarm-shadow.js`. Preserve the printed work directory. Do not repeat a failed control to obtain a pass.

Set `ALARM_HOST_CONTROL` to the absolute path of that run's `results.json`. Run `node alarm-host.js` in this directory to check it without starting any workloads. The command prints the sanitized measurements on success. All 60 accepted windows must be unambiguously at or above 1,960 updates/s. A completed benchmark can exit nonzero on separate latency comparisons. Only the independent confirmation uses the floor alone. The subsequent release run retains the full statistical gate.

The release script checks the saved evidence before running tests. The packager checks it again against both later measurements and includes `evidence/host-control.json` for offline replay. A SHA-256 fingerprint covers the Docker daemon ID, Docker root path and device and inode numbers of any configured bind directories. This detects accidental changes. It cannot prove physical disk isolation or verify that a different machine was chosen. The operator must verify those conditions separately.

Run `npm run alarm-release` here. The default seed is 185. Set `ALARM_TEST_SEED` to replay another order. The release command runs the fast and replica jobs sequentially, builds both UIs, runs an A/A control without the shadow reader and measures both processors with shadow off and on, then runs the paired API comparison over ten rounds with pooled request percentiles, viewer interactions, seven timing pairs and three heap pairs. The reference revision must be available locally. The command uses only disposable databases. Each 15-pair processor comparison takes about 16 minutes. Set `ALARM_SHADOW_EVIDENCE_DIR` to a writable directory on a device other than the Docker data disk to keep the evidence journal off the telemetry disk. Allow about an hour and inspect the per-step logs in the printed `work/release-*` directory if interrupted.

The versioned archive and its SHA-256 file stay in that directory. Extract into an empty directory and verify `SHA256SUMS` inside the version directory. Read `manifest.json` and the packaged README before evaluation. The packager checks all file hashes after extraction and confirms the native shadow executable and schema CLI reject missing configuration. It builds normal Go binaries with fault injection excluded. The optional replay patch uses a temporary Git index for selected source and test changes. It leaves the checkout index untouched. Keep unrelated edits out of release builds.

A failed functional suite stops assembly. A complete comparison outside tolerance produces a blocked archive and a nonzero exit. A regression flagged by the A/A control means the host is too noisy for the paired gate. The run is then inconclusive and the candidate stays blocked. rc.1 remains blocked on its five-pair screen and rc.2 on a median of per-round API p99. rc.3 uses the paired gate below and pooled API percentiles. Investigate every flagged metric before preparing a new candidate. From rc.4 the archive contains allowlisted numeric samples for every API, interaction, viewer and heap run. Keep unsanitized inputs, logs, local configurations and work directories private. Run `node evidence/compare-alarms.mjs --replay` and `node evidence/alarm-qualification.js` from the extracted version directory. They need only Node. A zero replay exit verifies that the measurements reproduce the saved decision, which can still be blocked. This command never installs, publishes or enables managed ownership.

### Combined rc.4 evidence review

Run `node alarm-review.js` from `src/benchmark` to replay the saved processor intervals, throughput floors and 13 API and viewer comparisons. The command checks the L9 checkout and archive runs, including the legacy reference, base revision, station viewer coverage, stage sequence, AM-1 through AM-3 and recovery timings. It compares the recorded archive digests. This mode needs only Node and the repository.

Run `node alarm-review.js --archive /path/to/isa18-2-3.0.0-rc.4.tar.gz` with the original archive, GNU tar and sha256sum to also verify the archive bytes, internal checksums, manifest, budgets and recorded measurements. The command uses a temporary directory and runs the repository comparator. It never starts a database or server.

Exit 2 means the evidence reproduced a blocked decision. This is the expected rc.4 result. Exit 1 indicates invalid inputs or a verification error. Exit 0 would indicate a consistent assessment candidate. None of these outcomes authorizes deployment. The command checks saved recovery evidence without repeating the crash test. Use `node --test alarm-qualification.test.js` for positive and negative fixtures.

## Alarm burst ledger

Run `npm run alarm-ledger` here on an idle Linux host with Git, Docker host networking, Go and the npm dependencies for this directory and `../cs_data_processor`. The command uses the Phase G disposable replica sets and installs `mongo_seed/b_create-db.js` in each fresh processor database. It accepts no external database. The fast suite includes the Docker-free oracle tests in `alarm-ledger.test.js`.

Go and Node.js each run three cases sequentially. Default change streams and batch lookup include shadow evaluation on the non-voting secondary with a separate evidence store. TTL queue polling checks queue inserts and legacy outputs only. Queue inputs remain ineligible for shadow enrollment.

Each case offers 16 bursts of 64 alternating updates to one inverted contact, targeting 50 ms between bursts. One input in eight has bad quality. Unique source timestamps identify transitions. The generator builds the expected ledger before load. After drain the harness replays MongoDB changes from the pre-load operation time through an end marker, checking each writer in commit order. This catches missing pairs and extra tails even when final values agree.

- Compare input point, timestamp, value, quality and clock validity. Check SOE text and quality, alarm inserts including active and acknowledgement state, and clears linked to the original insert by document ID.
- For shadow, compare captured sequence and conversion, decision order, qualification sequence, rule identity, revision, policy, generation and occurrence links. Verify projected raise and return sequences, active flags and acknowledgement state.
- Check the final point, outstanding alarm and audio group. Require all changes received and processed, zero errors and drops, complete latency samples for both insert streams and three seconds of stable counters after drain. A mismatch or timeout fails the command after the remaining cases run.

In the printed `work/capture-*` directory, compare each case's `samples.json`, `expected.json` and `actual.json`. The full `ledger.json` includes counters, histograms and time series. The smaller `summary.json` includes row counts, first differences, runtime versions and measurements. Keep raw logs and configuration local.

- `realtimeMs` covers the processor's point writes, which can coalesce updates. `persistenceMs` measures each SOE and alarm insert from the batch send timestamp to MongoDB change event wall time on the same host. Synthetic source timestamps never enter these durations.
- `handledPerSecond` divides the input count by time through the first stable drain observation, excluding the three-second confirmation. `drainMs` starts at the end of the offer window. Neither metric estimates steady-state capacity.
- RSS and backlog peaks are sampled at burst boundaries and roughly every 100 ms during drain. Processor backlog counts offered minus processed inputs. Writer queues, shadow capture lag and pending projections are separate. Database snapshots report logical data, allocated storage and index bytes, excluding replication and the oplog. Allocation can lag writes.

Use the paired isolation check separately to assess processor impact. This single-contact burst deliberately stresses ordered writes and has no shadow-off control.

## Alarm fault injection

Run `npm run alarm-faults` here with the alarm burst ledger prerequisites. The command builds the shadow engine with `-tags shadowfault` and the Go processor, and runs the Node.js processor from source. It uses the Phase G disposable replica sets. It lowers `transactionLifetimeLimitSeconds` to 5 on the evidence replica set only, so an orphaned journal transaction aborts quickly. It accepts no external database.

`SHADOW_FAULT=point[@n]` makes the test binary exit with status 86 at the nth hit of `capture`, `commit`, `journal`, `publish` or `timer`. Appending `:pause` holds it there until the file named by `SHADOW_FAULT_RELEASE` exists. Release builds ignore both variables.

For each processor, eight scenarios each start with an empty evidence store. Crash scenarios first commit eight samples with a clean engine, then fault the next eight and restart. Handover scenarios pause the old leader at commit or publication, start a successor, then release the old leader. The timer scenario uses a five-second on- and off-delay with a crash while pending and another at maturity. A write to an unenrolled point advances the reader's majority time.

- Inject extra decisions against drained and pending checkpoints, invalid delivery counters, a missing tail and a hole beyond the first projection batch. Require refusal before capture, unchanged evidence and cursor, and exact replay after repair.
- After recovery, compare captured inputs, decisions and occurrences with the K2 oracle. Reject duplicates, gaps, reordering and any acknowledged occurrence.
- Check that the lost batch is invisible after a crash before commit. Expect `PENDING_DELIVERY` after a crash before publication and a superseded exit with an unchanged store from a released old leader.
- Check that each delayed decision carries its logical deadline and fires once. Require zero processor errors and drops.

The printed `work/capture-*` directory keeps `faults.json` and the engine logs. Each scenario stops its remaining shadow processes so a surviving stale leader cannot affect the next one. A failed scenario fails the command after the rest run.

## Alarm capture experiment

Run `npm run alarm-capture` here with npm dependencies installed in this directory and in `../cs_data_processor`, a working Go toolchain and Docker. The command builds the Go processor, starts a private MongoDB 8.0 replica set on a random loopback port and exercises the two real processors separately. It accepts no external database or configuration. Each invocation keeps the binary, per-case config, logs, SQL output and successful `results.json` under a fresh `work/capture-*` directory. It removes its own container on normal exit or assertion failure.

- Each processor handles the same inverted digital contact burst through default change streams, batch lookup and queue polling. The three modes use independent databases. Detailed UPD logs expose the converted values submitted to the writer. Compare them with source-stamped SOE and occurrences, the final point, beep requests and reserved point −1. The summary starts unacknowledged. Returning to zero leaves that obligation outstanding.
- After processor shutdown, a separate reader replays raw operations into experiment-only collections. Verify the source payload and sequence against the generator, abort a transaction, reopen at the committed cursor, change ownership, reject the previous owner and compare the original collections before and after. One case forces a new election term on the same replica member.
- The experiment deliberately exhausts a 16 MiB oplog and deletes queue rows to simulate expiry. It uses two-second storage checkpoints to make rollover practical. A second reader first confirms the two withheld inputs. Resuming must fail with MongoDB code 286 while the saved checkpoint stays unchanged. A separate delayed insert tests the default polling window predicate.
- Recovery drains 2,048 already committed samples in batches of 128. Logical storage excludes indexes, oplog, journal and replication. The hourly extrapolation assumes 1,000 retained samples/s. Batch commit percentiles cover the durable transaction. Live p95 measures from source write acknowledgement to capture commit on a warm cursor for 32 individual inputs. These are local feasibility measurements. They do not measure viewer or API response times.

The reader supports only this fixture's fixed generation and inversion. Never use it to enroll points or publish live alarms.

## Phase G processor isolation check

Use `npm run alarm-shadow` here with the same prerequisites as the capture experiment and Docker host networking. It builds a fresh Go processor and shadow executable, runs the Node.js processor from source and creates three private loopback MongoDB 8 containers. The source primary and non-voting secondary stay up for both legs. A separate replica set holds synthetic evidence. All containers share this development host, so disk and CPU contention remain measurable. The comparison excludes the cost of adding a replica member.

Each processor runs the Phase F contact trace with a shadow restart after input 8. The oracle checks each original source timestamp, corresponding legacy value, invalid quality, expected alarm state and the approved revision. The shadow rule raises six valid ON demands. Legacy generates sixteen rows including OFF and invalid updates. Expected differences are intentional. A missing input, unexpected shadow decision or legacy discrepancy fails the check. The harness restores the journal with one occurrence present and the delivery counter rewound, verifies exact projection recovery, supersedes the running leader and verifies stale writer rejection. A partial source mutation at the end must halt capture without advancing the accepted sample count.

The harness runs the [shadow diagnostics](../alarm-management-go/README.md#read-only-diagnostics) outside measurement windows. It checks an empty store, verifies the probe leaves a saved checkpoint unchanged, alters an occurrence, rewinds delivery, removes a journal entry and checks failure accounting before recovery. It also verifies the successor identity and terminal gap report. No probe runs in the timed legs.

For each processor, 15 pairs alternate which leg runs first. Set `ALARM_SHADOW_PAIRS` to select 15–100 pairs. Set `ALARM_SHADOW_PLACEBO=1` for an A/A control: the shadow reader stays stopped in both legs. Set `ALARM_SHADOW_EVIDENCE_DIR` to bind the evidence replica set's data to a fresh directory there, for example on a separate SSD. The harness removes the directory afterwards. Each leg resets metrics, warms up for one second, waits at least 400 ms for all 2,000 warm-up inputs to finish, resets metrics again and sends 260 bursts of 100 updates spaced 50 ms apart. One inverted contact is enrolled and 99 analog points generate unrelated traffic. Synthetic process instances disable communication-status tags in both legs to keep their periodic writes out of the counts. Source batches use acknowledged writes without waiting for a journal flush. The shadow ledger uses majority transactions.

`work/capture-*/results.json` records each window, its CPU and pressure-stall deltas, and the paired summary. The sustained rate counts processed updates from burst 20 to the end of the offered window, so filling an empty pipeline is not charged as lost throughput. `windowRate` keeps the full-window count for reference. Final handled counts include drain. End-to-end p50 and p99 use processor source-to-realtime-write histograms in milliseconds. Receive p99 covers source-to-processor arrival. Every leg must handle all 26,000 updates with correct final values, zero backpressure drops and zero errors. Each window must offer at least 1,980 updates/s. Below that the load generator fell behind and the window says nothing about the processor: the harness repeats the whole pair in the same order and records the rejected windows under `rejected`. More than three repeats per processor fail the run. Every accepted window must sustain at least 1,960 updates/s. A low processed rate never justifies removing a pair.

From rc.5, `timingVersion` 1 retains monotonic request and response offsets in milliseconds and the processed counter at each existing probe. The first probe follows 2,000 offered updates. The last follows the final burst slot. `durationMs` spans the full timed send. Both offered and sustained rates use unrounded values. The sustained estimate divides completed work between probes by the request-to-request duration. `rateLow` uses the longest possible interval from first request to final response. `rateHigh` uses the shortest from first response to final request. These bounds cover probe timing only. They assume each counter was sampled during its request.

A rate range wholly below 1,960/s fails the window. A range straddling the floor is inconclusive and blocks qualification. The paired statistics still use request-to-request estimates. `backlogDelta` is the number offered between probes minus the number processed in that interval. A positive value means outstanding work grew during the interval. It does not measure persistent loss or the alarm writer queue. Final drain checks remain separate. All accepted and rejected timings are replayed. Historical rc.4 results retain their original rounded-rate method. The two probes are 12 seconds apart, so a miss needs about 240 ms more processing lag at the second probe or a sustained loss of more than 2%. Reports before L13 sent 80 bursts with probes three seconds apart, where 60 ms was enough. See [L12](../../isa18-2_plan/phased-implementation.md#l12-storage-diagnosis) and [L13](../../isa18-2_plan/phased-implementation.md#l13-longer-throughput-window) in the implementation plan.

Set `ALARM_SHADOW_TELEMETRY_DIR` to put the data files of both telemetry members in fresh directories there. `storage` in the results records `docker`, `directory` or `memory` for each replica set. A tmpfs path such as `/dev/shm` separates disk stalls from other delays. The release decision refuses memory-backed telemetry, and the control and shadow runs must use the same placement.

The paired gate introduced in rc.4 pairs adjacent windows and calculates the Hodges-Lehmann estimate from all Walsh averages of the log ratios. For each processor and metric it inverts the Wilcoxon signed-rank distribution. Each tail uses 0.05 divided by 16 for simultaneous two-sided coverage across eight metrics under the paired model. Compare unrounded endpoints with the original limits. Rate needs a lower bound of at least −2%. End-to-end p50, p99 and receive p99 each need an upper bound at most +20%. An interval wholly beyond the budget fails. An interval crossing the limit is inconclusive. A missed absolute floor fails the measured run. Any nonpassing A/A control makes the processor comparison inconclusive. Only a pass on every gate permits assessment. The processors expose only percentiles, so pooled histograms are unavailable. Single host stalls of several hundred milliseconds fall at random on either leg. With five pairs they moved the median of per-window p99 beyond 20% in an A/A run. These proposed screening thresholds do not establish production equivalence or maximum throughput. Repeat with the intended site enrollment and traffic before considering deployment.

## Phase H acknowledgement load

Install the Phase G prerequisites and the realtime server dependencies. From `src/server_realtime_auth` run the following command alone.

```sh
ALARM_MANAGED_BENCH=1 node --test --test-name-pattern='managed processor isolation' alarm-regression.js
```

Both legs run the Phase G reader. A fourth disposable MongoDB container and an authenticated test server stay available throughout. The loaded leg samples up to 20 recent completed shadow occurrences newer than the previous sample once per second. It copies those rows to a private ledger, lists them, prepares a selection and confirms it. This sampling generates load only. It cannot be used for reliable delivery or live migration. The benchmark checks the receipt count and records `managedAcks` per loaded window. No writes go from the acknowledgement service to the source or evidence store.

Each Phase H leg uses 160 bursts over eight seconds, or 16,000 updates, to reduce the share of a window occupied by a pending processor batch. Use the Phase G thresholds and metrics above. The same host still shares CPU and storage across containers. This comparison isolates incremental action traffic at the specified cadence and enrollment. It excludes reader startup, live ownership, viewer refresh traffic and hardware audio.

Add `ALARM_AUDIO_BENCH=1` to the Phase H command to exercise position audio. The private fixture includes a legacy station generation and one desk. The loaded leg requests an overview and silences the current generation before preparing and acknowledging each batch. Results include `silences` and `managedAcks`. This measures combined API traffic against the idle laboratory, excluding sound hardware and browser rendering.

Use `ALARM_TRANSFER_BENCH=1` with `ALARM_MANAGED_BENCH=1` for H6. Each loaded window performs one complete private writer transfer on a separate fixture point in addition to the H5 workload and records `transfers`. It excludes a live processor or engine handover.

Use `ALARM_CONFIG_BENCH=1` with `ALARM_MANAGED_BENCH=1` for H5. This includes the H4 workload and one authenticated configuration inspection of the fixture point per batch. Confirm positive `inspections` counts in every loaded window. The point has a baseline and no effective revisions. This measures a clean point comparison and excludes deployment, drift writes and continuous monitoring.

Use `ALARM_CONTROL_BENCH=1` with `ALARM_MANAGED_BENCH=1` for the Phase H4 comparison. This includes the audio workload and adds a bounded shelf and manual unshelve per batch on an independent private definition. Each loaded window records `controlActions`. It measures the combined workload against the idle laboratory and excludes live suppression and deadline workers.
