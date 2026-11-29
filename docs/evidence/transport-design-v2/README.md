# Transport design v2: browser evidence

Fictional PostgreSQL fixtures only. Captured in running Chromium at 390 × 844 and 1366 × 768. The My Bus captures frame the map and arrival sheet; the Driver captures frame the checklist and on-trip controls. The bus positions are simulated, and the schematic is not a street map.

| Screen | Mobile | Laptop |
|---|---|---|
| My Bus: On time | [390](my-bus-on-time-390.png) | [1366](my-bus-on-time-1366.png) |
| My Bus: Delayed | [390](my-bus-delayed-390.png) | [1366](my-bus-delayed-1366.png) |
| My Bus: Breakdown | [390](my-bus-breakdown-390.png) | [1366](my-bus-breakdown-1366.png) |
| Driver: Pre-trip check (Kannada) | [390](driver-pre-trip-kn-390.png) | [1366](driver-pre-trip-kn-1366.png) |
| Driver: On trip, parked (Kannada) | [390](driver-on-trip-390.png) | [1366](driver-on-trip-1366.png) |

`tests/transport-design-v2.e2e.ts` checks all rider states, map/stop keyboard focus, readable route names rather than internal codes, and no horizontal overflow. `tests/transport-driver.e2e.ts` checks Kannada by default, 64 px controls, one persisted offline pre-trip check, safety lockout without confirmed parked telemetry, speech fallback, and on-trip controls after two valid parked fixes.

Design source: [token/screen specification](../../design/TOKENS_AND_SCREENS.md) and [screen board](../../design/screen-board.html) at audit commit `f93d8cc`. The live UI uses the shared tokens. My Bus uses the board’s 340 px mobile map, 44/48 ETA, colored marker and status variants, and a 400 px laptop panel. The map falls back to a labeled schematic without authorized street tiles. The old time is struck through only when a delay can be calculated. An active breakdown suppresses the original bus ETA; replacement details appear only for a real assignment the signed-in rider is permitted to see. No fictitious registration, live replacement position, or excused late mark is shown.

The driver keeps the nine checks from the implementation brief, not the board’s six illustrative rows. The next-stop clock is clearly labeled as scheduled. The parked/unknown safety decision remains server-backed. While moving, the action tiles are visibly locked, SOS remains accessible, and the original office-message read-aloud exception is preserved. Door QR remains unavailable until a usable boarding session is established.

The two opt-in Chromium journeys passed against a newly migrated fictional database, for the runtime commit `00c296d`. All ten screenshots have the exact stated viewport dimensions. These checks do not establish a physical-device, hosted or SIT pilot result.

Fresh fictional database, TZ=UTC CI-equivalent verification for `00c296d`: migration and no-op replay, seed, production dependency audit (zero reported), lint, typecheck and build passed; 204/204 Node/PostgreSQL tests passed; tutor browser 1/1 passed. Default Chromium: 76 passed, 14 optional checks skipped, one failed. The failure was the unchanged timetable test at `tests/academic-day.e2e.ts:149` (336 px document at 320 px viewport), also the failure on [base audit CI #193](https://github.com/obsidianlabsglobal-code/College-os-SIT/actions/runs/46178573762/job/141082758898). No test was removed or exempted. The transport branch remains local until the required gate is green.

### Boarding follow-up on audit `e38f625`

Runtime `c73ab96`: the door-screen credential form is disabled until React can handle submission, including on slow loads. The boarding browser test asserts that the initial document is disabled, then proceeds only after the control enables. Fresh fictional DB and clean dev build: boarding, Driver, and all three My Bus visual states passed (3/3 journeys). The ten design captures above were refreshed from that run.

The fresh UTC production-equivalent run passed migrations twice, seed, dependency audit, lint, typecheck, build, 208/208 Node/PostgreSQL tests, and tutor 1/1. Default Chromium had 84 passed, 14 optional skips and one failure: the existing 320 px timetable check. A separate, temporary browser-only probe identified the timetable `.state` badge as the overflowing element (its right edge was 336.375 px). Allowing it to wrap within its grid cell at smaller widths passed the original timetable path. The shared stylesheet and test were not edited; wait for the integration branch to carry the fix and then recheck the gate. No push.

### Published verification (2026-11-29)

The failures and “No push” above are historical. Design v2 was published at [`030417c`](https://github.com/obsidianlabsglobal-code/College-os-SIT/commit/030417c691e8094894e61d1a25c49b762e6ad37f) after a fresh fictional PostgreSQL run: both migration passes, seed, lint, typecheck and production build passed; 222/222 Node/PostgreSQL checks, 88 default Chromium passes (14 configured skips), five transport Chromium passes (one WebKit-only skip), and tutor 1/1. The 320 px timetable regression passed. The above 390/1366 captures are included in that release. This is not a hosted or physical-device pilot result.
