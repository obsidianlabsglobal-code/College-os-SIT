# Motion specification

CSS handles press (95 ms), hover (140 ms), menus (160 ms), reveal (200 ms) and drawers (240 ms). The sidebar and mobile sheet remain operable while visual state changes. Native dialogs support Escape and restore focus. Confirmed server actions expose status text. Failure uses an alert.

The student priority record and its authorized detail can share a document transition name. The identity includes institution, workspace role, entity type and exact record ID. Browsers without document transitions follow the same record link normally. Timetable day/week navigation retains its date. AURA academic lookup navigates to a specific persisted request and focuses its receipt.

The reduced-motion media rule disables animated travel and nonessential transitions. Keep counts and source timestamps immediately readable. Performance evidence and outstanding device checks are recorded with the [visual review](evidence/living-atmosphere/README.md).

## Living Geometry timings (3 Dec 2026, branch design/living-geometry-full, not merged)

| Token | Value | Used for |
| --- | --- | --- |
| `--motion-press` | 100 ms | Button and tile press, scale 0.98 |
| `--motion-hover` | 150 ms | Hover colour |
| `--motion-toggle` | 180 ms | Checkbox, radio, pressed segment |
| `--motion-swap` | 200 ms | Disclosure reveal, timetable day change (8 px rise) |
| `--motion-reveal` | 240 ms | Dialog (0.97 to 1), end markers |
| `--motion-drawer` | 260 ms | More sheet, context sheet |
| `--motion-chart` | 500 ms | Ring, bar and sparkline draw; saved tick |
| `--motion-route` | 600 ms | My Bus route draw |
| `--motion-pulse` | 600 ms | One pulse on the pickup stop and on the current request step |
| `--motion-skeleton` | 900 ms | Skeleton cycle and spinner turn |

All of it sits inside `prefers-reduced-motion: no-preference`. Pages do not animate on load, list rows and form fields do not animate, and the driver console has animation switched off.
