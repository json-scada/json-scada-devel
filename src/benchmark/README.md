# Realtime data path benchmark

Automated throughput and latency benchmark of the {json:scada} realtime data path:

```
iec104loadgen --IEC 104--> iec104client --MongoDB--> data processor --> realtimeData, hist, soeData
```

The runner starts a throwaway MongoDB replica set in Docker, seeds the {json:scada} schema and one
IEC 104 connection with the requested number of tags, then for each mode steps the load generator
through the requested rates and records what the data processor achieved.

## Requirements

- Docker, with permission to run containers on the host network (Linux)
- Go (builds `iec104client`, `iec104loadgen` and the Go data processor into `work/bin`)
- Node.js 20+; run `npm install` here once
- For `--processor node`: `npm install` in `src/cs_data_processor`
- Free local ports: 27117 (mongod), 2406 (IEC 104), 2407 (load generator control), 8091 (processor metrics); all can be changed

## Usage

```bash
cd src/benchmark
npm install
node run-benchmark.js                 # 10k, 50k, 100k, 200k tags; both modes; 1k-10k values/s
npm run quick                         # 10k tags, 2k values/s, short windows (smoke test)
node run-benchmark.js --sizes 50000 --modes queue --rates 5000,15000 --processor node
```

| Option | Default | Meaning |
|---|---|---|
| `--sizes` | `10000,50000,100000,200000` | Tag counts; each gets a fresh database |
| `--modes` | `changestream,queue` | `changestream`: the driver updates `realtimeData.sourceDataUpdate` and the processor reads the change stream. `queue`: the driver inserts into the TTL `sourceDataQueue` and the processor polls it (`JS_IEC104_SOURCE_DATA_QUEUE=1`, `JS_CSDATAPROC_SOURCE_QUEUE=true`) |
| `--rates` | `1000,3000,6000,10000` | Values per second the load generator sends, in steps |
| `--duration` | `30` | Measured seconds per rate |
| `--warmup` | `10` | Seconds at the new rate before measuring |
| `--digital-pct` | `20` | Share of digital points; the rest are analog |
| `--processor` | `go` | `go` (`src/cs_data_processor-go`) or `node` (`src/cs_data_processor`) |
| `--mongo-image` | `mongo:9.0` | MongoDB image |
| `--cache-gb` | `2` | WiredTiger cache size |
| `--mongo-port`, `--iec-port`, `--control-port`, `--metrics-port` | `27117`, `2406`, `2407`, `8091` | Local ports |
| `--settle-timeout` | `900` | Maximum seconds to wait for the processor to go idle |
| `--workdir` | `work` | Binaries, logs, SQL output, results |
| `--container` | `jsbench_mongo` | MongoDB container name (removed and recreated) |
| `--keep` | off | Leave the last MongoDB container running for inspection |
| `--skip-build` | off | Reuse the binaries in `work/bin` |

Environment variables `JS_CSDATAPROC_*` and `JS_IEC104_*` are passed to the processor and the driver
(for example `JS_CSDATAPROC_HIST_WRITERS=2`) and are listed in the report. The runner sets
`SOURCE_QUEUE`, `SOURCE_DATA_QUEUE`, `METRICS_PORT` and `SQL_FILES_PATH` itself.

## What a run does

For each size:

1. Starts `mongod` in Docker with the settings of the Docker image (`supervisord.conf`), initiates the
   replica set and loads `mongo_seed` (`b_create-db.js`, `realtime_data.json`).
2. Inserts the driver instance, connection 81 (`BENCH`, general interrogation once a day) and the tags,
   shaped like the driver's auto-created tags (`kconv1` 1, `kconv2` 0).

For each mode:

1. Starts the load generator, the processor and, once the processor reports `processActive`, the driver.
2. Waits for the general interrogation to be sent and processed, then compares every point's
   `realtimeData.value` with its interrogated value.
3. For each rate: sets the rate, waits `--warmup` seconds, resets the processor metrics, measures for
   `--duration` seconds while sampling mongod CPU, stops the load, waits until the processor is idle
   (drain time) and compares `realtimeData.value` with the last value sent for every point that changed
   during the step (from the rate change to the end of the drain).

The load generator picks random points; analog values drift by up to ±1 per change and digital points
toggle. Sends wait for room in the IEC 104 window, so when the driver cannot keep up, "Sent/s" falls
below the target.

## Results

Each run writes `work/results-<time>.md` (two tables) and `.json` (all fields plus settings), and prints
them. The interrogation table gives, per size and mode, how long the processor took after the
interrogation ended and how many points lack their interrogated value. The spontaneous changes table
has one row per rate: Logs of every process are in `work/logs/`; the first mismatched points of a rate are
in `work/logs/mismatches-<size>-<mode>-<rate>.log`.

| Column | Source |
|---|---|
| Sent/s | Load generator: values sent during the window |
| Processed/s | Processor `changesProcessed` over the window |
| End-to-end p50 / p90 / p99 ms | Processor `endToEnd`: driver receive time to the `realtimeData` write |
| Driver to processor p50 / p99 ms | Processor `sourceToRecv`: driver receive time to the processor reading it |
| realtimeData write p50 / p99 ms | Processor `bulkWrite` |
| mongod CPU % | Mean of `docker stats` samples during the window (100% = one core) |
| Drain s | Time for the processor to finish after the load stops |
| Dropped | Processor `droppedOnBackpressure` (historian, SOE or SQL queues full) |
| Wrong final values | Points changed during the step whose `realtimeData.value` differs from the last value sent, after the drain |

Latencies are measured from the driver's receive time, so they include MongoDB and the processor but
not the IEC 104 link. Values the driver could not write never reach the processor: the driver's
acquisition buffer holds 10,000 values (`DataBufferLimit`) and discards the rest, at detailed log level
only. They show as a lower "Processed/s", as wrong final values when they were a point's last change,
and, for an interrogation larger than the buffer, as points without their interrogated value.
