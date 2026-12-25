# DOX: src/alarm-analytics — Alarm Analytics Logic and Simulator (Go)

## Purpose

Chatter control, alarm incident correlation and the simulator that scores both. Development tool only: no
service, not part of any installer, image or build script. `README.md` is the user reference.

## Ownership

- Owns the logic (`internal/chatter`, `gate`, `correlator`, `topology`, `network`), the simulator (`internal/sim`, `processor`, `pipeline`, `score`), `cmd/simrun` and `tools/`
- The scripted outstation is `iec104loadgen` of [iec60870-5](../iec60870-5/AGENTS.md)

## Local Contracts

- The feature must never add load to the data processors or MongoDB change streams, and a suppressed point must reduce it: detection reads PostgreSQL, throttling happens in the driver. Do not add detection of frozen sensors
- Logic packages are pure: explicit clock, no database, no goroutines. They never read `sim.Answer`; only `internal/score` does
- The scenario generator computes trips from `internal/network`. It must not use `internal/topology` or group closeness, or the correlator would be tested on its own assumptions
- Same seed, same result: never let map iteration order reach an output (`simrun report` and `TestRepeatable` check it)
- `internal/processor` models the alarm rules of [cs_data_processor-go](../cs_data_processor-go/AGENTS.md) (`process.go`, `limits.go`). After a change there, update it and run `tools/run-chain.js`
- `internal/chatter/batches.sql` and `Aggregate` must give the same result; `tools/run-chain.js` compares them
- Tune on the `demo` site without the scenarios marked `HeldOut`, and never with the default seeds of `report`. After looking into a run of those seeds to change the logic, move the default to new seeds
- Report targets that fail as they are. Do not weaken a scenario or a target to make one pass
- `tools/` only uses containers with its own label, on loopback ports, and takes no server address. Never add one. Everything it writes goes under `work/` (gitignored)
- Svedala data comes from the committed demo seed (ReliCapGrid, CC BY-SA 4.0): keep the attribution in the README

## Work Guidance

- The gate is generic (`Gate[T]`), to be shared by the drivers

## Verification

- `go vet ./... && go test ./...` (about 25 s)
- `go run ./cmd/simrun report`
- `node tools/run-chain.js --scenario trip-poor-times --seed 7` (real time, needs Docker)
- `node tools/load-signals.js`

## Child DOX Index

None.
