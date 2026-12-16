# Alarm management shadow engine

## Purpose

Evaluate approved supervised alarms independently of realtime operation.

## Ownership

- `diagnostics.go` owns one-shot read-only shadow readiness. Use the evidence replica alone and bounded snapshot lookups. Never emit tag, occurrence or token identifiers. Persist leader identity, commit freshness and projection failures only on the fenced private checkpoint.
- `engine.go` owns deterministic transitions and deadlines. `source.go` verifies immutable register references and decodes original change events. `store.go` owns epoch fencing, the checkpoint, input ledger, decisions and private projections. `main.go` controls the two clients and capture loop. `fault.go` (build tag `shadowfault`) owns K3 crash and pause points. `nofault.go` keeps release builds free of them.

## Local Contracts

- Keep the manual deployment instructions in `README.md` aligned with the separate `alarm-shadow` platform build targets, profile and credential-free templates. Require operator intervention after exit.
- Keep the engine opt-in and outside both processor executables. Protect processor latency and throughput. Require a dedicated non-voting priority-zero secondary, a distinct replica set for all writes and bounded batches. Never fall back to primary reads.
- Never publish live state, alarms, audio, actions or notifications. Halt on evidence gaps. Preserve prior obligations and the last contiguous resume token.
- Freeze a single manifest per store. Fence every commit by epoch and checkpoint version. Project only committed decisions. On startup verify the journal maximum, delivered suffix and entire pending sequence before replay. Bound each projection by the committed serial and publish the delivery cursor only after commit.

## Work Guidance

- Never package or deploy a `shadowfault` build. Name a new fault point after the pipeline boundary it interrupts and cover it in `src/benchmark/alarm-faults.js`.
- Keep event-time evaluation reproducible across restart. Test changes to conversion or thresholds against both legacy processors and explicitly classify differences.

## Verification

- Run `go build -o /tmp/alarm-shadow .`, `go vet ./...`, `go vet -tags shadowfault ./...` and `go test ./...` here.
- Run `npm run alarm-shadow` in `src/benchmark` on a Docker host. Review paired latency, throughput, lost inputs and final values before accepting changes.

## Child DOX Index

None.
