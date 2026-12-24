# Agent coordination

Integration branch `claude/nexus-ascension-bsnlxl`, created from the live commit `dc2fd23e`. The integration director owns this
file, migration order, merges and pushes. Lane agents commit on their own local branch in their own worktree and never push.

## Lanes

| Lane | Branch (local) | Objective | Owned files | Migration number |
| --- | --- | --- | --- | --- |
| A Transport | `ascension/transport` | Route revisions instead of deleting referenced stops; evening route follows the morning route; ownership checks; history kept | `lib/transport/**`, `app/transport/**`, `app/driver/**`, `app/actions/bus-list.ts`, `tests/transport-*` | 010 to 019 |
| B Library and schedules | `ascension/library` | Hold-ready alerts, due and overdue reminders, proof that each scheduled job runs on the daily host pass | library and loan parts of `lib/operations.ts`, `lib/schedules.ts`, `lib/cron-worker.ts`, `lib/worker-pass.ts`, `lib/automation.ts`, `app/facilities/**`, `app/automation/**` | 020 to 029 |
| C Student snapshot | `ascension/student` | One academic snapshot page, one ordered "what needs you" list on the student home, attendance recovery across subjects | new `lib/academic-snapshot.ts`, new `lib/student-actions.ts`, new `app/academics/**`, `app/student/**`, `lib/attendance-math.ts` | 030 to 039 (none expected) |
| D Exam seating | `ascension/seating` | Seating plans, invigilators per room, checks, approval, private seat lookup | new `lib/exam-seating.ts`, new `lib/exam-seating-layout.ts`, new `app/exams/seating/**`, link only in `app/exams/page.tsx` | 040 to 049 |
| R Review | none (read only) | Permissions, tenant isolation, concurrency, migration rerun, upgrade from the live schema | none | none |

Shared files (`app/layout.tsx`, `app/nexus.css`, `lib/workspace-page-search.ts`, navigation, `docs/NEXUS_MASTER_FEATURE_REGISTRY.md`):
a lane may add its own lines only (one menu entry, one label) and lists them in its hand-over. No reformatting.

## Rules for every lane

1. Migrations are additive and new files only: `db/999_zzzzzzzzzzzzzzzzzz_NNN_name.sql` (18 z, then the lane's number). That sorts
   after every applied migration. Never edit an applied file. No DROP of data, no rewrite of existing rows beyond the lane's need;
   the previous build must keep working on the new schema, because a rollback promotes the old build without undoing the schema.
2. Every write: role and institution checked on the server inside the transaction, `audit()` with metadata only, safe on a repeated
   or simultaneous request, and a plain-English `WorkflowError` when refused.
3. Fictional data only. No network calls, no paid services, no new packages, no live tracking, no change to the attendance minimum,
   eligibility or results rules.
4. Words a first-year student understands. Reuse existing components, tokens and page patterns; phone (390 px) first, 44 px targets,
   keyboard focus, no horizontal overflow, empty and error states. Keep the black style.
5. Tests: `node:test` integration tests against PostgreSQL covering success, refusal by role and by another college, repeat and
   concurrent requests. A bug fix has a test that fails with the fix removed; say how that was checked. Add one Playwright
   `tests/*.e2e.ts` for the main journey (it runs in CI, browsers are not available locally). Annotate `// covers: ID`.
6. Never weaken an existing test. If one asserts wrong behaviour, stop and report it.
7. Hand over: commits, files changed, migration, checks run with real numbers, what was not checked, known gaps.

## Checks

Each lane has its own database cloned from the live schema. Run only the affected test files plus `npm run typecheck` and eslint on
changed files; the director runs the whole suite on four fresh databases after each merge, then CI runs the browser tests.
