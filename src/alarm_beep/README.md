# {json:scada} alarm_beep

Plays an audible alarm on the computer running the process. It is meant to run on
operator workstations (one process per workstation), not on the server, and only
needs network access to the MongoDB server.

Requires Node.js and a working sound device.

## How it works

The process reads the reserved point with `_id = -1` in the `realtimeData`
collection once per second:

- `value` different from `0` means alarms are present, and a sound is played
  every 3 seconds.
- `beepType` selects the sound: it is a 1-based index into the WAV list (`1` is
  the first file, `2` the second, and so on; the list cycles). Values of `2` or
  more also make the beep repeat three times faster (every second). With the
  default single non-Windows WAV the number has no audible effect.
- The point is seeded by `mongo_seed` as `_System.Status.AlarmBeep`
  (`_id = -1`). Keep it if you rebuild the point database, or create an
  equivalent document with `_id = -1`.

On Windows the sound is played by
`platform-windows\sounder.exe` (resolved relative to the installation, not in the
source repository; it ships with the installed Windows build) using WAV files from
`C:\Windows\Media`. A failure to start it is logged. The process also plays one test
beep (third WAV file on Windows) at startup, before it reads any alarm state. On other
platforms the process calls `aplay` (install `alsa-utils` on Debian/Ubuntu) and
plays `/usr/share/sounds/linuxmint-gdm.wav`. Edit the `WavFilesWin` /
`WavFilesNonWin` arrays in `alarm_beep.js` to use other files.

No change streams are used, so a standalone MongoDB server is enough. If the
database connection is lost the beep stops until the connection is restored.

## Run

    cd src/alarm_beep
    npm install
    node alarm_beep.js

The process reads `../../conf/json-scada.json`. Override the path with
`JS_CONFIG_FILE`; set the instance and log level with `JS_ALARM_BEEP_INSTANCE`
and `JS_ALARM_BEEP_LOGLEVEL` (command-line arguments are not read by this tool).

A sample Supervisor program is not provided for this tool. On Windows the
installer registers it as a service with manual start
(`JSON_SCADA_alarm_beep`); on Linux start it from the operator's desktop session
or add your own Supervisor/systemd entry. Since the sound must reach the
operator, run it on the workstation rather than alongside the database.

## Position audio laboratory

Run `node position-speaker.js desk.json` on an isolated workstation with the managed test API enabled. Supply the current session's raw token through `JS_POSITION_TOKEN`. Keep it out of the file, command line and logs. Use HTTPS except for loopback testing. The installed global poller stays independent. Use one monitor per physical output.

```json
{
  "origin": "http://127.0.0.1:8080",
  "route": "backup",
  "group1": "N01",
  "position": "Backup",
  "device": "null"
}
```

The manifest persists the exact speaker route across restarts. Relaunch with a valid session to recover from a workstation restart. The player fetches a fresh authorized projection about once a second. It repeats ordinary audio every three seconds and critical audio every second. A new generation can play immediately on the next read. Silence applies only to reviewed keys. The player has no database connection, acknowledgement or silence function.

The monitor emits a JSON status line on change and at least every ten seconds during normal polling. Watch for missing heartbeats. `QUIET` means no current demand. `PLAYED` means the player process succeeded. `SOURCE_UNAVAILABLE`, `ROUTE_UNAVAILABLE` or `PLAYER_FAILED` requires alternate monitoring while the process retries with fresh data. HTTP 401, 403 or 404 produces `ACCESS_DENIED` and exits. Check the session and endpoint before restarting. Playback times out after three seconds. No failure redirects sound to a different position.

### Workstation checks

- Linux automated tests select ALSA `null`. For an isolated audible test, use `aplay -l` to identify the intended output and set an explicit device such as `plughw:CARD=PCH,DEV=0`. On Windows select `sounder` and verify the installed sounder executable and default output.
- With alternate monitoring established, verify ordinary and critical tones at the intended seat. Check repeat intervals, local silence, a fresh arrival at the same priority, an independent second desk, device loss, recovery and restart. Record the device and observed results. A successful subprocess cannot establish acoustic delivery, volume or correct cabling.
- Keep this laboratory separate from production. The managed API still requires the disposable database and explicit legacy generation evidence. There is no automatic hardware failover or service installation.
