# JSON-SCADA Admin UI

Single-page web application for operating and configuring JSON-SCADA: real-time
data and events, SVG synoptic displays, point and protocol configuration, user
and role management, and driver process control.

Built with Vue 3, Vuetify 4 and Vite, and served as static files by Nginx from
`src/AdminUI/dist` (see `conf-templates/nginx_http.conf` and
`nginx_https.conf`). All API calls go to the realtime web server
([`src/server_realtime_auth`](../server_realtime_auth/README.md)) through JWT
authentication.

Requires Node.js (see the repository `README.md` for the supported version) and
npm.

## Alarm reporting and investigation

The [authenticated server guide](../server_realtime_auth/README.md#asynchronous-alarm-issues) describes both opt-in switches and role grants. The default installation keeps the realtime viewer unchanged.

1. In Alarms Viewer use the flag beside a row to report it. In Aggregated mode select one occurrence. Check station, tag, value and time before submitting. The attached window covers the 24 hours ending at that occurrence. Reporting does not acknowledge or silence the alarm.
2. Add a category and optional note. With management access you can attach the report to a matching open case. After an uncertain response, use Refresh to look up the receipt before retrying. A pending draft can be resumed from the viewer toolbar in the same tab while the session remains authorized and session storage is available.
3. Open the receipt in a new tab or use Alarm Management under Engineering. Filter by exact station, tag or reference. Counts and the update timestamp describe the last query. Refresh to see new cases. Triage assigns an investigator, an independent reviewer, urgency and a due date.
4. The investigator records a baseline, findings, verification criteria and work type. The reviewer approves an external work reference or returns the case with the next action. Work is carried out separately.
5. Record the result, functional test, baseline end, completed observation interval and review date. The baseline uses the same duration as the observation interval. Inspect both timelines and document continuity, delivery and impairment checks before verifying. A return keeps the reason in history. Administrative closure records a disposition without claiming improvement.

## Alarm performance

Open **Engineering → Alarm performance** with the audit grant and the [performance API](../server_realtime_auth/README.md#alarm-performance-api) enabled. Enter an exact station or position and select **Refresh**. Compare the window, version and source offset when more than one calculation covers the same period. Dates use the browser’s local time. The CSV uses UTC.

**Open** shows eligible ten-minute intervals, flood time, unknown coverage, cycle counts, acknowledgement delay and impairment exposure. A dash means the statistic is unavailable. Review coverage before interpreting counts. The presentation list includes observed demands even in intervals excluded from workload statistics. **Export CSV** downloads the complete interval series for this calculation.

With management and reporting enabled and the reporting grant, choose **Report issue** on a presentation, add an optional note and confirm. Retry with the same note after an uncertain response. The case retains the original evidence when later data arrives. Managed occurrences have no legacy point baseline for automatic verification. Administrative closure remains available.

### Audit bundle

With Alarm Management and the register enabled, open a calculation and choose **Audit bundle**. The JSON contains the report summary, timeline, delivery outcomes, register decisions, configuration changes and linked case history. Read `payload.gaps` before drawing conclusions. The register and case snapshot can include decisions made after the reporting period. A missing receipt leaves delivery unknown. The export works in read-only mode.

Treat the file as sensitive. Follow the [offline verification procedure](../server_realtime_auth/README.md#alarm-audit-bundle) and retain the checksum separately. An oversized request returns no file. Select a shorter saved calculation where possible. A long case or revision history may itself exceed the limit.

## Managed alarms laboratory

When the server reports the `managedAlarmTest` capability, realtime Alarms Viewer shows **Managed alarms · Test**. It opens a manual snapshot of station-scoped counts by position and priority, with each occurrence's response guidance. Acknowledgement requires reviewing an exact selection before confirming it within 30 seconds. After a lost response, confirm again to fetch the stored receipt. The panel does not affect the legacy grid, history, audio, Tabular Viewer, point dialogs or SVG alarm boxes. See the [laboratory contract](../server_realtime_auth/README.md#managed-acknowledgement-laboratory).

When test audio routes exist, the panel shows the station, position, output and tone. Tone 0 is quiet, 1 is ordinary and 2 is critical. **Play test tone** plays a browser route once. **Monitor audio** follows one browser desk while the panel is open. The star marks your last choice. Start monitoring again after reopening. The changing tone appears separately from the manual snapshot. **Stop monitoring** stops local playback without silencing the station. If playback fails or the route disappears, check permissions, refresh and explicitly start again. Browser throttling and device muting can prevent audible delivery. **Silence** applies to the displayed desk generation only. Refresh to see later demands. Speaker routes are handled separately by the laboratory adapter. Keep normal playback available independently.

Expand a test alarm under impairments to review its definition, reasons, time remaining, work record and shift handover. An operator can shelve an eligible alarm or end its shelf. A maintainer can start work and record a functional test. A different authorized operator must restore service. Shift turnover uses separate handover and acceptance actions. Mode suppression is read-only. The countdown runs locally. Refresh for current state after expiry or a conflict. Existing alarm rows remain available.

## Engineering register

The [register service](../server_realtime_auth/README.md#alarm-definition-register) is opt-in. Open **Engineering → Alarm register**, enter an exact station and preview changes. Each condition shows the legacy setting, differences and diagnostics. Import individual candidates with a reason. A missing or ambiguous source binding requires investigation before use.

Expand the station **Policy and revision** panel to propose, approve or reject the station alarm philosophy. An author cannot decide their own proposal. Use **Edit draft** to select the approved policy version and record consequences, response, timing, priority, routing, tests and controlled change evidence. Save before submitting. Link an existing same-station issue by reference, or assess a completed period and use **Report issue** to create one. The assessment in the issue links back to the exact revision for authorized register users. The initial 10-second brief and 60-second repeat settings are editable examples.

Reviewers compare proposed, approved, staged and effective values beside the selected historical revision. Rejection and restoration preserve history. A separate staging user records readiness. The effective column stays empty until a future runtime workflow exists.

## Development Notes

### Install and run

    cd src/AdminUI
    npm install
    npm run dev

The development server starts with hot-reload and is accessible at
[http://localhost:3000](http://localhost:3000). The app calls the API with
same-origin relative URLs (`/Invoke/...`), so to use live data either put the dev
server behind the same reverse proxy as the realtime server or add a Vite
`server.proxy` entry that forwards `/Invoke` (and the other paths the realtime server
serves, such as `/svg`) to `server_realtime_auth`. The data is polled over HTTP; there is no
WebSocket data endpoint.

The `dev` script is plain `vite`. If Vuetify's JSON import mapping prints
warnings during development, add `NODE_OPTIONS='--no-warnings'` to the `dev`
script (or `NODE_OPTIONS='--disable-warning=5401'` on Node 21.3.0 or later).

### Build for production

    npm run build

The output is written to `dist/`. On a normal installation Nginx serves that
directory at the site root, so no separate web server or process is needed.

    npm run preview    # serve the production build locally for a quick check
    npm run lint       # ESLint with --fix

### Layout

- `src/components/` — reusable Vue components
- `src/pages/` — unused: the route pages are the `*Page.vue` components in `src/components/`, wired by hand in `src/router/index.js`
- `src/plugins/` — Vuetify, router, i18n and other plugin setup
- `src/styles/` — global and shared styles
- `public/` — static files served at the site root: images, alarm sounds,
  `conf/config_viewers.js` viewer overrides, the release notes and the ONVIF
  `camera.html` page

## Related documentation

- [SVG display editor](../svg-display-editor/README.md)
- [MongoDB schema](../../docs/schema.md)
- [GraphQL API](../../.agents/skills/graphql-api-apps/SKILL.md) — client-facing
  API for dashboards, integrations and scripts
