# Current state, 24 December 2026

What is true today, from the code, a local database and the operating notes. Per-feature detail: `feature-maturity.csv` (496 rows, made by
`scripts/maturity.py`; hand checks in `maturity-overrides.csv`). Per-entry-point detail: `entrypoints.csv`. Problems: `PROBLEM_REGISTRY.md`.

## Live app and way back

- Live since 7 December 2026 at commit `dc2fd23e` (operating notes; the live app was not opened by this audit).
- The build before it was `52f65c7a` (`docs/nexus-infinity/STATUS.md:3`). Deployment ids and the current way back are in the coordinator's notes,
  not in this repository. A way back promotes the older build and leaves the database as it is, so migrations must stay additive.
- Database: 281 migration files, all applied on the local copy of the live schema. This audit adds none.

## Branches

`claude/nexus-ascension-bsnlxl` joins the work. Local lanes: `ascension/transport`, `ascension/library`, `ascension/student`, `ascension/seating`,
`ascension/audit`, `ascension/aura`, `ascension/research`, `ascension/fix1` to `fix3`, all merged. None of it is live. Numbers below describe the live commit.

## How far each feature is proven

| Level | Meaning | Rows |
| --- | --- | --- |
| L0 | nothing built | 2 |
| L1 | built, reachable from nowhere | 0 |
| L2 | opens, but the named result is missing or never leaves the page | 10 |
| L3 | works with the database, but has a gap in proof, is switched off, or has an open defect | 150 |
| L4 | access check, database test with a refusal, and a browser test in CI | 327 |
| L5 | used by real people at SIT | 7 |
| L6, L7 | measured benefit, approved for general use | 0 |

By kind of proof: a passing local test for 473 rows, CI for 494, a CI browser test for 392, data in the live app for 11, real use for 7.
82 rows were checked by hand.

The seven in real use: sign-in, joining, notices, the weekly timetable (student view and grid), attendance,
and the bus list.

Not proven at SIT: marks, assignments, examinations, evening trips with a driver, live bus tracking (off), guardian access (off), written AI answers
(off), phone alerts to many people.

## Tests

- `dc2fd23e`: 934 of 934 unit tests passed locally on four fresh databases. GitHub Actions run 49708196302 passed migrations, lint, types, build,
  unit tests and the Chromium browser suites (reported to this audit, not opened by it).
- `ascension/audit`: 941 of 941 unit tests pass: 939 on four fresh databases, and the 2 in the new `tests/teacher-handover.test.ts` run separately. Type check and lint pass. Browser tests have not run on this branch.
- CI runs Chromium. Safari on iPhone is not covered.

## Older statements that mislead

| Statement | What is true |
| --- | --- |
| The master registry marks 491 of 496 rows "Tested" | It means a test file exists. 327 rows reach L4 and 7 are in use |
| `NEXUS_TRACEABILITY_MATRIX.md` covers the product | It was made on 1 December from commit `1d65378`, with 485 rows. Use `feature-maturity.csv` |
| "The worker runs every 15 minutes" (`docs/DEPLOY_FREE.md:15`) | Only if two GitHub secrets are set, which this audit cannot see. The certain run is once a day, and one pass does 10 jobs (PR-010) |
| "Not run: every Playwright" (`docs/nexus-infinity/STATUS.md:19`) | Replaced by the CI run above |
| "Everyone in the audience is told in the app" on the notices page | Fixed: the page now says the alert can take up to a day (PR-011) |
| 81 AURA agents | 71 work without a model. 10 show the records and a note that writing needs a model |

## AURA without a paid model

Short questions that match a known pattern are answered from the person's own records through ten read tools, with a plan for "brief me". Anything
else ends with "Model assistance is turned off for this deployment." and a list of what AURA can do (`lib/aura/router.ts:45`,
`lib/aura/assistant.ts:323`). "Can I miss this class?" gets that refusal on the live build; the integration branch answers it from the student's own records.

## To refresh this

```
npx --no-install tsx scripts/audit-entrypoints.ts > /tmp/entry.json
python3 scripts/maturity.py /tmp/entry.json
```
