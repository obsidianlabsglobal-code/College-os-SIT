# CR-018 research openings

On the existing Development and Research page, the HOD may publish separate student-facing copy for an approved project in the HOD's department. The project proposal, milestones and evidence remain under the project's existing permissions. The opening appears in Careers only for active students with a current roster in the project's department. The HOD can withdraw it, and passed deadlines and completed projects close discovery automatically.

Publication always requires a current HOD grant and a matching revision. Migration 091 adds a tenant-and-project foreign key and an index for current openings. The public copy, closing date and decision stay separate from private research data. This workflow covers publication and discovery. Applications and research team membership have their own registry rows.

Run `node --import tsx --test tests/research-openings.test.ts` and `npx playwright test tests/research-openings.e2e.ts` with fresh local PostgreSQL, fictional seed and a production build.

## Observed results

At `711d9a6`, fresh PostgreSQL applied 41 migrations. The repeat applied none. Fictional seed, lint, typecheck and webpack production build passed. PostgreSQL and unit tests 155 passed. Chromium 58 passed, 10 fee-preview skips, and one failure in the existing timetable width assertion (323 px actual at 320 px). The research-opening journey passed within the full run and independently. Tutor Chromium passed 1/1. Four axe-core checks on student and HOD views at 390 px and 1280 px reported no violations or document-width overflow. [Mobile panel](research-opening-390.png) · [Desktop panel](research-opening-1280.png) · [axe results](axe-results.txt).

The HOD and student workflow also passed at 390 × 844 and 1366 × 768. All four axe checks reported zero violations or document-width overflow. [1366 × 768 screenshot](research-opening-1366.png) · [Exact-viewport axe results](axe-exact-results.txt).
