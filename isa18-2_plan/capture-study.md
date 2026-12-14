# Phase F capture decision

**Proceed to an isolated Go shadow engine for supervised inputs with complete source updates. Keep every point under legacy authority.** The experiment establishes that an independent cursor can recover this fixture within MongoDB history. The benchmark reader is a Node.js experiment. No runtime publisher, enrollment switch or production checkpoint was added.

## Evidence

Run `npm run alarm-capture` in `src/benchmark` following its README. The recorded run is in `phase-f-results.json`. Keep raw results for each run because disk scheduling and checkpoint timing affect these measurements.

The generator sends 16 alternating updates to a supervised digital contact with inversion, a common acquisition time, distinct source timestamps and two invalid samples. An outstanding alarm is present at the start. Both Go and Node.js produced 16 converted values, 16 SOE rows, 16 unacknowledged occurrences, 16 beep requests and a final value of zero in each mode. All occurrences were inactive at the end. Reserved point −1 retained the priority-zero beep for LAB. The writer coalesced updates, including system points. Its merge counter is not a count of lost transitions. This checks the audio request and projection only.

The reader stores the original payload and converted value with a fixed point generation, configuration revision, stream token and contiguous sequence. In each fresh database one source and one point form a partition. Commit the rows and checkpoint in one majority-journaled transaction conditional on the prior sequence and leadership epoch. Resume after the last committed event token. Never advance to the end of a fetched batch before committing its rows.

- Aborting immediately before commit left zero rows and the original cursor. Reopening yielded identical event identities. Reopening after commit resumed at sample 5. A stale owner failed to commit its buffered rows after an epoch change. All six replays reproduced the 16 expected inputs and left the point, SOE, occurrence and audio documents unchanged.
- A forced single-member stepdown and re-election changed the database term during recovery. Reader interruption used cursor disposal and transaction abort. Multi-host failover, process termination during an uncertain commit, and partitions remain qualification tests.
- A second observer confirmed inputs 17 and 18 before forced queue deletion and oplog rollover. Both together returned the contact to its prior state. Every resume failed with history-loss code 286 and the checkpoint remained at 16. The generator supplies the exact missing count. A real expired token alone cannot supply that count. Halt the affected partition, preserve outstanding obligations, report coverage unknown and require reconciliation before restarting.

## Source eligibility for shadow

| Source | Evidence and restriction |
|---|---|
| Standard and batch lookup | Both consume the same raw update operation. Use the full `updateDescription.updatedFields.sourceDataUpdate` from each event in stream order. A lookup can return a later value. Restrict the first adapter to validated whole-payload updates with a versioned point binding and verified conversion. |
| Queue | Watching inserts retained the queue ID and stream order. A two-second late insert escaped the default one-second overlap predicate but appeared on the insert stream. Exclude polling. Keep queue enrollment disabled until late acquisition versus commit order, producer retries and TTL recovery are specified. |
| Other paths | Exclude partial updates, replacements, calculated and system points, historical backfill and unversioned configuration changes. Require an explicit adapter and parity trace before each is admitted. |

A token distinguishes database operations. It cannot identify an upstream retry recorded as a new operation or detect input lost before MongoDB. Phase G must bind generations and conversion revisions at the input boundary, test analog scaling, invalid quality, inversion, repeated timestamps and mode changes, and expose cursor age and retention headroom. Never infer completeness from the latest point or rely on the processor's in-memory resume state.

## Capacity and architecture

The separate reader drained 2,048 pending inputs per trial in 16 transactions of 128. Each sample added one journal row and 1/128 of a checkpoint write, or about 2.008 total logical document writes including the source. Single-input transactions instead add two writes. The peak backlog is imposed by the fixture and gives no upper capacity bound.

| Input | Replay samples/s | Batch commit p95 ms | Live capture p95 ms | Logical MiB/hour at 1,000/s |
|---|---:|---:|---:|---:|
| Standard | 3,789 | 22.31 | 14.42 | 1,346 |
| Batch lookup | 4,256 | 20.08 | 15.09 | 1,346 |
| Queue inserts | 4,290 | 22.99 | 14.85 | 1,474 |

Live capture covers 32 serial source acknowledgements through durable capture on a warm cursor. Storage excludes indexes, oplog, replication and filesystem costs. No new input arrived during backlog drain. The two update trials use identical reader code. Their difference illustrates run variability. Size retention with ongoing peak traffic and the longest supported outage before proposing managed use.

**Dedicated Go service.** One owner implements sequencing, timers, fencing and recovery for either processor. This adds a deployment, MongoDB reader, journal capacity and conversion parity tests. Independent checkpoints keep replay away from legacy SOE, history and audio. Bound batch age as well as size so a quiet point cannot wait indefinitely.

**Embedded alternative.** Both processors already have converted values, which saves another conversion and read. Embedding would require two equivalent durable state machines and recovery paths, or a shared service plus two durable publishers. Synchronous writes would put the measured commit cost on the processing path. An in-memory handoff would reopen the crash gap. Reject both embedded variants for G.

**Phase A4 comparison.** Neither topology has an integrated runtime build yet. The independent reader leaves viewer requests and acknowledgement handling untouched but competes for database resources. Embedding also risks blocking the processor writers. Capture timings cannot establish API or viewer parity. Before enabling any live ownership, repeat at least three alternating pairs on the same host with capture active, applying the A4 limits of 20% latency, 10% heap and query work, unchanged plans and acknowledgement targets, and zero extra legacy issue requests. Stop progression on a breach.

**Revised engineering estimate.** Allow 6–9 developer-weeks for G with one supervised adapter, including 2–3 for conversion parity and bindings, 2–3 for durable evaluation and recovery, and 2–3 for shadow comparison and load tests. Budget another 2–4 for queue ordering and replay if required. These planning ranges exclude site commissioning, live publication and multi-site validation. Re-estimate after analog parity and sustained load results.
