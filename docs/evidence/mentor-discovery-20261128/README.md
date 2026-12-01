# CR-017 mentor discovery

This local fictional-data workflow extends the existing Mentoring page. An active faculty member opts in with an expertise description. An active administrator approves the current revision. Active students at that institution browse approved listings and request a conversation. Requests are private to the sender and the receiving mentor. Office approval gives access to the listing review, while the office cannot read the contact messages. There is no automated assignment to the existing formal mentoring program. Faculty may withdraw a listing, and an edit requires fresh approval.

Migration 090 backs the workflow. The partial unique index permits only one pending request per student and mentor. The service checks the current workspace membership on writes and applies current membership and tenant filters on reads. Approval and decision state checks reject stale or repeated decisions.

Reproduce with the fictional seed and production app. Run `node --import tsx --test tests/mentor-discovery.test.ts` and `npx playwright test tests/mentor-discovery.e2e.ts`.

## Observed results

Application code at `2ecafa3`, final test source at `5c04f38`. Fresh PostgreSQL applied 41 migrations. The repeat applied none. Seed, lint, TypeScript and webpack production build passed. PostgreSQL and unit tests 155 passed. Chromium 58 passed, 10 fee-preview skips, and one failure in the existing 320 px timetable assertion (323 px actual). Mentor discovery passed in that run. Tutor Chromium passed 1/1. The supplemental role scan passed six axe-core checks at 390 px and 1280 px with no overflow. [Mobile result](mentor-discovery-390.png) · [Desktop result](mentor-discovery-1280.png) · [axe results](axe-results.txt).

The same three-role browser workflow also passed at 390 × 844 and 1366 × 768. All six axe checks reported zero violations or document-width overflow. [1366 × 768 screenshot](mentor-discovery-1366.png) · [Exact-viewport axe results](axe-exact-results.txt).
