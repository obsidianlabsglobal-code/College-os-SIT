# Living Geometry layer, 3 Dec 2026 (branch design/living-geometry, not merged, not deployed)

Appearance only, applied on top of `claude/project-thread-eqa941` (a63e40c). The hexagon brand mark is the shipped one. All data is fictional (`db:seed` plus `db:seed-demo`, and 59 extra fictional students created and removed by the test for the roll sheet).

Screenshots are written by `tests/living-geometry.e2e.ts` when `EVIDENCE_DIR` is set.

| File | Screen |
| --- | --- |
| `student-home-{390,1366}-{light,dark}.png` | Student home, full page |
| `teacher-attendance-390-light.png`, `-full.png` | Roll sheet for 60 students on a phone, before saving |
| `teacher-attendance-recorded-{390-light,390-dark,1366-light}.png` | The same roll after saving |
| `principal-home-{390,1366,1440,1920}-{light,dark}.png` | Principal home, full page |

Full-page phone shots show the bottom bar part-way down the page because it is pinned to the screen.

## Roll sheet time

The test opens the roll sheet from the teacher's attendance queue at 390 px, marks four students absent and one late by scrolling to them, taps "Mark remaining present", then "Record attendance". It waits 1.2 s before each of the 8 taps to stand in for a person finding the control. Measured: 11.2 s and 11.3 s in two runs, against a 45 s budget, with 56 present or late and 4 absent stored. This is a scripted run on a local server, not a timing of a real teacher on a real phone and network.

## Checks (local, Node 22.23.5; the project asks for Node 24)

- migrate x2, seed, lint, typecheck, build: passed.
- `npm test`: 760 of 760 passed.
- `npm run test:e2e`, first run on a clean database: 251 passed, 22 skipped, 8 failed.
  - 7 were caused by this layer and are fixed (ec35a8a): a renamed More-sheet animation (`tests/atmosphere.e2e.ts`) and tags that could not wrap, which overflowed 390 px on research, sports and training pages. All 7 pass after the fix.
  - `tests/mail-cap.e2e.ts` fails because the page says "...goes through Resend or Gmail." and the test expects "...goes through Resend." Neither file is changed on this branch.
- A second full run in the same hour: 250 passed, 22 skipped, 9 failed. The new failures were AURA tests stopped by the per-hour agent run limit (`aura_agent_run`, lib/aura/catalog/runtime.ts) and two tests that met records left by the first run; they pass on a clean database, apart from AURA tests that again reach the hourly limit when repeated. No single run was fully green.
- Transport phase (development server, fictional settings): 13 passed, 1 skipped (WebKit iPhone).
- Tutor config: 1 of 1 passed.

## Not done

- Pages other than the shell, student home, roll sheet and principal home only inherit tokens and shared components.
- Department tables on the principal home still scroll sideways inside their own region on a phone; that markup is unchanged.
- No hosted deployment, no real-device check, no user validation.
