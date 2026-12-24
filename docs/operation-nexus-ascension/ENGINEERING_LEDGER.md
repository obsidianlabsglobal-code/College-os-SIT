# Engineering ledger

| Agent | Assignment | Tokens (reported by the tool) | Commits | Outcome |
| --- | --- | --- | --- | --- |
| A | Transport route revisions | 478,475 | 48e027d9, 3eae8168 | merged |
| B | Library alerts, scheduled jobs | 567,269 | 7f20aa0a, 2f470473, e34d9dea | merged |
| C | My academics, What needs you | 606,291 | e4062500, e41e225c | merged |
| D | Exam seating | 462,389 | 91fd5b27 | merged |
| Audit | Maturity matrix, defects | 262,203 | 7d48c353 to cd3e119e, matrix commit | merged |
| Review 1 | Transport, library | 398,311 | none | 3 S1, 6 S2 found |
| Review 2 | Seating, student pages, audit fixes | 411,713 | none | 4 S1, 9 S2 found |
| E | AURA attendance answers | 511,856 | 3fbd657c, d689aee5 | merged |
| F | Recovery planner experiment | 305,236 | 60cdc2fe (bar set first) to 84455f6d | failed its bar; report merged |
| Fix 1, 2, 3 | Review findings | 557,003; 563,978; 523,121 | merges into 6c70f95f | merged |
| Review 3 | Upgrade rehearsal, second look | 561,173 | none | no S0 or S1; 6 S2, the first, second and fourth fixed after it |

Cost in money is not visible from here and is not estimated. No paid service or AI call was used by the product or its tests.

## Checks

- `npm test` on four fresh databases cloned from the live schema plus the new migrations. `npm run typecheck`, `npm run lint`, `npm run build`.
- Migrations: upgrade from the live schema, second run, and a clean run; upgraded and clean schemas compared equal (columns, constraints, functions,
  triggers, grants).
- Browser suite: GitHub Actions on each pushed commit. It cannot run on the build machine, and nobody has looked at the new screens yet.

## Known test limits

- `tests/transport-bus-trips-db.test.ts` builds a bus sheet up to 50 minutes ahead, so it fails between about 23:10 and midnight India time, on the live
  commit too.
- `tests/staff-leave.e2e.ts` picked a day that can fall on a Sunday, which the week view never shows. Corrected on 24 December.
