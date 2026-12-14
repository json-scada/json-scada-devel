# ISA-18.2 planning materials

## Purpose

- Keep the implementation proposal, workflow and UI mockups together for design review.

## Ownership

- This folder owns the proposal and illustrative assets. Runtime contracts remain with their source components.
- `phased-implementation.md` is for software developers. Organize phases around repository components, dependencies, interfaces, tests and merge criteria. Map them to section 10 of the main plan, which owns the broader site rollout.

## Local Contracts

- Alarms Viewer serves realtime operation. Alarm Management has its own UI for asynchronous investigation, corrective work and verification.
- Reporting or resolving an issue must leave live alarm state unchanged. Acknowledgement and return to normal must leave investigation status unchanged.

- Phase E records policy references and responses per definition revision. Keep the effective pointer untouched during staging. Report assessments as retained occurrence evidence with unknown delivery coverage.

## Work Guidance

- Keep occurrence IDs, issue references, times, example metrics and role boundaries consistent across the walkthrough, plan and visuals.
- Use synthetic examples. Keep these materials independent of any live SCADA installation.

## Verification

- Phase H evidence must distinguish private test acknowledgements from live ownership. Measure both unchanged processors with identical shadow capture in each leg. Keep any latency or throughput regressions visible and leave live activation disabled.
- `alarm-benchmark.json` records the Phase A reference environment, measurements and proposed comparison tolerances. Reproduce the fixtures and comparison method in phase A before evaluating another build.

- Run `node docs/check-links.mjs` from the root after Markdown changes. Check local plan references separately because the checker covers tracked Markdown only.

- Phase C uses the authenticated browser regression in `src/server_realtime_auth/alarm-regression.js` for the AM-142 walkthrough. Keep its source counts and independent review checks aligned with the visual examples.

- Keep `release-1.md` and `phase-d-results.json` together. Use `tools/compare-alarms.mjs` in AdminUI with fresh paired measurements. Keep the Phase A reference separate from candidate results.

- Keep the Phase F decision in `capture-study.md` aligned with `phase-f-results.json` from `npm run alarm-capture` in `src/benchmark`. Separate fixture recovery from production qualification.

- Keep Phase G measurements tied to the tested enrollment and offered load. Report both processor implementations, shadow-off and shadow-on latency and throughput, and any regressions. Never infer zero production impact from a local comparison.

## Child DOX Index
