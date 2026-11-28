# Personal learning on Design v1

The application was built at `4af71dd`, based on audit `9f6ddf7`. The only new migration is `094_study_plan_and_practice.sql`. All records are fictional and the databases listened on loopback.

| Registry row | Verified behavior |
| --- | --- |
| PL-004 | A student schedules a private study session. The saved record survives navigation. |
| PL-006 | A student schedules revision against an existing goal. Attempts to edit or link another learner's plan or goal fail. |
| PL-008 | An assigned teacher publishes a reusable question for practice. The enrolled student attempts it and sees the explanation after saving. Privacy, tenant, role and roster denials are exercised in PostgreSQL. The exercise is ungraded. |

Fresh migration and repeat migration, seed, lint, typecheck and production build passed. The PostgreSQL and unit suite passed 200 tests. The full configured Chromium suite passed 79 tests with 11 configuration skips for the fictional fee preview and dedicated iPhone WebKit case. The separate tutor Chromium suite passed one test. The production dependency audit reported zero vulnerabilities.

The focused production Chromium journey passed at 390 × 844 and 1366 × 768. It checks keyboard opening of the scheduling forms, reduced-motion mode, horizontal fit, hidden explanations before saving, and student and faculty axe checks with zero violations in the scanned WCAG 2.0/2.1 A/AA rules. These automated checks do not establish full accessibility conformance.

- [Mobile capture](personal-learning-390.png)
- [Desktop capture](personal-learning-1366.png)

The screenshots show the full scrollable page captured from each viewport.
