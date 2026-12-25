# Alarm analytics

Logic to suppress chattering points and to group the alarms of one event into an incident, with the
simulator that tests it. **This is a development tool for now:** there is no service yet, no driver uses
the gate, and nothing here is installed.

No real plant data is available, so every result comes from simulated scenarios. They show that the logic
does what it should on a described event. They cannot show how often such events happen in a real plant.

## Logic

| Package | What it does |
|---|---|
| `internal/chatter` | Counts the changes of each point in a sliding minute, from `hist` rows. Decides the level: throttled (one value per 10 s), shelved (one per minute and no alarms), released after 10 quiet minutes. Protected points are only reported. `batches.sql` is the detection query. |
| `internal/gate` | Throttle for a protocol driver. The first change passes at once, the newest value is held and always sent when the interval ends. |
| `internal/correlator` | Groups alarms by closeness in time and in the topology, and proposes up to three causes with their reasons. |
| `internal/topology` | How close two points are: from `group1/2/3`, from an equipment model, or from a CIM network. |

A point is protected when it has priority 0, is a protection event (`isEvent`), has a command, or is the
input of a calculation, a soft-PLC or a CIM-EMS binding.

## Simulator

A scenario is a seed plus a list of samples with an answer: which points chatter, which alarms belong to
which trip, and what caused it. The logic never reads the answer. Trips are computed from a network (what
loses supply when breakers open), never from the links the correlator uses.

Two sites are used, both read from the demo seed files in `demo-docker/`:

- `demo`: the points of the demo database with a small network written by hand, partly invented
  (`internal/sim/data/demo-network.json`).
- `svedala`: the CIM network of the CIM-EMS demo, with simulated protection, supply and communication
  points. The model is from the ReliCapGrid project, under CC BY-SA 4.0.

```bash
cd src/alarm-analytics
go run ./cmd/simrun list                     # the scenarios
go run ./cmd/simrun report                   # every scenario against the targets, a few minutes
go run ./cmd/simrun score --scenarios trip-two --seeds 50
go run ./cmd/simrun chatter --mode observe
go run ./cmd/simrun show --scenario trip-supply --topology cim --seed 3 --alarms
go run ./cmd/simrun tune                     # search better correlator weights
```

`report` ends with an error when a target fails. Some do, see [Known limits](#known-limits).

`tune` uses the `demo` site only, without the scenarios marked `[kept aside]` in `list`. Do not tune with
the default seeds of `report` (from 20001).

### The real chain

```bash
(cd ../benchmark && npm install)             # once: the MongoDB client
(cd ../process_pg_sql && npm install)        # once
node tools/run-chain.js --scenario trip-chatter --seed 3
```

Plays a scenario in real time, about 6 minutes, through the IEC 104 load generator, `iec104client`,
MongoDB, `cs_data_processor` (Go), `process_pg_sql` and TimescaleDB. It then compares `alarmsData`,
`hist`, the final values and the detection query with the memory model, which must agree. It does not apply
suppression, since no driver has the gate yet. Results and logs stay in `work/`.

### Long histories

```bash
node tools/load-signals.js --pairs 50 --days 30
```

Generates pairs of analog signals that measure the same quantity, some with added noise, spikes, a clock
error or a drift, and loads them into the `hist` table. The answers are in `work/signals/answers.jsonl`.
The detectors for these faults do not exist yet.

Both tools need Docker and Go. They use only their own containers, on loopback ports, and accept no server
address.

## Known limits

- **Flood of unrelated alarms** (60 per minute): the trip is found, but unrelated alarms of the same
  station enter its incident, and some false incidents appear.
- **Groups alone** cannot join stations: a trip that affects four stations gives up to four incidents.
- **Two trips less than about a second apart** on connected equipment can become one incident.
- **A slow oscillation of an analog across a limit**, below 60 changes per minute, is not throttled.
- `hist` keeps one row per tag and millisecond. When the processor is behind, fast changes of one tag can
  be processed in the same millisecond and only one row stays, so the count can be a little low.
