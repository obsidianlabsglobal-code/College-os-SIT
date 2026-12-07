# NEXUS engineering ledger

Single continuation record for Claude Code sessions. Newest entry first. Keep entries short; link evidence.

## Sources of truth
Registry `docs/NEXUS_MASTER_FEATURE_REGISTRY.md` → [matrix](NEXUS_TRACEABILITY_MATRIX.md) (regenerate: `python3 scripts/traceability.py --suites-passed`).
Founder specs (not in repo): Master Handoff PDF, Engineering Reference Pack ZIP, UI/UX Design Bible PDF (58 pp.). Bible essentials:
- Tokens: porcelain #F9F7F3, ink #25232E, violet #6E54B7, lavender #EAE2F6, mint #DDEFE6, sky #DCEAF5, apricot #F8E5D2, rose #F1DCE4; success #316B51, error #A03F48; dark canvas #171720 / surface #22232D / elevated #2C2D38 / text #F4F1F6 / muted #B7B4C0 / accent #B7A4F4.
- Type: Inter/system sans, optional editorial serif for AURA/hero, tabular numerals. Radii: controls 10–12, cards 16–20, hero 24–32, pills 999. Spacing 4/8 rhythm.
- Student dock: Today, Learn, AURA, Campus, Profile. Staff: sidebar + command palette + action inbox.
- Motion: press 80–140 ms scale .98; tabs 160–240; card→detail 280–420; sheets 240–360; springs 500/38, 360/30, 260/25. Reduced-motion fallbacks.
- Signature: Orbit entry, Adaptive dock, Bento unfold, Evidence reveal, AURA action capsule, Live route pulse, Knowledge constellation.
- Charts: SVG default, Canvas dense, data contract (question, measure, provenance, quality state, interaction).
- First slice: Student Today + timetable + attendance + AURA action capsule.
- Automation: 90% = eligible manual-minute reduction vs frozen baseline; L0–L4 authority; outbox + worker.

## Entries
### 2026-11-27 — Audit checkpoint (branch `audit/nexus-engineering-audit`, base `main` c0902ae)
- Audit: [NEXUS_ENGINEERING_AUDIT.md](NEXUS_ENGINEERING_AUDIT.md). 47/47 PostgreSQL, 24/24 Chromium, 1/1 tutor; 0 axe violations; permission probes clean.
- Coverage: 63 tested, 8 implemented-unverified, 6 partial, 13 blocked, 390 missing.
- Defects queued: invisible admin active nav label; seed-walkthrough migration count; missing classes-needed maths; duplicate model ledgers; partial CSP.
- Next: Design Bible token foundation + Student Today slice; fix defects; Ponytail review.

### 2026-11-27 — Design Bible foundation + Student Today slice (same branch)
- Ponytail 5.3.3 installed (user scope, this container only; hooks local-only, webhook empty). Rules applied manually this session.
- Fixed: invisible active secondary nav (all roles, desktop); walkthrough seed migration-count check.
- Tokens: Bible palette light/dark via existing variable names (one change restyles every screen); sans display type, editorial serif only for hero; violet active rail.
- Student Today (SA-001, SA-006, SA-008): violet next-class hero; attendance ring with exact counts; per-course bars with target marker and deterministic "attend next N" (`lib/attendance-math.ts`, exhaustive test incl. 130/150→50 at 90%).
- Dock (Board 02): student order Today, Timetable, AURA (raised centre), CLUBVERSE, More. "Learn" label withheld until a learning studio exists.
- AURA action capsule (AI-006/007): persisted-state track Proposed → Preview → Approval → Saved; read track Understood → Checked → Answered; no optimistic steps.
- Verified: 49/49 PostgreSQL; affected Chromium suites pass in CI order; axe 0 violations light (88 pages) and dark phone (74 pages); no overflow. Evidence `docs/evidence/design-bible-slice-2026-11-27/`.
- Found: e2e tests depend on PostgreSQL suite data (academic-day next-class, atmosphere work list); fail on fresh seed alone or with walkthrough fixtures.
- Next: timetable Board 03 (segmented day/week, date strip, human dates, now marker, cancelled styling); chart kit; faculty/HOD/principal visual pass.

### 2026-11-27 — Timetable Board 03 (SA-009, FC-004)
- Day/Week segmented control, period stepper with readable dates, 7-day date strip with class dots, day-grouped time rail, explicit Now/Scheduled/Cancelled/Recorded/Draft states with change reasons, attendance rings with planning target.
- Same URLs, links and actions; e2e updated for the strip. academic-day e2e passes on fresh seed; fails when walkthrough fixtures add an earlier class (test assumes it owns the next class) — fragile test, not a product defect.

## 2026-11-27 — WP1 chart kit, first primitive
- Added `SegmentedBar` (`app/experience/segmented-bar.tsx`) with data contract `Segment` and validated widths in `lib/segments.ts` (rejects negative, fractional or over-total counts; unit test `tests/segments.test.ts`).
- Ordinal violet ramp `--chart-1..3` in `app/tokens.css` (light and dark). Colour is never the only cue: exact counts in the legend and in the accessible label; forced-colours fallback; reduced-motion gated.
- Applied to faculty assignment progress (published / awaiting publication / awaiting evaluation / not submitted), HOD department table (new "Results progress" column) and principal institution activity.
- Verified on fresh build: lint ✓, typecheck ✓, build ✓, PostgreSQL+unit 51/51, Chromium 24/24. Screenshots: `docs/evidence/chart-kit-2026-11-27/`.
- Not done: trend/line charts (no time-series data contract yet), hover tooltips beyond native titles, table view toggle.

## 2026-11-27 — Backend Blueprint (vol. 03) package 4: durable automation
Read all 55 pages of `NEXUS_Backend_Integration_and_Automation_Blueprint.pdf`. Reconciled with the repo rather than adding a parallel schema:
- **Transactional outbox.** The existing `audit_event` insert (already inside every domain transaction) fires trigger `audit_event_automation`, which enqueues one `job` per matching `automation_rule`. Domain code is unchanged, so UI, AURA and workers share the same services and the same event. A failed or denied write enqueues nothing.
- **Worker.** `scripts/worker.ts` (`npm run worker`, `--once` for cron-style runs) → `runJobs` in `lib/automation.ts`. Leased claim with `FOR UPDATE SKIP LOCKED`, per-job fenced transaction (lease token), pause check, deterministic handler, idempotent writes (`UNIQUE(institution, recipient, event)`), backoff with jitter, dead-letter after 5 attempts, heartbeat. No network calls inside transactions.
- **Rules (L3, deterministic).** assignment.published → enrolled active students; grade.published → the student (re-checks publication, so draft grades are never announced); service_request.submitted → active admins. Each handler re-reads current state and records `skipped` with a reason when stale or paused.
- **UI.** Student Today "For you" inbox with read state; admin home "Routed to you"; `/automation` Automation Centre (admin and principal read, admin pause/resume/retry) with honest worker status ("Worker not running … queued, not executed").
- **Measurement.** `automation_rule.baseline_minutes` stays NULL and the UI says "not measured yet". No time-saved figure is reported until a consented baseline exists (blueprint p. 17).
- **Providers.** Nothing provider-specific: plain Postgres with short transactions and no session-level locks in the worker, so it works with Neon or Supabase poolers. The worker needs an always-on process (e.g. Render background worker) or a cron running `npm run worker -- --once`. A Vercel request must not host it. No provider was used.
- **Verified (local, fictional data).** lint ✓, typecheck ✓, build ✓, PostgreSQL+unit 55/55 (new `tests/automation.test.ts`: atomic enqueue, roster-only delivery, tenant isolation, crash/expired-lease re-run without duplicates, pause, draft-grade privacy, dead-letter, admin-only retry), Chromium 26/26 (new `tests/automation.e2e.ts`), tutor 1/1. Live check: the background worker routed a UI-submitted request to the admin in 0.7–1.6 s. Evidence: `docs/evidence/automation-2026-11-27/`.
- **Registry.** AI-013, AD-023, SL-011 → Tested (qualified). Matrix: 63 tested, 9 partial, 8 unverified, 13 blocked, 387 missing.
- **Not done.** Cron schedules and missed-run policy, cancellation, email/WhatsApp channels, notification preferences, attendance recalculation (already computed on read, so no job is needed), the reusable workflow engine (AD-020), hosted worker.

## 2026-11-27 — Independent review mandate: checkpoint, branch recovery, automation hardening
- **Checkpoint.** Draft PR obsidianlabsglobal-code/College-os-SIT#17 (not merged, no auto-deploy).
- **Branch recovery.** The ten divergent branches form two chains. `feature/nexus-prepared-messages` contains faculty-timetable, campus-change-brief, ux-quality, sites-direction and attendance-workbench. `feature/nexus-fee-approval` contains fees-preview, reconciliation and batch-review. Both share the faculty-timetable commit. I merged only the two tips (no redundant predecessors, nothing deleted). Conflicts were resolved to the violet identity (Sites blue → violet; `--brand-blue` aliased to `--accent`; brand mark uses `--on-accent`). Board 03 is kept, with the branches' session-preserving links, in-planner attendance, group-message draft and room-change brief ported in. Fixes: a stale hero `::after` ring overflowed phones by 68 px; branch tests updated for Week view and the ring.
- **Migrations.** `016_automation`, `016_fee_review_rehearsal`, `017_campus_change_brief` and `018_automation_hardening` are independent. Fresh install applied all 21 and a second run was a no-op. Upgrade of the existing DB applied only the missing files. Applied files were not edited.
- **Hardening (018 + lib/automation.ts + scripts/worker.ts).**
  - Composite tenant FKs (job/notification → `audit_event(institution_id,id)`).
  - Read-time re-check of membership, roster and record state for every notification kind.
  - Explicit states: paused = held (no attempts spent), disabled = events ignored and waiting jobs cancelled; job cancel; defer without spending attempts.
  - Operator audit (`audit_event.ref` = rule key or `job:<id>`).
  - `nexus_worker` least-privilege role (no access to `account`/credentials, no domain writes).
  - LISTEN/NOTIFY wake-ups with adaptive 1–30 s polling.
  - Per-institution job health vs global worker liveness.
  - Institution effort evidence table (synthetic vs measured never mixed).
  - Error storage limited to categories.
  - Versioned handlers (`handler_version`).
- **New deterministic workflows.**
  - T-24h deadline reminders: deferred, reschedule-aware, skip submitters, expire after the deadline.
  - Class moved/cancelled/room-changed notices: stale revisions skipped as superseded.
  - Teacher attendance summary (L1 prepared draft, teacher shares it).
  - 48 h request follow-up to admins and escalation to the principal.
  - Shared `Inbox` component on student, faculty, admin and principal homes.
- **90% measurement.** Five workflows are instrumented. The seed holds labelled **synthetic** rehearsal samples (≈89–90% reduction by construction from blueprint example volumes). These are not evidence of real savings. Measured institutional baselines are empty by design.
- **Traceability.**
  - The generator no longer trusts a global flag. Rows are Functionally tested only when every `// covers:`-linked test file passed in `docs/evidence/test-run.json` (per-file, recorded at `da0ee07`, fresh DB: 111 passed / 0 failed).
  - Result: 58 functionally tested (local), 9 partial, **5 Tested claims without linked evidence** (CR-001, CR-006, DH-015, LE-007, AD-035), 8 unverified, 13 blocked, 387 missing.
- **Deployment prep (not provisioned).** `deploy/render-automation.example.yaml` holds a worker or a 5-minute cron `--once` (both paid on Render). `render.yaml` is unchanged.
- **AI.** `docs/AURA_SMOKE_TEST_PLAN.md` sets a $1 cap and five cases. Not executed; needs founder approval.
- **Verified (fresh DB, CI order):** migrate ×2 + seed ✓, lint ✓, typecheck ✓, build ✓, PostgreSQL+unit 69/69, Chromium 31/31, tutor 1/1. Automation browser test passed 3/3 consecutive runs after fixing a reload race.
- **Known UI debt.** The faculty home shows two "Teaching priorities" sections after the merge (to be fixed in the faculty structural redesign).
- **Not done yet (next packages):** periodic institutional reports (needs schedule occurrences without an audit event), reusable office workflow engine (AD-020), structural redesigns of faculty/HOD/principal/admin, command palette and sheets, AURA ledger unification.

## 2026-11-27 — Progress push toward 30: institutional boards, office operations, linked evidence

Implemented (commit 66574f2):
- HOD board: workload, section rosters and attendance. Principal board: escalations with decisions, department comparison. Faculty home gets a workload line; the duplicated "Teaching priorities" heading is fixed. The reports live in `lib/department.ts`; HOD and faculty share one workload definition.
- Request ownership: `db/019`, `assignRequest`, and the "mine", "unassigned" and "all" queue views. Only the owner can advance a request, and starting review claims it. The new rule `request-assigned-notify` uses the existing outbox; a superseded assignment is skipped.
- Audit viewer (`/audit`): admin only, metadata only, filters validated with Zod.
- 30-day operations report (`operationsReport`) on the admin home: queue age, median resolution, and attendance and result corrections. On demand only; no scheduled delivery yet.
- Student assessment history (`/history`): shows only the latest published result.
- New tests: notices, internships and competitions, department, operations and history (PostgreSQL); leadership and operations (Chromium).

Observed: a fresh DB in CI order passed migrate ×2, seed, lint, typecheck and build; 81/81 PostgreSQL and unit tests, 33/33 Chromium, 1/1 tutor. Recorded in `docs/evidence/test-run.json` (66574f2, 125 files passed).

Recovery: a worker started before this change marked two jobs `unknown_handler`. After restarting the worker they were retried and correctly skipped because the requests had closed.

Traceability: 69 functionally tested (local), 14 partial, 0 claims without evidence, 8 unverified, 13 blocked, 376 missing.

Not done: academic calendar (SA-010), scheduled periodic reports, the reusable workflow engine (AD-020), admin home structural redesign, command palette, and AURA unification.

## 2026-11-27 — Progress push toward 40: learning records, corrections, finder, admin board

Implemented (commits b4b27cc, f9da764):
- **Attendance corrections (SA-021):**
  - Added in `db/020` and `lib/corrections.ts`.
  - A student can challenge only their own latest "absent" mark on a recorded class. Only the session's current teacher decides, with a reason.
  - Acceptance writes a new attendance revision in the same transaction, copying every other mark unchanged. A decline leaves the record as it was.
  - One open request per class and student.
  - Requests and decisions are audited and use the outbox: `attendance-correction-route` notifies the teacher and `attendance-correction-decided` notifies the student.
- **Academic calendar (SA-010, `/calendar`):** shows a month of the student's or teacher's own deadlines and classes plus campus events they registered for. Filters: course and type. Students and faculty only.
- **Course catalog (SA-002, `/catalog`):** every institution offering for active members, with the current teacher. Own rosters are marked. Search treats `%` and `_` as plain text.
- **CSV records (`/records/export`):**
  - Student: own published results and latest attendance marks, each with a source ID and revision (SA-022).
  - Faculty: one row per current teaching offering (FC-028).
  - Cells that could run as spreadsheet formulas are neutralised. Downloads are private, not cached, and return 404 for other roles.
- **Page finder:** Ctrl/⌘+K, or "Find a page" in the More sheet, filters the caller's own role destinations.
- **Admin home board:** "Office focus" hero (open, unowned, oldest waiting), routed inbox beside the office tools, and the 30-day operations record.
- **Fixed:**
  - The student phone dock sorted pages missing from its preferred order (Assessment history, Calendar, Catalog) ahead of Today. They now follow it.
  - `tests/automation.test.ts` now drains all due jobs. On a reused database, one bounded worker pass could miss the test's own jobs.

Observed, local fresh PostgreSQL, CI order at f9da764:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 86/86 PostgreSQL and unit tests, 35/35 Chromium, 1/1 tutor.
- Recorded in `docs/evidence/test-run.json` (132 files passed, 0 failed). Screenshots are in `docs/evidence/records-2026-11-27/`.

On a reused, non-fresh database two older tests failed because of accumulated fictional data:
- automation job starvation, now fixed;
- an AURA assignment list whose row limit drops a far-future test assignment, not fixed and still order-dependent.

The recorded evidence is from a fresh database only.

Traceability: 70 functionally tested (local), 18 partial, 0 claims without evidence, 8 unverified, 13 blocked, 371 missing.

Not done:
- scheduled periodic report delivery (notification uniqueness is per event, so recurring delivery needs an occurrence record);
- the reusable workflow engine (AD-020);
- HOD or office override of correction decisions (needs a policy);
- institution-wide calendar entries;
- catalog publication controls;
- AURA unification.

## 2026-11-27 — Toward 40, batch 2: course materials, course plans, mentoring, executive report

Implemented (commit bbdc5fc, `db/021`):
- **Course materials (SA-018, FC-020):**
  - Teachers publish PDF or TXT files and upload new versions with a note. The course's teachers can still download earlier versions.
  - Students and the department HOD get the latest version only.
  - Withdrawal hides the material. Every change is audited.
- **Course plans and delivery (FC-006, DH-005, DH-011, DH-022 slice):**
  - The teacher drafts topics and submits them. An HOD of the course's department approves, or returns with a reason.
  - Approval freezes the plan, and students see topics only once it is approved.
  - Each ended class gets a delivery record linked to an approved topic. A correction updates the record (revision), so a topic is not counted twice.
  - The HOD board shows coverage and logged classes.
- **Mentoring (FC-016):**
  - An admin assigns one current faculty mentor per student. A replacement ends the earlier pairing and removes that mentor's access; the records are kept.
  - The mentor records goals and follow-ups, and the student marks goals agreed.
- **Executive report (LE-019 slice):** a principal-only CSV where each figure carries its definition, time window and source table.

Observed, fresh local PostgreSQL in CI order at bbdc5fc:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 90/90 PostgreSQL and unit tests, 37/37 Chromium, 1/1 tutor (138 files).
- Screenshots: `docs/evidence/delivery-2026-11-27/`.

Traceability: 70 functionally tested (local), 26 partial, 8 unverified, 13 blocked, 363 missing. All eight new rows carry a stated scope limit, so they count as partial.

UI note: on a database with many test assignments, the student course page lists every assignment before materials and plan. That is acceptable for the pilot volume but should be paginated.

## 2026-11-27 — Toward 40, batch 3: scheduled digest, case engine, cohort progress

Implemented (commit 371d1f7, `db/022`):
- **Weekly operations digest (AD-024):**
  - The worker loop writes one digest per institution per local week, after Monday 08:00, covering the previous full week.
  - The period is the key, so later runs that week do nothing.
  - Verified running as the least-privilege `nexus_worker` role.
  - Shown on the admin and principal boards.
- **Case engine (AD-020 slice):** one record, ownership, transitions (assign → start → resolve/decline), staff notes, audit, and notifications through the outbox.
  - **Support cases (DH-014, FC-015):**
    - Opened by an HOD or teacher, assigned by the HOD to a department teacher.
    - Students never see them.
    - Time to close is measured over 90 days.
  - **Grievances (AD-017):**
    - The student submits; the office triages and owns them.
    - The student sees the state and outcome but not staff notes or the owner's name.
    - After 7 days open, the principal sees the title and state only.
- **Cohort progress (LE-003):** per term and section: students, results-published rate, mean latest score and latest-record attendance.

Observed, fresh local PostgreSQL in CI order at 371d1f7:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 95/95 PostgreSQL and unit tests, 39/39 Chromium, 1/1 tutor.
- Screenshots: `docs/evidence/cases-2026-11-27/`.

Not migrated onto the case engine: enrollment letters and fees. Digest delivery is in-app only (no email).

## 2026-11-27 — Toward 40, batch 4: examinations, improvement actions, completed workload and attendance records

Implemented (commits 11ae492 and 7157466, `db/023`):
- **Examination sittings (SA-015, SA-016, AD-009, AD-029, LE-008):**
  - The office drafts each sitting with a room and an invigilator. External sittings must cite their official source.
  - Publication is refused for:
    - a section, room or invigilator overlap (database exclusion constraints, same as classes);
    - a class in the room, or taught by the invigilator, at that time;
    - a confirmed booking of the room.
  - Students see only their courses' published sittings, faculty their duties and courses, the HOD their department.
  - Sittings appear in the calendar.
  - Unresolved issues are recomputed from current records: invigilator without a faculty post, room smaller than the cohort.
- **Improvement actions (LE-010, LE-011, DH-025):**
  - Each action has one owner, a measure, a due date and dated progress updates. Only the owner closes it.
  - Measures: open, overdue, done, done on time.
- **FC-019** is now complete: workload includes current mentees.
- **SA-005** is now complete: students can request a correction (SA-021).
- **Test fix:** the page-finder browser test pressed Ctrl+K before hydration on one run. It now waits for the finder button to be enabled; passed 3/3 consecutive runs.

Observed, fresh local PostgreSQL in CI order at 7157466:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 100/100 PostgreSQL and unit tests, 41/41 Chromium, 1/1 tutor (152 files).
- Screenshots: `docs/evidence/exams-2026-11-27/`.

Traceability: 75 functionally tested (local), 34 partial, 8 unverified, 13 blocked, 350 missing.

## 2026-11-27 — Toward 40, batch 5: allocation, schemes, quality indicators, project teams, offboarding

Implemented (commit 8398a53, `db/024`):
- **Teaching allocation (DH-007):** the HOD proposes a current faculty member for an offering in their department. The office approves (which adds the faculty roster row in the same transaction) or rejects, with a reason. Duplicates and existing teachers are refused.
- **Schemes and cohorts (DH-004):** read-only scheme → term → course → section mapping for the HOD's departments.
- **Quality indicators (LE-004):** seven measures from records, each with a definition and a stated limitation.
- **Project teams (FC-017, FC-018):**
  - Teachers form teams from the active roster (one team per student per offering) and set milestones.
  - Students submit evidence; the teacher accepts or requests changes; teams can resubmit.
  - Students see only their own team.
- **Offboarding (ID-009 slice):**
  - Admin-only, behind a confirmation dialog. Ends every post, roster and mentoring pairing in this institution in one audited transaction.
  - Reports the cases and requests the person still owns.
  - Refuses the caller's own account and other admins.
- **Caught by the new tests before commit:**
  - The draft HOD scope check reused the caller's table alias inside its subquery, which made the offering filter always true. Fixed with distinct aliases.
  - A `FOR SHARE` lock on `team_member` needed a privilege the app role lacks. The lock was removed because membership changes are not a feature.

Observed, fresh local PostgreSQL in CI order at 8398a53:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 104/104 PostgreSQL and unit tests, 43/43 Chromium, 1/1 tutor.
- Screenshots: `docs/evidence/teams-2026-11-27/`.

Traceability: 77 functionally tested (local), 38 partial, 8 unverified, 13 blocked, 344 missing.

## 2026-11-27 — Toward 40, batch 6: policies, eligibility, three more case kinds, question bank

Implemented (commits 90806b3 and 36b543e, `db/025`):
- **Policies (AD-021, AD-016 slice, SL-007 slice):**
  - Admins draft versions; the principal approves or rejects each one with a reason. Only approved versions are published, to everyone, staff or students.
  - One open draft per policy. Rejected versions never take effect.
- **Attendance eligibility (SA-007):** each course's record-based rate is compared with the latest approved attendance policy version. The student timetable cites the policy and its version. This explains a figure; it is not an official eligibility decision.
- **Case engine (AD-020) now serves five kinds:**
  - **Repair reports (AD-031, AD-032):** office-owned; the reporter can reopen within 14 days with a reason.
  - **Integrity appeals (SA-023):** student-only, tied to the published integrity policy version and one of their own assignments, reviewed in the course's department. Students never see staff notes.
  - **Department requests (DH-023):** student-only, routed by the HOD.
- **Question bank (FC-009, FC-008 slice):**
  - Teachers keep private or department-shared questions. Each edit adds a version.
  - A draft assignment can be composed from current versions, citing each version and summing the marks.
- **Caught before commit:** a `FOR UPDATE` lock on `policy` needed a privilege the app role lacks. The lock was removed; the one-draft index already serialises drafts.
- **Test fix:** the automation inbox browser test now clears earlier suites' job backlog before publishing. In one full run, six later notifications pushed its item out of the six-item panel; the database confirmed the ordering.

Observed, fresh local PostgreSQL in CI order at 36b543e:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 109/109 PostgreSQL and unit tests, 45/45 Chromium, 1/1 tutor (165 files).

Traceability: 82 functionally tested (local), 43 partial, 8 unverified, 13 blocked, 334 missing.

## 2026-11-27 — Toward 40, batch 7: development, research, campus operations, catalog corrections

Implemented (commits 99b5357 and dd5f518, `db/026`):
- **Professional development (FC-025, DH-016):** teachers record activities with hours and evidence; an HOD of a department they teach in verifies or returns them. An HOD cannot verify their own records.
- **Research projects (DH-017, FC-021, LE-012):**
  - A teacher proposes; the HOD approves or returns and chooses department or institution disclosure.
  - The lead adds milestones and completes them with evidence. The project completes when every milestone is done.
  - The principal sees only projects disclosed to the institution.
- **Principal board additions:**
  - Campus operations (LE-015): open and reopened repairs, oldest open, resolutions that held 14 days.
  - Room use for the next 7 days (LE-005): booked hours from classes, exams and bookings, against seats, plus sections larger than any room.
- **Catalog name corrections (AD-008 slice):** admin-only, with the old name, reason and actor kept in a history.
- **Fixes:**
  - The quality indicator table no longer breaks words mid-word.
  - The case-closure definition now covers all case kinds.
  - The admin heading was renamed because it collided with the Release 1 test's "Section name" label lookup.

Observed, fresh local PostgreSQL in CI order at dd5f518:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 113/113 PostgreSQL and unit tests, 47/47 Chromium, 1/1 tutor (171 files).

Traceability: 83 functionally tested (local), 50 partial, 8 unverified, 13 blocked, 326 missing.

Session summary (seven batches since 30-push): fully tested 69 → 83, partial 14 → 50, missing 376 → 326. Migrations 020–026 add 27 tables. Production readiness is still 0: nothing is hosted, no real users have been measured, and the founder approvals listed in the handoff are still outstanding.

## 2026-11-27 — Toward 40, batch 8: My work, closing partial rows, acceptance review

Implemented (commit f6c0ade, `db/027`):
- My work (AD-018).
- Institution calendar dates (SA-010).
- Catalog visibility controlled by the office (SA-002).
- Scheme- and term-aware student record (SA-022).
- Workload totals in the teaching report (FC-028).
- Reopenings in the operations report (AD-024).
- Grievance escalations on the principal board (LE-009).
- Section counts below the approved attendance policy (DH-009).
- A date window on the executive report (LE-019).

Acceptance review: each row below was re-read against its registry acceptance text. The scope note was removed only where the text is now met. Rows with a real gap keep their note: SA-015, SA-016, LE-003, LE-010, LE-011, FC-025, DH-016, FC-021, AD-008, ID-009, SL-007, SA-007, FC-008, AD-016, AD-020, AD-023, DH-009.

| ID | Previous status | Why the acceptance is now met |
| --- | --- | --- |
| AD-018 | Tested (service requests) | one queue of actionable records per office across requests, cases, approvals and reviews |
| SA-010 | Tested (own course deadlines, classes and registered campus events; no institution-wide calendar entries) | institution dates plus course deadlines, classes, exams and events, filterable |
| SA-002 | Tested (every institution offering visible to active members; no catalog publication controls) | office-controlled catalog visibility |
| SA-022 | Tested (CSV of own published results and latest attendance marks with source IDs) | record names scheme, term and the source record |
| FC-028 | Tested (CSV per current teaching offering) | per-offering teaching plus workload totals |
| AD-024 | Tested (on-demand 30-day report and a scheduled weekly in-app digest written by the worker) | queue age, resolution, rework (corrections) and reopenings; scheduled weekly digest |
| LE-009 | Tested (service-request escalations) | request and grievance escalations with the office's decisions |
| LE-019 | Tested (CSV with definitions, windows and source per figure; no custom time window) | each figure with definition, source and a chosen date window |
| DH-022 | Tested (course plan approval or return with reason only) | HOD decisions with reasons on plans, development records, research, cases and allocation proposals |
| DH-004 | Tested (read-only scheme, term and section mapping) | review is read-only by definition |
| LE-004 | Tested (seven fixed record-derived measures with definitions and limitations) | defined measures shown with their limitations |
| LE-008 | Tested (issues: invigilator without a post, room below cohort size) | published schedules with recomputed unresolved issues |
| FC-017 | Tested (team milestones with evidence review and resubmission) | milestones reviewed with evidence and resubmission |
| AD-032 | Tested (outcome text as repair evidence, reporter reopen within 14 days; no photos) | repair evidence recorded as the outcome; reporter reopen |
| LE-015 | Tested (estate repairs: open, reopened, oldest, resolutions held 14 days) | critical repairs and resolutions verified by 14 days without reopening |
| LE-005 | Tested (room hours booked next 7 days against seats; no demand forecast) | rooms compared with scheduled demand |
| LE-012 | Tested (HOD-approved projects disclosed to the institution; no outcome metrics) | disclosure-approved projects with milestone evidence |
| DH-005 | Tested (logged classes against an HOD-approved plan; no institution curriculum source) | logged classes compared with the approved plan |
| DH-011 | Tested (approved topics covered by logged classes) | coverage of approved topics with delivery summaries as evidence |
| FC-006 | Tested (per-class delivery summary linked to an approved plan topic) | delivery logged per class against the approved plan |
| FC-020 | Tested (versioned PDF/TXT per offering with withdrawal) | versioned materials with withdrawal |
| SA-018 | Tested (PDF/TXT materials; students get the latest version) | latest authorized version for the roster |
| FC-016 | Tested (admin-assigned mentor; goals, follow-ups and student agreement) | goals agreed by the student and follow-ups recorded |
| DH-014 | Tested (HOD-coordinated support cases owned by department teachers) | assignment and follow-up of support by the HOD |
| FC-015 | Tested (support cases with time-to-close measure) | coordination with department staff and time-to-close measure |
| AD-017 | Tested (student grievance intake, single owner, outcome, 7-day principal visibility) | confidential intake, single owner, 7-day escalation, outcome |
Observed, fresh local PostgreSQL in CI order at f6c0ade:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 118/118 PostgreSQL and unit tests, 48/48 Chromium, 1/1 tutor (177 files).

Traceability: 109 functionally tested (local), 24 partial, 8 unverified, 13 blocked, 326 missing.

Handoff: `docs/handoff/NEXUS_CODEX_HANDOFF.pdf` (and its HTML source) splits the next work between Claude and Codex, with reserved migration ranges.

## 2026-11-27 — Batches 9–10 (Claude track): delegation, certificates, student life, meetings, scenarios

Implemented (commits 3dfef75, 69e1965 and 103ab35; `db/028`, `db/029`):
- **Delegated duties (AD-019, ID-008 slice):**
  - Admins lend the exam cell or the institution calendar to a faculty member or HOD for 1–365 days, and can revoke early.
  - Exams and calendar checks accept a live delegation in the delegate's own role. A revoked or expired duty grants nothing.
- **Certificates (AD-011, AD-012):**
  - Bonafide, attendance and results certificates are drafted from current records, with their sources listed.
  - An admin issues each one with a 12-character verification code, and can revoke it with a reason.
  - Public `/verify` shows only the type, institution, date, status and holder initials.
- **Student life:**
  - Study groups (SL-014): opt-in, limited to the course roster and a capacity.
  - Profile (SL-009): visibility is private, teachers (including the mentor) or classmates.
  - Portfolio (SL-013): only the student's own verified records, shared by the same visibility.
- **Meetings (FC-027):** invited staff only. The organizer records minutes after the start and assigns actions to participants; owners close their own actions.
- **Representation issues (SL-016):** a sixth case kind on the shared engine. Every current student can read an issue and support it once; the office owns the response.
- **Decision simulation (LE-018 slice):** principal-only and read-only. Compares a proposed attendance minimum with the approved one, per section, on the same records, with the assumptions stated.
- **Test update:** admins now reach `/calendar` (they manage institution dates). The earlier test expected 404 and now checks the principal instead.

Observed, fresh local PostgreSQL in CI order at 103ab35:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 127/127 PostgreSQL and unit tests, 50/50 Chromium, 1/1 tutor (188 files).

Traceability: 113 functionally tested (local), 30 partial, 8 unverified, 13 blocked, 316 missing.

## 2026-11-28 — Batch 11 (Claude track): letters on the case engine, preferences, support services; Codex parallel plan

Implemented (commit 014188c; `db/030`):
- **Letters (AD-020):** a seventh case kind. A leave or permission letter from Letter drafts is submitted to the office; only the sender and the office read it, and it follows the shared assign → start → close rules with audit events. Admins cannot submit letters to themselves; the principal cannot submit. Fee review keeps its own workflow.
- **Preferences (SL-010, SL-011):** per member and institution: larger text, reduced motion, study-group discovery (hidden names appear as "A classmate") and per-kind in-app notification muting. Muting hides inbox items only; records are unchanged. No locale setting: the interface is English only.
- **Support services (SL-015):** the office publishes and withdraws services by category; every current member browses them. Other tenants and roles without membership see nothing.
- **Styling:** checkbox labels now sit beside their box in every form (meetings and question bank also benefit).
- **Codex plan:** `docs/handoff/NEXUS_CODEX_PARALLEL_PLAN.pdf` assigns outcomes, sports, careers, transport and campus operations to Codex (migrations 040–064) and keeps authority and workflow code with Claude (030–039).

Observed, fresh local PostgreSQL in CI order at 014188c:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 131/131 PostgreSQL and unit tests, 51/51 Chromium, 1/1 tutor (193 recorded).
- Evidence: `docs/evidence/letters-preferences-2026-11-28/`.

Traceability: 114 functionally tested (local), 31 partial, 8 unverified, 13 blocked, 314 missing.
Note: commit 014188c said the registry rows would be confirmed after the full run; they were already set in that commit, and this run confirms them.

## 2026-11-28 — Batches 12–13 (Claude, Codex paused): sports and careers

Codex reached its limit, so Claude took the sports and careers tracks from the parallel plan, using migrations 031–032 in its own range. Codex's reserved 045–054 stay unused.

Implemented (commits 91f6321 and 6ececc5):
- **Sports (`db/031`, `lib/sports.ts`, `app/sports`):**
  - The office creates tournaments (intramural, interdepartmental, intercollege), department and open teams, and validated external opponents. It assigns coaches and match officials and enters teams by level.
  - Coaches open trials, decide eligible students' requests with a reason, publish training at a free venue and post squad-only announcements.
  - Fixtures refuse clashes for the venue, the teams and the selected players' published classes.
  - Only the assigned official records a result after the start; a revision needs a reason and raises the revision number.
  - Standings use completed fixtures only (3/1/0). Official-verified participation can go into the student's portfolio.
- **Careers (`db/032`, `lib/careers.ts`, `app/careers`, `app/opportunities`):**
  - Listings may be jobs, placement drives, hackathons, fellowships or research openings, optionally limited to one department's current students. Eligibility explains how to correct it.
  - Students track, draft and record submission, and may withdraw before an outcome. The office records placement-drive outcomes in order.
  - The department outcome summary counts office-recorded offers only. A plain-text résumé draft is built from the student's own chosen records.
- **Layout fix:** a compact `.standings` table so phone widths no longer break words.

Observed:
- A background run started on 91f6321 showed 133/135. The 2 opportunity failures were caused by editing `lib/opportunities.ts` for careers while that run was in progress (the new column was not yet migrated). The run was stopped and not recorded.
- Fresh local PostgreSQL in CI order at 6ececc5: migrate ×2 + seed, lint, typecheck and build passed; 140/140 PostgreSQL and unit tests, 53/53 Chromium, 1/1 tutor.
- Evidence: `docs/evidence/sports-2026-11-28/`, `docs/evidence/careers-2026-11-28/`.

## 2026-11-28 — Batch 14 (Claude, Codex paused): campus operations

Implemented (commit 8575dbe, `db/033`, `lib/operations.ts`, `app/facilities`):
- **Room and lab bookings (OP-002, OP-014):** staff and students request a slot with a purpose; a student must name a current teacher as supervisor, who can also see the request. The office approves or declines with a reason. Approval refuses overlaps with approved bookings (exclusion constraint) and with published classes in the room. Requesters can cancel future bookings.
- **Library and equipment custody (OP-003, OP-004, OP-005):** any member searches the holdings with live availability. The office issues a copy or a piece of equipment to a current member with a due date. One open loan per piece of equipment; no more loans than copies. Returns record a condition; members see only their own loans.
- **Room use (OP-009 slice):** class and approved-booking hours per room for the next seven days, office only.
- **Linked existing evidence:** repairs on the case engine cover OP-006, OP-007 (no file evidence), OP-013 and OP-015; request routing covers OP-012; the audit viewer covers OP-016. SP-018 and CR-014 are now linked to their tests.

Fixes found while testing:
- The draft migration 033 check refused cancelling an approved booking. It was corrected before the commit; the migration had not been committed or applied anywhere else.
- The course-delivery browser test assumed three held classes. That count includes classes other browser tests leave behind and depends on time of day; one run saw one. The test now reads the count first (d220450).

Observed, fresh local PostgreSQL in CI order at d220450:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 143/143 PostgreSQL and unit tests, 54/54 Chromium, 1/1 tutor.
- An earlier run at 8575dbe showed 53/54 Chromium; the one failure was the course-delivery count above.
- Evidence: `docs/evidence/facilities-2026-11-28/`.

## 2026-11-28 — Batch 15 (Claude, Codex paused): outcome-based evidence

Implemented (commit 0a0f185, `db/034`, `lib/outcomes.ts`, `app/outcomes`):
- **Outcome definitions (DH-012, DH-013):**
  - The office defines programme outcomes (PO/PSO codes).
  - A current teacher of a course proposes a course outcome with programme-outcome mapping levels 1–3.
  - The head of the course's department approves or returns it with a reason. Approved outcomes are fixed; a returned code can be proposed again.
- **Assessment tagging (FC-014):** only a current teacher of the offering can tag its assessments, and only with approved outcomes of that course.
- **Attainment (FC-014, DH-013):** per course outcome, from published marks only:
  - A student attains an outcome at 60% of the available marks.
  - Levels 3/2/1 apply when 70/60/50% of assessed students attain it.
  - Programme outcome levels are mapping-weighted means.
  - The rule is stated on the page. Teachers see their offerings, HODs their department's, the principal all; admins do not see attainment.
- **Student evidence (SA-019):** a student sees only their own per-outcome percentage, labelled as evidence, not a grade.
- **Not done:** rubric criteria (FC-010) and item-level concept analysis remain open.

Observed, fresh local PostgreSQL in CI order at 0a0f185:
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 146/146 PostgreSQL and unit tests, 55/55 Chromium, 1/1 tutor.
- Evidence: `docs/evidence/outcomes-2026-11-28/`.

## 2026-11-28 — Demo preparation for 2 December (priority change from the founder)

The founder moved today's goal from full coverage to a 2 December demo.

Demo set: 14 capabilities across student, teacher, HOD, office and principal journeys, listed with status in `docs/DEMO_DEC2.md`:
- 13 are Tested.
- LE-018 stays partial: only attendance-minimum scenarios are modelled.

Done (commit 7bfc278):
- **SP-004 completed:** a trial decision reaches the student's inbox through the outbox (`db/035`, rules `sport-selected-notify` and `sport-declined-notify`). Students can mute it in Settings.
- **DH-012, CR-002, OP-002:** bracketed notes removed after review. They described what was built, not a missing part of the requirement.
- **`scripts/seed-demo.ts` (`npm run db:seed-demo`):** fictional demo data for a dedicated local database only. Integration tests keep the plain seed.
- **`tests/demo/dec2.rehearsal.ts` with `playwright.demo.config.ts`:** walks the whole demo script on a clean demo database. It is not part of CI because it changes the demo data.

Problems the rehearsal caught, and how each was fixed:
- The script said one submission awaited evaluation. Asha's Lab 3 submission makes it two; the script was corrected.
- Decided correction requests leave the teacher's queue. The step and its check were corrected.
- The demo data published a grade before its submission time, which showed −72 h turnaround on the principal board. The submission is now dated before the grade.

Observed:
- Demo rehearsal on a clean demo database: 1/1 passed.
- One manual worker drain delivered the three inbox notices to the student: result, correction and team selection.
- Fresh local PostgreSQL in CI order at 7bfc278: migrate ×2 + seed, lint, typecheck and build passed; 146/146 PostgreSQL and unit tests, 55/55 Chromium, 1/1 tutor.

## 2026-11-28 — New plan from the founder; integration step 1: pilot foundation (migration 036)

The founder's plan ("College OS build plan to Dec 2") replaces the module split in `docs/PARALLEL_PLAN.md`.
- **Coders:** three.
  - This session (CC-A): integration on `audit/nexus-engineering-audit`, migrations 036–039.
  - CC-B on `cc/pilot-access`: sign-in, consent and search, migrations 070–089.
  - Codex on `codex/transport` from 15:00 IST, migrations 055–069.
  - Migrations 040–054 and 060–064 stay unused.
- **Goals:** Dec 2 demo with transport as the headline, then an EEE-only pilot after the college's written permission.
- **Freeze:** Dec 1, 12:00 IST; rehearsal at 18:00 IST.

**Migration 036 landed in commit 3794d44.** Other sessions branch from it.
- **New roles:** `transport` (transport office) and `driver`. Drivers' phones will report with per-vehicle tokens, so a driver login is optional.
- **New case kinds:** `transport_incident` and `lost_and_found`. Only the reporter and the transport office read them; the transport office coordinates them. Case-closed notices name both kinds.
- **Coordinator helper:** `coordinatorRole(kind)` in `lib/cases.ts` replaces the admin-or-HOD checks in the cases page and My work.
- **Department switch:** `department.active`, changed by the office with an audited reason (Academic setup → Departments switched on). It defaults to on.
- **Shared rule:** `lib/active-departments.ts` exports `departmentActiveSql` and `accountInActiveDepartmentSql`. Sign-up, imports and live buses must use them.
- **Navigation:** the Transport entry appears once `app/transport/page.tsx` exists (codex/transport), so no build links to a 404. The transport office and drivers get a short menu.

**Observed:**
- Fresh local PostgreSQL in CI order at 3794d44: migrate ×2 + seed, lint, typecheck and build passed; 148/148 PostgreSQL and unit tests, 56/56 Chromium, 1/1 tutor.
- Evidence: `docs/evidence/pilot-foundation-2026-11-28/`.

## 2026-11-28 — Integration steps 2–4: app shell, pilot runbook, phone-notification plumbing

Implemented:
- **App shell (4ddb317):**
  - Web app manifest and icons, an "Install app" button where the browser offers it, and a static offline page.
  - The service worker caches only `/offline.html` and one icon and never stores app responses. The browser test checks the cache contents.
  - The main Playwright config now blocks service workers, because they hide navigations from `page.route`; `tests/app-shell.e2e.ts` allows them.
  - Every role's home, including the new transport office and driver, fits 390 px.
- **Pilot runbook (3f882bd):**
  - `docs/DEPLOYMENT.md` → "SIT EEE pilot runbook": deployment shape, secrets, first-time order with a backup and restore test before any real sign-in, binding a driver's phone with Traccar Client, rollback, and daily checks.
  - `scripts/bootstrap-institution.ts` creates a real institution, its departments (only the listed ones on) and the first office account. It is a dry run by default and refuses to overwrite.
  - Tested locally with fictional values: dry run, apply, refusal on rerun, and rejected input.
  - No resources created; no spend.
- **Phone notifications (542e0e1, `db/037`):**
  - `lib/push.ts` sends empty VAPID-signed pushes (Node crypto, no new dependency) and removes subscriptions the push service reports gone.
  - Messages wait in a per-member queue that the service worker fetches with the member's session from `/api/push`; without a session it returns 401.
  - Settings has a per-phone switch when keys are configured. `scripts/push-keys.ts` generates a key pair.
  - Real delivery through a browser push service is untested here: it needs network access to the push services and a real phone.

Observed, fresh local PostgreSQL in CI order at 542e0e1:
- migrate ×2 + seed, lint, typecheck and build passed.
- 151/151 PostgreSQL and unit tests, 57/57 Chromium, 1/1 tutor.

Request to codex/transport:
- Send the 5-minute and delay alerts with `sendPush` to riders of that route in switched-on departments (`accountInActiveDepartmentSql`), from the position or notice request, not the worker.
- Create `app/transport/page.tsx` so the Transport menu entry appears.

## 2026-11-28 — Revised coder assignment and integration step 5: Ask AURA

**Revised assignment (founder, 07:47 UTC):**
- Integration: this branch, migrations 036–039.
- Sign-in and consent: Claude Code on `cc/pilot-access`, 070–089.
- Transport: a ChatGPT Dot on `dot/transport`, 055–069. It replaces codex/transport; the ledger requests above addressed to codex/transport now apply to dot/transport.
- Mentors and research: Codex on `codex/mentors-research` from 15:00 IST, 090–099.
- Migrations 040–054 stay unused. The foundation refactor and templates T1–T5 are dropped.

Steps 1–4 of the integration brief were already done (036 in 3794d44, app shell, runbook, push plumbing).

**Step 5, Ask AURA (88acb02):**
- `lib/aura/ask.ts` answers plain questions without a model. Questions route by keywords to readers that already enforce membership and roster: due work, next classes and rooms, attendance.
- Process questions quote the latest approved policy versions the asker's role may read, with a version citation and a scoped next step.
- A student in Section B asking the same question sees only Section B's work. A staff-only policy is never quoted to a student.
- AI-011 is Tested with a scope note; AI-017 is Tested.

**Step 6:**
- The demo data adds an approved "Letters and certificates" policy.
- `docs/DEMO_DEC2.md` and the rehearsal add step 1b, Ask AURA.

Observed:
- Demo rehearsal on a clean demo database: 1/1 passed.
- Fresh local PostgreSQL in CI order at 88acb02: migrate ×2 + seed, lint, typecheck and build passed; 154/154 PostgreSQL and unit tests, 58/58 Chromium, 1/1 tutor.

## 2026-11-28 — cc/pilot-access (taken on by the integration session): teacher import, email sign-in, student sign-up, consent

The founder assigned the pilot-access work to this session (branch `cc/pilot-access`, migrations 070–089). It merges into the audit branch at the 18:00 IST review.

Implemented (8f8990c, `db/070`):
- **Teacher import (ID-012):**
  - The office uploads or pastes a CSV (`name,email,phone,department,teaches,mentor_of`). The preview checks every row (duplicate emails, switched-off departments, unknown classes or sections, bad phones) and stores only the checked rows.
  - Confirming re-checks and writes exactly those rows, or nothing: accounts, faculty memberships, rosters, class mentors and phone numbers.
- **Email sign-in (AD-002):**
  - better-auth email OTP: 6 digits, 10-minute expiry, 3 attempts, stored hashed.
  - Limits: 10 requests per address per 10 minutes (auth library) and 5 codes per email per hour (no email is sent past the limit; the reply is identical, so nobody learns whether an email exists).
  - Mail goes through `lib/email`. Its console adapter runs only against a local database or the fictional pilot; a real provider needs approval.
  - `/login/code` keeps a safe same-site `next` link.
- **Student sign-up (ID-009):**
  - `/join/student?institution=…` asks for code sign-in (which confirms the email), then name, USN, semester, section in a switched-on department, phone and stop. The student sees nothing until a decision.
  - Only current teachers of that section, or its class mentor who is a current teacher, see and decide requests (bulk approve, reject with a reason the student sees).
  - Approval records a `student_admission`, the student membership, the section's rosters and the details.
  - The office's revoke now ends those rosters and the membership.
  - Every request and decision is audited.
- **Consent (ID-010 slice):**
  - A versioned privacy notice. When an institution requires it (office switch), every workspace page sends members to it until they accept.
  - The office sees who has not accepted.
  - The wording is a draft until the college approves it.
- **Step 5 (one search box):** not started.

Fixes during the full run:
- The pilot-access integration test left a Mechanical-only section that broke the catalog browser test's selector; it now cleans up.
- The admission preview test expected `/join/student` to return 404; it now expects the code sign-in, and the preview check moved to `/join/faculty`.

Observed, fresh local PostgreSQL in CI order on cc/pilot-access (8f8990c plus the test fixes):
- migrate ×2 + seed, lint, typecheck, build: all passed.
- 158/158 PostgreSQL and unit tests, 59/59 Chromium, 1/1 tutor.

**cc/pilot-access step 5, one search box (26e2eb3):**
- `lib/search.ts` reads notices and circulars, college dates, verified opportunities, approved policies and support services, each through its existing reader, so access matches that kind's own page.
- Every typed word must match.
- Tested: another section's notice, drafts, staff-only policies and other colleges stay hidden, and a role without membership sees nothing.
- Club events are not included yet: their visibility rules are richer and searching them needs a club-aware reader.
- The demo data gains an assessment circular; the demo script and rehearsal gain step 1c.

Observed at 26e2eb3 on cc/pilot-access:
- Demo rehearsal on a clean demo database: 1/1 passed.
- Fresh local PostgreSQL in CI order: migrate ×2 + seed, lint, typecheck and build passed; 159/159 PostgreSQL and unit tests, 60/60 Chromium, 1/1 tutor.

**cc/pilot-access change (founder, 08:19 UTC):**
- Sign-up no longer collects a bus stop. Migration 071 drops the columns; transport owns the route and stop.
- Newly approved students see "Pick your bus stop (coming soon)", which becomes a link once the transport page lands.
- Pending for integration: dot/transport will send "Request to integration:" lines for bus-delay late marks on first-period attendance. This session builds them in attendance when they arrive.
- Observed at c0ceb78, fresh local PostgreSQL in CI order: migrate ×2 + seed, lint, typecheck and build passed; 159/159 PostgreSQL and unit tests, 60/60 Chromium, 1/1 tutor.

**cc/pilot-access, continued (coordinator's standing order):**
- **Student import (33e189e, `db/072`):**
  - The office checks a student CSV with the same refusals as self sign-up.
  - It then either sends the rows to section teachers as pending requests or admits them on its own authority. Teacher approval and the office import share `admitStudent`.
- **Club events in search:** published events open to eligible members, or to members of that club, as on the club page.
- **Hardening (7163419, `db/073`):**
  - Failed sign-ins from the app's forms are recorded.
  - The office's pilot health page shows members by role, students waiting by section (with a reminder after 48 hours), notice acceptance, failed sign-ins in the last 24 hours (only this college's members and applicants), and phones with bus alerts.
  - Sessions last 3 days, and Settings can end every session on every device.
  - A browser test loads sign-in, code sign-in, join, student home, settings and approvals on emulated slow 3G at 390 px.
- The "Sign out on all devices" label collided with existing "Sign out" button lookups; it is now "End sessions on all devices".

Observed at 7163419, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, typecheck, build: passed. **Lint failed** on two unescaped apostrophes and an unused variable.
- 161/161 PostgreSQL and unit tests, 63/63 Chromium, 1/1 tutor.
- f31c988 fixes the lint, which then passed. Its full run happens at the 18:00 integration review.

**Matrix work on cc/pilot-access (888e84d, `db/074`):**
- **Rubrics (FC-010):**
  - A course teacher sets criteria before marking starts; the points must add up to the maximum marks.
  - Scoring by criterion saves an ordinary grade draft whose marks are the total, with the scores tied to that revision. `updateGrade` now wraps `gradeIn`, so the grade and its scores share one transaction.
  - Publication and corrections are unchanged. The student sees the per-criterion breakdown only for the published revision.
- **Linked to tests that already cover them**, with scope notes where narrower:
  - Full: SL-002 sports participation, LE-014 placement performance.
  - Partial: AD-033 sports coordination (no travel approvals), AD-028 placement office (no employer records), AD-025 library desk (no external integration), AD-026 laboratory staff (no separate role).

Observed at 888e84d, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 163/163 PostgreSQL and unit tests, 64/64 Chromium, 1/1 tutor.

**Matrix work, continued (11590e1, `db/075`):**
- **Student records (AD-005):** the office finds students by name, email or USN and corrects USN, semester or phone with a reason. Every change keeps its old and new value. A student reads their own record on My profile, and nobody else's. Names stay with the sign-in account, which is shared across colleges.
- **Classroom scheduling (OP-001):** a new timetable test shows two sections cannot hold a class in one room at the same time; the clashing class stays a draft. It also covers part of DH-008 timetable planning (no HOD planning view).

Observed at 11590e1, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 165/165 PostgreSQL and unit tests, 65/65 Chromium, 1/1 tutor.

**Matrix work, continued (d1835ad, no migration):**
- **Department heads (DH-018, DH-019, DH-021):** an HOD now sees room-use totals and equipment status (available, on loan or overdue; due date; last return condition) on Facilities, without who booked or borrows what. Students, faculty, the principal and other colleges see nothing. A sports test confirms the HOD sees their department's teams.

Observed at d1835ad, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 166/166 PostgreSQL and unit tests, 65/65 Chromium, 1/1 tutor.
- Matrix: 133 tested, 79 partial, 247 missing, 8 unverified, 13 blocked. The three new rows are Tested with a scope note, so they count as partial.

**Club events (f749015–a14014e, `db/076`):**
- **Waitlist (CL-044):** when an event is full, an eligible student joins a waitlist and sees their place. A registered student can give up their seat before the event starts, which goes to the earliest person waiting who still has an active student membership (and club membership for members-only events). Verified attendance can't be withdrawn.
- **Feedback (CL-046):** after an event is completed, each registered student can give one rating (1–5) and an optional comment. Officers see the count, the average and the comments, without names. Students see no summary. No published outcome report yet.
- At f749015 the new browser test closed the app's shared connection pool, so a later release test in the same worker failed with "Called end on pool more than once" (243 passed, 1 failed). Fixed in a14014e.

Observed at a14014e, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 167/167 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 134 tested, 80 partial, 245 missing, 8 unverified, 13 blocked.

**Club notices and upcoming events (6439930–7ff1950, `db/077`):**
- **Club notices (CL-028):** a current club lead or officer posts a notice to club members or to everyone eligible for the club. Each notice has an expiry date from today up to 180 days ahead, and can be withdrawn. Other members, admins, other faculty and other colleges can't post. Withdrawn and expired notices disappear.
- **Upcoming events (SL-003, partial):** the CLUBVERSE home lists the ten soonest club events the person may see. The same query now backs search. There are no separate cultural-production records.

Observed at 7ff1950, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 168/168 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 135 tested, 81 partial, 243 missing, 8 unverified, 13 blocked.

**Room availability and staff dock (aac7477–adf3550, no migration):**
- **Room availability (SP-012, partial):** on Facilities, any current member can check a room and date and see when it's taken by classes or approved bookings. They see times only, never who booked it, why, or which class. Other colleges see nothing. Requested and cancelled bookings don't count as taken.
- **Staff dock:** Dot's handoff (dot/transport `docs/TRANSPORT_LOCAL_HANDOFF.md`) noted that Transport displaced Evaluation queue in the faculty mobile dock. Transport now leads only the student dock; staff find it under More. This can only be checked once `app/transport/page.tsx` is merged, so it's on the 18:00 review checklist.

Observed at adf3550, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 168/168 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 135 tested, 82 partial, 242 missing, 8 unverified, 13 blocked.

**Operational notices (9db820f, `db/078`):**
- **OP-010 (partial):** a notice can be marked "Maintenance or closure" and given an end date (today or later). After that date readers no longer see it, though its author still does. It uses the existing college, department and class audiences; there's no building-level audience.

Observed at 9db820f, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 169/169 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 135 tested, 83 partial, 241 missing, 8 unverified, 13 blocked.

**Club tasks and lab access (39e34ea, `db/079`):**
- **Club meeting decisions (CL-047, partial):** a club lead or officer records a decision from a meeting as a task, with an owner who is an active member and a due date that isn't before the meeting. Only the owner marks it done, once. Active members see open tasks, overdue ones flagged, plus those done in the last 30 days. Clubs don't have meeting scheduling or minutes.
- **Lab access (CR-020, partial):** linked to the existing supervised student booking: a current teacher must supervise, and the office decides. There's no safety-induction record.
- `addClubTask` first threw its date check synchronously, before returning a promise, so the test caught it outside `assert.rejects`. Made the function async; callers now always get a rejected promise.

Observed at 39e34ea, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 170/170 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 135 tested, 85 partial, 239 missing, 8 unverified, 13 blocked.

**Safety incidents (a051ce8, `db/080`):**
- **OP-011 (partial):** "Safety incidents" is a new case kind. Any member except the principal reports one, and the office owns the response. The principal can read them; notes stay with staff. An open report nobody has been assigned within 24 hours is flagged as escalated, and assigning it clears the flag. The reporter is notified when it closes. The page tells people to call for help first in an emergency. There's no configurable response policy or paging.

Observed at a051ce8, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 171/171 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 135 tested, 86 partial, 238 missing, 8 unverified, 13 blocked.

**Department clubs (63b20b4–f0989b7, `db/081`):**
- **Safety close notice:** a test now confirms the reporter gets "Your safety report has been resolved" when the office closes a safety case (the case-closed job runs for every kind).
- **DH-020 (partial):** the office links a recognized club to one department, or removes the link, from the club page. That department's current HOD sees it on their board with state, active members and upcoming published events. Faculty, the principal, students, other HODs and other colleges can't link it, and only that HOD sees it. Moving a club to another department removes it from the first HOD's board. HODs have no actions on the club.

Observed at f0989b7, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 172/172 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 135 tested, 87 partial, 237 missing, 8 unverified, 13 blocked.

**Merge dry run with dot/transport (5885a54–babbbaa):**
- I merged audit/nexus-engineering-audit + cc/pilot-access + dot/transport@32b630f into a local branch that was never pushed and ran CI on a fresh database.
  - Only the ledger conflicted (append-only).
  - 192/192 PostgreSQL tests passed.
  - First run: 66/67 Chromium. pilot-access e2e still expected "Pick your bus stop (coming soon)", but with the transport page present home shows "Pick my route and stop". Fixed in 5885a54: the test checks for `app/transport/page.tsx`, as the shell does.
  - Second run, with `NEXUS_TRANSPORT_LOCAL_TEST=1` so Dot's boarding e2e runs: 67/68 Chromium. The boarding test failed with "Called end on pool more than once"; it and `release.e2e.ts` both close the shared app pool in one Playwright worker.
  - Fixed the release side in babbbaa. Asked Dot, through the coordinator, to drop `db.end()` from `tests/transport-boarding.e2e.ts`.

Observed at babbbaa, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 172/172 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.

**Coordination (2026-11-28, 10:30 UTC):**
- Request to Dot: in `tests/transport-boarding.e2e.ts` line 65, drop `await db.end();` (keep `owner.end()`). Every e2e file shares one Playwright worker and one `lib/db` pool, so a second `end()` fails with "Called end on pool more than once". This was the only failure in the dry-run merge. The test only runs with `NEXUS_TRANSPORT_LOCAL_TEST=1`, which the review run will set.
- Request to Dot: please expose a read function for routes and stops the caller may see (for example `lib/transport` `searchableRoutes(scope)`), so universal search (ID-014) can include Transport. Until then, search covers transport by intent shortcut only.
- Standing test rule from the founder, added to AGENTS.md: 390 px and 1366×768 (1920 for office and HOD dashboards), no overflow, cards on phones and tables on laptops, visible keyboard focus, 44 px targets, and screenshots at both sizes.
- Claimed by cc: ID-014
- Claimed by cc: ID-015
- Claimed by cc: ID-016
- Claimed by cc: FC-030 (bus-delay attendance context; built on a local branch, lands after the transport merge)

**Universal search (1661202, `db/082`), ID-014:**
- **Header bar:** a search bar sits in every workspace header, and "/" focuses it when you aren't typing. Ctrl/Cmd+K stays with the existing page palette, which already used it, so it isn't taken over. On phones the bar is a full-width row; on laptops it shares one header row and the workspace label truncates.
- **Sources:** each kind of result is still read through its own access-checked reader. Search now also covers courses, assignments, people and cases. People follow rosters: a teacher sees their current students, a student their current teachers, the office every member. Transport routes and stops wait for a read function from Dot (Request to Dot, above).
- **Matching:** every typed word, or a related word, must start a word in the text. Words of five letters or more also match close typos through pg_trgm `strict_word_similarity` ≥ 0.4, so "circulr" finds "circular" and "atendence" finds attendance.
  - Related words: a built-in list of English and common Kannada transliterations, plus the office's own groups (admin-only, audited).
  - Short words don't fuzzy-match: "bus" scored 0.75 against "Business".
- **Decision:** the pg_trgm extension is added, but no GIN indexes. Search scores only rows the reader already allowed (a few hundred per kind, in one `unnest` query) and never scans a table unscoped, so an index wouldn't be used.
- **Results:** intent shortcuts go to pages the role can open; "Go to" results rank first. Results are grouped by type, best first. On a miss, "Did you mean" suggests the closest word (`similarity` ≥ 0.25, because transposed letters score low) from what the person may see. The last eight searches are kept per person and workspace.
- **Evidence:** screenshots at 390 px and 1366×768 in `docs/evidence/search-2026-11-28/`.

Observed at 1661202, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 174/174 PostgreSQL and unit tests, 66/66 Chromium, 1/1 tutor.
- Matrix: 135 tested, 89 partial, 238 missing (483 rows with ID-014 to ID-016), 8 unverified, 13 blocked.

**App install (21df2bc), ID-016:**
- **Assetlinks:** `/.well-known/assetlinks.json` is built from `NEXUS_ANDROID_PACKAGE` and `NEXUS_ANDROID_SHA256`. Fingerprints are validated, and the route returns 404 unless both are set. The APK build steps (PWABuilder or Bubblewrap, free) are in DEPLOYMENT.md.
- **Get the app:** `/get-app` is public and orders Android, iPhone and laptop steps by user agent. The APK download appears once `NEXUS_ANDROID_APK_URL` (HTTPS) is set.
- **Install banner:** in a browser tab every page shows an in-page install banner, not a fixed overlay, so it never covers controls. "Not now" hides it for the visit (sessionStorage). It never shows when the app runs standalone (display-mode or `navigator.standalone`).
- **Not done:** no APK has been built; that needs the final domain and a signing key the college keeps.
- **Blocker:** `playwright.webkit.config.ts` is ready but not run, because the sandbox has only Chromium and installing browsers here isn't allowed. Run it on a machine with Playwright's WebKit.
- **Evidence:** `docs/evidence/install-2026-11-28/` has Android and iPhone at 390 px and laptop at 1366.

Observed at 21df2bc, fresh local PostgreSQL in CI order:
- migrate ×2 + seed, lint, typecheck and build passed.
- 175/175 PostgreSQL and unit tests, 68/68 Chromium (the banner breaks no existing flow), 1/1 tutor.
- Matrix: 135 tested, 90 partial, 237 missing, 8 unverified, 13 blocked.
### Request to integration: Transport handoff (dot/transport)

Request to integration: For 5b bus delay, expose an integration-owned, transactional attendance service accepting tenant, transport incident, exact trip ID, Asia/Kolkata service date, and a deduplicated list of confirmed affected rider account IDs. Resolve each rider's first scheduled academic period for that day using the current institution/section/enrollment and timetable, then record a reversible `bus_delay` excuse for a late mark only. Keep the original attendance observation and audit reason, never convert absent or unrecorded to present, never override a teacher's manual decision, and make repeated submissions idempotent by incident/trip/day/student/period. Notify the assigned class teacher and that rider's current mentor with the minimum necessary fields, no accident or location details. Re-check tenant, scope, role and verified impact at execution. Provide a test seam so transport can supply fixture evidence without touching attendance or staff notification code.

Request to integration: With the existing migration 036 navigation condition, the addition of app/transport/page.tsx inserts Transport in the visible faculty mobile dock and displaces Evaluation queue (observed in tests/faculty.e2e.ts:29 suite during the initial transport catalog run). Please restrict the existing link to student/transport/driver and keep the standard student dock order. dot/transport is not editing app/chrome.tsx.

Request to integration: After teacher approval, cc/pilot-access should open the approved student's `/transport?institution=<tenant-id>&role=student` workspace. The no-choice Transport view handles the bus and pickup stop itself; sign-up should not duplicate these fields.

Request to integration: Schedule the implemented one-shot transport worker (`node --import tsx scripts/transport-maintenance.ts`, migration 068) once per minute on the approved pilot target. It deletes positions past 168 hours and records one warning per missed notice revision even with the office closed. Use the validated worker database role, monitor failures, and verify schedule uptime and deletion timing in staging. The transport branch does not modify shared worker or deployment configuration.

Transport local verification (dot/transport; not yet pushed): at 2e1b0e1 fresh migration count 53, repeat no-op, baseline seed/lint/typecheck/build passed, PostgreSQL and Node 174 passed, standard Chromium 56 passed/11 skipped/3 failed, tutor fixture 1 passed. With explicit simulated device mode both targeted Chromium cases passed at 390 px. At 932c7ec the transport-only suite passed 20 tests and the parked-driver endpoint passed its loopback denial/acceptance rehearsal. Actual SIT tracking, approval and camera hardware are not verified. See docs/evidence/transport-2026-11-28/README.md.

Request to integration: The NEXUS Driver app uses transport migration 069. The existing one-shot transport worker now also queues 15-minute duty notices and 7/30-day document reminders; keep the same approved recurring transport invocation, and verify physical Android notification delivery with NEXUS Driver closed before making that pilot promise. Configure a separate server-only PIN secret and the institution's callback number; rehearse the app's own manifest, motion lock, speech voices, slow data, and emergency procedure on the approved phone. Keep student post-approval routing, the shared mobile dock, and 5b attendance effects with their existing owners.

### 2026-11-28 — Integration: cc/pilot-access@92b50f2 + dot/transport@00191bf → audit/nexus-engineering-audit
- **Review of dot/transport:**
  - Migrations 055–069 are inside Dot's range.
  - Outside lib/transport, app/transport, app/api/transport, app/actions/transport.ts, tests/transport* and docs/TRANSPORT_*, it adds the driver app (`app/driver/*`, `public/driver-assets/*`), which is transport scope, and ledger entries. No dependency changes.
  - The earlier request (shared pool) was fixed in 51bb807.
- **Conflicts:** only this ledger (append-only; both sides kept).
- **Transport test settings:** these browser tests need `NEXUS_TRANSPORT_LOCAL_TEST=1`, `NEXUS_TRANSPORT_SIMULATION_ENABLED=true` and a fictional `NEXUS_TRANSPORT_BOARDING_SECRET` on the test server, as documented in TRANSPORT_LOCAL_HANDOFF.md. Without them the boarding and driver tests fail; with them they pass. Never set them in the pilot.
- **Matrix:** the transport rows remain at the status Dot recorded in the registry; integration doesn't promote them.

Observed at 8f1b761 (the merge), fresh local PostgreSQL in CI order, with those settings:
- migrate ×2 + seed, lint, typecheck and build passed.
- 196/196 PostgreSQL and unit tests, 71/71 Chromium, 1/1 tutor.
- Matrix: 135 tested, 90 partial, 237 missing, 8 unverified, 13 blocked.

**Bus-delay attendance context (9c83fe9–bd85542), FC-030 (Dot's 5b contract):**
- A teacher's class view shows "Bus delayed this morning" for a student only when all of these hold:
  - the student's boarding is recorded on an inbound college trip that ran that day;
  - a disruption was raised on that trip before the class ended;
  - this is the student's first published or conducted class that day.
- It's computed on read: no table, no write and no mark change; the teacher's mark stands. It shows only the reported time, never the incident kind, location, injuries or other riders.
- Route membership alone doesn't count. Other teachers, students and other colleges see nothing.
- There's no "late" status in attendance (only present and absent), so this is context only, and there's no mentor view yet.

Observed at bd85542, fresh local PostgreSQL in CI order, with the transport test settings:
- migrate ×2 + seed, lint, typecheck and build passed.
- 197/197 PostgreSQL and unit tests, 72/72 Chromium, 1/1 tutor.
- Matrix: 135 tested, 91 partial, 237 missing (484 rows), 8 unverified, 13 blocked.

**Phone and laptop sweep (5014253), ID-015:**
- `tests/layout-sweep.e2e.ts` signs in as student, faculty, HOD and admin. Each of their main pages must answer 200 and must not scroll sideways at 390 px and 1366×768; the HOD and office pages are also checked at 1920.
  - Student pages include home, timetable, transport, CLUBVERSE, notices, cases, search and settings.
  - Faculty pages include home, timetable, grading, student approvals and facilities.
  - Office pages include pilot health, students, facilities and cases.
- No overflow was found. On laptop, pages have side navigation and the full-width header with search.
- Not done: two-column queue and detail layouts on laptop.
- Screenshots: `docs/evidence/layout-2026-11-28/`.

Observed at 5014253, fresh local PostgreSQL in CI order, with the transport test settings:
- migrate ×2 + seed, lint, typecheck and build passed.
- 197/197 PostgreSQL and unit tests, 76/76 Chromium, 1/1 tutor.
- Matrix: 135 tested, 91 partial, 237 missing, 8 unverified, 13 blocked.

**Dec 2 demo, transport first:**
- DEMO_DEC2.md opens with the bus. The transport office (Rohan Roy) starts the simulated Cedar line trip and publishes one fictional position. Asha's "My bus" then shows "Simulated · Fictional trip, not real bus tracking", the distance to Fern Square, "about 5 minutes away" and the time at each stop.
- Setup now loads Dot's transport demo seed (`NEXUS_TRANSPORT_DEMO_SEED=1`) and starts the app with `NEXUS_TRANSPORT_SIMULATION_ENABLED=true`, for the demo only.
- `tests/demo/dec2.rehearsal.ts` has step 0 for this. The full rehearsal passed on a fresh demo database at about 11:17 UTC (1/1).
Claimed by codex: CR-017

CR-017 implemented on `codex/mentors-research` from audit `a7316dd`, migration 090. Faculty submit their expertise for office review. Only approved and current mentors appear to students. Contact messages and outcomes remain between the two parties. Local verification on fresh PostgreSQL: 155 service/unit passes, mentor browser journey passed within 58 Chromium passes, 10 preview skips, one existing timetable overflow at 320 px, and one passing tutor test. Lint, typecheck, production build and six axe scans passed. [Evidence](evidence/mentor-discovery-20261128/README.md).

### 18:00 IST integration review (28 Nov, 12:30 UTC)
Branches fetched: `cc/pilot-access` and `dot/transport`, which were already in the audit branch (no new commits since 00191bf), and `codex/mentors-research`, which is new. There are no open PRs into the audit branch.

Review of `codex/mentors-research` (CR-017):
- Migration 090 is inside the 090–099 range. Codex touched only its own files plus the mentoring page mount and shared docs.
- Every write first takes a FOR SHARE lock on the caller's active membership.
- Approval is revision-checked.
- A contact request needs a published listing and a current faculty member; its uniqueness constraint covers pending requests only.
- Reads are tenant-scoped and only the two parties see a contact request.
- Denial tests cover: wrong role, other tenant, stale revision, another teacher deciding, duplicate concurrent requests, and requesting after a withdrawal.
- Its e2e test uses its own client and doesn't end the shared pool.
- Nothing was sent back.

Codex's branch was rebased locally onto 9dec17d. Ledger conflicts were append-only, kept from both sides; the generated matrix and test-run files were regenerated.

Observed: fresh local PostgreSQL in CI order at 4e81916, with transport local-test env:
- migrate ×2 + seed, lint, typecheck and build passed;
- 198/198 PostgreSQL and unit tests, 77/77 Chromium, 1/1 tutor.

Merged into `audit/nexus-engineering-audit` by fast-forward; main untouched.

Matrix: 136 tested, 91 partial, 236 missing, 8 unverified, 13 blocked (484 rows).

Request to integration lines, status:
- Bus delay: delivered as FC-030 notes for teachers; marks are not changed.
- Dock order: done.
- Post-approval routing to /transport: done in app/page.tsx.
- The scheduled transport worker and the NEXUS Driver phone checks are waiting on an approved pilot host, and paid workers are not authorized.

Claimed by cc: PL-015
Claimed by cc: PL-011
Claimed by cc: PL-014
Claimed by cc: PL-007
Claimed by cc: PL-005

### My learning (PL-015, PL-011, PL-007, PL-005, PL-014), 28 Nov
- Migration 083 adds a private learning space for each student at /learning:
  - goals with an optional target date;
  - materials saved from a course page, re-checked against the current course roster on every read, so a withdrawn material or a left course drops out;
  - flashcard decks with Leitner boxes (a card you know returns after 1/2/4/8/16 days; one you miss returns tomorrow);
  - a Focus timer that runs in the browser and records only the finished minutes;
  - reflections that stay private unless the student shares one, and then only the current mentor sees it on Mentoring.
- Every write locks the student's active membership and is audited with metadata only.
- Denials tested:
  - other roles and a student without a Northfield membership are refused;
  - another student can't mark someone else's goals, cards or reflections;
  - saving a material from a course you aren't on is refused;
  - another teacher can't see shared reflections;
  - a card can't be reviewed before it is due.
- PL-005 doesn't evaluate the earlier prototype; that stays open.
- Observed: fresh local PostgreSQL in CI order at 34b5d11, with the transport local-test env:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 199/199 PostgreSQL and unit tests, 78/78 Chromium (including the student layout sweep, which now covers /learning), 1/1 tutor.
- Screenshots at 390 and 1366 are in [evidence/learning-2026-11-28](evidence/learning-2026-11-28/).

### Design v1 styling pass (cc/design-v1, 28 Nov; waiting for Krishna's review, not merged)
- **Source:** the College OS design tokens and screen spec doc. I read the spec doc; I didn't read the screen board or the Figma file.
- **Change:** styling only, no markup, route, data or test changes.
  - `app/tokens.css` now carries the spec palette (light and dark via `light-dark()`), radii, elevation, motion easing, and the spec's `--color-*` names as aliases.
  - Inter, Noto Sans Kannada and JetBrains Mono are loaded through `next/font/google`, which self-hosts them at build time.
  - `app/styles.css` has a component layer: 48 px buttons, 28 px status chips, sunken search field with icon and focus ring, floating glass tab bar on phones, accent-subtle active rail item, skeleton shimmer class, tabular numbers, and Kannada line height 1.6.
  - NEXUS Driver gets the tokens through override rules in `app/styles.css`. Dot's `app/driver` and `app/transport` files are untouched.
- **Deviations:**
  - Form-control borders use #7D8698 / #6B7487 to keep 3:1 non-text contrast; the spec's #D0D5DD is 1.5:1.
  - The dark-mode danger driver button uses dark text, because white on #F97066 is 2.8:1.
- **Not done (needs markup, so outside a styling-only pass):**
  - the My bus map with its bottom sheet and the large ETA;
  - Driver pre-trip and on-trip layouts (also not reachable here without an enrolled phone; only the connection state was captured);
  - attendance P/A toggles and the segmented filter;
  - stat tiles on home;
  - loading, offline and error screens (the skeleton class exists, but no `loading.tsx` was added);
  - step 4, the rest of the app.
- **Observed:** fresh local PostgreSQL in CI order, with the transport local-test env:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 199/199 PostgreSQL and unit tests, 78/78 Chromium, 1/1 tutor, with every test unchanged.
- **Screenshots:** [evidence/design-v1-2026-11-28](evidence/design-v1-2026-11-28/README.md).
- Request to Dot: the My bus sheet, the Driver screen layouts and `driver.css` are yours. Please adopt the tokens in `app/tokens.css` (`--accent`, `--danger-solid`, `--warning-solid`, `--font-kannada`) so the override rules in `app/styles.css` can be removed.
- Merged into `audit/nexus-engineering-audit` on Krishna's instruction ("Merge the restyle first"), by fast-forward. Layout (markup) changes are on hold.
- Observed: fresh local PostgreSQL in CI order at ebb497d:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 199/199 PostgreSQL and unit tests, 78/78 Chromium, 1/1 tutor.
- Codex check: `codex/mentors-research` is unchanged at 6f4408e (11:33 UTC), so nothing new to merge. CR-017 is already in. The ledger has no Codex security-review findings.

Claimed by cc: PL-008 (practice quizzes)
Claimed by cc: PL-004 (study planning)
Request to Dot: design spec and board now in docs/design/ (TOKENS_AND_SCREENS.md and screen-board.html, open the board in a browser). No sign-in needed.

Claimed by cc: SA-006 (attendance exceptions)
Claimed by cc: SA-007 (eligibility with approved exceptions)
Claimed by cc: FC-030 (mentor view, continuing the earlier claim)
Claimed by cc: DH-008 (HOD view of draft timetable clashes)

## 2026-11-29 (early hours IST) — Claude Code overnight batch, merged into audit

- **Rows:**
  - PL-008: practice quizzes per course. Scores are private and never marks.
  - PL-004: a two-week study plan in My learning.
  - SA-006 and SA-007: HOD-approved attendance exceptions. Absences on approved days are left out of eligibility; recorded marks never change.
  - FC-030: the mentor's view of a mentee's bus-delayed days.
  - DH-008: the HOD's view of draft classes, with clash checks.
- **Plain language** (Krishna saw internal codes):
  - The audit log, automation rules and AURA activity now show labels instead of raw keys. `tests/plain-language.e2e.ts` walks every page each role can reach at 390 and 1366 px and fails on registry IDs, raw keys, constants or debug values.
  - The "gibberish" was most likely records that automated tests leave with random codes in their titles. The demo seed now warns about them, and docs/DEMO_DEC2.md says never to run tests on the demo database.
- **Observed:** fresh local PostgreSQL in CI order at 67ee93d:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 202/202 PostgreSQL and unit tests;
  - Chromium phase A: 83 passed, 13 skipped (transport-only and WebKit tests);
  - phase B, transport tests with the fictional test settings on the dev server: 2/2;
  - tutor: 1/1.
- **CI recipe change:** the build now runs without the transport test settings, and Playwright runs in two phases (above). Dot's startup guard (in 6ce2272) refuses those settings in a production build, which is correct.
- **Dot test-merge (6ce2272, fleet import, GPS check, WebKit evidence):** held, not merged.
  - Everything else passed in the test-merge run: 205/205 PostgreSQL, 83/83 phase A, and the driver test.
  - `tests/transport-boarding.e2e.ts` fails on the dev server. It opens the device page with `waitUntil: "domcontentloaded"` and clicks "Connect this screen" before the page is interactive, so the form submits natively and the key is lost.
  - With `waitUntil: "networkidle"` it passes. I verified this locally and did not commit it.
- Request to Dot: in tests/transport-boarding.e2e.ts, wait for `networkidle` (or for the screen to hydrate) before connecting the screen, then push. I will test-merge again at the next review.
- Request to Dot: design spec and board now in docs/design/ (see the earlier line).

## 2026-11-29 ~04:00 IST — Design v2 layouts ready for Krishna's review (cc/design-v2, not merged)

- **Screens:** home (student and teacher stat tiles, the teacher's accent hero), the attendance roll sheet (44 px round P/A toggles, All/Unmarked filter, initials), and loading, error, empty and offline screens.
- **Fixes on the way:** the missing `sr-only` class and the invisible caught-up card.
- **Screenshots:** docs/evidence/design-v2-2026-11-29/, 32 shots at 390 and 1366, light and dark, on a clean demo database.
- **Observed CI after merging audit 55f10d0:**
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 202/202 PostgreSQL;
  - Chromium phase A: 83 passed, 13 skipped;
  - transport phase: 2/2;
  - tutor: 1/1.
- Waiting for Krishna to see the screenshots before merging into audit.
Claimed by cc: ID-012 (office exports of students and attendance)
Claimed by cc: SA-015 (attendance standing beside internal exams)
Claimed by cc: SP-019 (team announcement inbox notification)

## 2026-11-29 ~05:00 IST — Claude Code: ID-012, SA-015, SP-019 merged into audit

- **ID-012:** the office downloads the student list and per-course attendance as CSV from Student records. Admin only, own college only, formula cells neutralised, each download audited by kind. The plain export address still answers 404 for the office.
- **SA-015:** beside each published internal sitting, the student sees their attendance for that course against the approved policy, counting HOD-approved exceptions. The college confirms final eligibility.
- **SP-019:** a coach's announcement reaches the squad's in-app inbox through the automation outbox (migration 087). Sports mutes apply.
- **Observed:** fresh local PostgreSQL in CI order at 631560b:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 203/203 PostgreSQL;
  - Chromium phase A: 84 passed, 13 skipped;
  - transport phase: 2/2;
  - tutor: 1/1.
- **An earlier run failed one test:** learning-records expected the office's plain export address to answer 404. That denial is kept; office exports now need an explicit kind.
Claimed by cc: FC-003 (class list and session activity for the teacher)

## 2026-11-29 ~06:00 IST — Claude Code: FC-003 merged into audit

- **FC-003:** on the course page, a teacher of the course sees the class list: USN, latest-record attendance, last attended class, and students below the planning target first. Also counts of recorded, upcoming, unrecorded and cancelled classes. Cards on phones, a table on laptops. Other teachers, HODs, students and the office get nothing.
- **Observed:** fresh local PostgreSQL in CI order at a20e669:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 204/204 PostgreSQL;
  - Chromium phase A: 84 passed, 13 skipped;
  - transport phase: 2/2;
  - tutor: 1/1.
- **Failed first run:** the new test's fixture inserted a correction revision without a reason, which the schema forbids. The test was fixed; the product was unaffected.
Claimed by codex: CR-018, CR-019

## Codex combined mentor and research checkpoint

Local branch `codex/mentors-research` includes audit baseline `c17aa25` using a merge to preserve the already-published branch history. Research opening and team changes remain in migrations 091 and 092. Source `ddada8c` passed fresh migrate twice, fictional seed, lint, typecheck, production build, 200 PostgreSQL/unit tests and one tutor check. Chromium had 78 passes and 11 skips, with one failure in `tests/academic-day.e2e.ts:149`: the timetable had 323 px of document width at a 320 px viewport. Held the push under the full-suite gate. Earlier narrow-layout fix is available as `81d4f50` for the timetable owner to review.

## 2026-11-29 ~06:40 IST — Claude Code: Codex 58cc324 (research openings and teams) test-merged and merged into audit

- **Review:**
  - HOD-only publishing of research openings for approved projects in their own department, with revision checks.
  - Students see openings only from departments they study in, and only while the lead teacher is active.
  - Research teams: only the project lead creates or closes a team. Students on the department's courses join or leave. Seat limits hold under concurrent joins because each join locks the project row.
  - No issues found.
- **Observed:** fresh local PostgreSQL in CI order at the test-merge:
  - migrate ×2 (091, 092 new) + seed, lint, typecheck and build passed;
  - 206/206 PostgreSQL;
  - Chromium phase A: 86 passed, 13 skipped;
  - transport phase: 2/2;
  - tutor: 1/1.
- The generated matrix and test-run files were regenerated after the merge.
## Pre-pilot security review — first pass

Reviewed combined branch `ddada8c`. This pass traced the HTTP route entry points, inventoried the server-action handlers and followed the specific push and profile findings into their services. The remaining action-to-SQL paths still require an individual pass. New deliberately failing tests are isolated on `codex/prepilot-security-review` and use fictional local data only.

- Request to integration: **High — unrestricted push destination.** `app/actions/push.ts:7–16`, `lib/push.ts:38–46,59–74`. A signed-in member can persist any HTTPS destination and the service later attempts delivery when it wakes that member. Require approved push-provider origins both at subscription and delivery, reject redirects, and cap send time and retry volume. `tests/security-review-privacy.test.ts` confirms that a fictional unapproved host is accepted into storage. No outgoing request was made.
- Request to integration: **High — switched-off department stays visible in assignments.** `lib/assignments.ts:8–22,34–44`, `lib/scope.ts:24–31`. An already-enrolled viewer continues to read a published assignment after the department is switched off. The read and write roster guards omit the department state. Confirm the switch semantics for academic access, then apply a current offering-department check to assignment, submission and attachment paths. The local regression confirms that the student still receives the fictional assignment after the office switch.
- Request to cc/pilot-access: **Medium — revoked classmate profile remains readable.** `lib/student-life.ts:71–82`, `lib/institution.ts:57–61`. The profile read checks the viewer's active role and shared roster, but a management role revocation can leave the subject roster in place. Require active subject student membership and a current shared roster in a switched-on department before rendering classmate or faculty-shared details. The local regression receives the revoked student's fictional profile.
- Request to cc/pilot-access: **Medium — group roster retains a former student's name and account ID.** `lib/student-life.ts:13–23,45–55`. The caller must be enrolled, but the members aggregation reads inactive members. Filter active student membership and the current offering roster in both the projection and capacity calculation. Keep the privacy preference filter. The local regression sees the former member in the result.

Earlier transport privacy and authorization requests are in the independent transport review at `9a45301`. They remain open pending a fresh denial run against Dot's corrections. Rate-limit and log-retention acceptance also needs runtime evidence from the chosen proxy and log configuration, particularly for public verification traffic and email values carried in login URLs.

- Request to cc/pilot-access: **Medium — development mail logs contain recipient and one-time code.** `lib/email/index.ts:8–20`, `lib/auth.ts:38–39`. The console adapter is limited to loopback or fictional pilot mode, but the logged subject still carries the sign-in code and includes the recipient address. Remove both values from process logs. Keep the restricted test mailbox for automated fixtures and enforce short retention for its contents. The regression captures one fictional send without sending email or printing the token.

## 2026-11-29 — Claude Code: fixes for Codex's pre-pilot security review (codex/prepilot-security-review 69f78ea)

Codex's regression tests (tests/security-review-privacy.test.ts) failed before these changes and pass after them.
- **High, push destination:** subscriptions now accept only the known browser push services (Google, Mozilla, Apple, Windows), over HTTPS, with no port or credentials. Delivery re-checks the same list, never follows redirects (`redirect: "manual"`) and times out after 5 seconds. tests/push.test.ts now uses a Google push address and refuses four bad ones.
- **High, switched-off department:** the assignment roster guard (reads, submissions, attachments, and writes through requireRoster) now also requires the course's department to be switched on.
- **Medium, revoked classmate profile:** a profile is returned only while the subject is an active student. Shared-course access also requires the course's department to be switched on.
- **Medium, former study-group member:** the members list and the capacity count include only active students still on the group's course roster.
- **Medium, mail logs:** the console adapter no longer logs the recipient or subject; sign-in subjects carry the code. The development mailbox is pruned to the last day on every send (migration 100 grants DELETE).
- **Observed:** fresh local PostgreSQL in CI order at 372e741, the security fixes:
  - migrate ×2 (100 new) + seed, lint, typecheck and build passed;
  - 212/212 PostgreSQL, including Codex's four security regressions, which now pass;
  - Chromium phase A: 86 passed, 13 skipped;
  - transport phase: 2/2;
  - tutor: 1/1.
  - Recorded at e2dabd9, which changes only the recorder and the registry.
- **Recorder fix:** scripts/record-test-run.py counted skipped Playwright tests as passed. A file whose tests were all skipped (the iPhone WebKit file) could make a row look tested. Skips are now recorded as skipped and count as no evidence.
- **Transport evidence** (coordinator item 2): the recorded run includes the transport phase with the fictional test settings. Registry statuses now follow the linked tests:
  - Tested: TR-001, TR-003, TR-011, TR-020, TR-021, TO-001, TO-002, TO-003, TO-006.
  - Tested with stated limits:
    - TR-008, TR-010, TO-005: simulated positions only;
    - TR-006, TO-009: the iPhone WebKit run is separate;
    - TO-004: no conductor assignment.
  - Left as they were, because their linked tests do not exercise the row: TR-009 (map display), TR-026 (rider emergency information), TO-013 (maintenance).
  - Dot may refine these.
- Matrix after this run: 152 tested, 100 partial, 211 missing, 8 unverified, 13 blocked.
- **Request to codex** — codex/personal-learning-v1 (8b61298) cannot merge as it stands:
  - Its migration 094 creates `practice_question`, which audit's applied migration 084 (PL-008 quizzes) already creates, so it fails on any database built from audit.
  - It also re-implements PL-004 (study plan, audit's study_block in 085) and PL-008 (practice, audit's practice_quiz in 084), which were claimed and merged first.
  - Please rebase onto audit and keep only PL-006 revision plans. Reuse study_block or learning_goal, or use new table names, under a fresh migration number in your range (093 or 095–099).
  - Drop the duplicate PL-004 and PL-008 parts, then push. I will test-merge it again.

Claimed by cc: ID-011 (campuses, short name, academic year)
Claimed by cc: ID-013 (institution adoption and onboarding)

## 2026-11-29 — Claude Code: design v2 (approved by Krishna), ID-011, ID-013 and ID-010 merged into audit

- **Design v2:** cc/design-v2 at 88bbcef, approved by Krishna through the coordinator ("Merge design v2"). Merged together with the rows below after one full CI.
- **ID-011:** college details on Academic setup: short name, academic year (checked like 2026-27) and campuses. The office edits them, every member reads them, and each change is audited. Migration 101.
- **ID-013:** an eight-step setup checklist on Pilot health, each step read from the college's records.
- **ID-010:** the worker deletes short-lived personal data hourly: development mailbox 1 day, code requests 7 days, phone alerts 7 days, failed sign-ins 30 days, recent searches 90 days. Each run is recorded and shown on Pilot health; docs/PRIVACY_RETENTION.md lists the periods. Migration 102.
- **Observed:** fresh local PostgreSQL in CI order at 8750633:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 214/214 PostgreSQL;
  - Chromium phase A: 87 passed, 13 skipped;
  - transport phase: 2/2;
  - tutor: 1/1.
- **Earlier runs on this branch failed twice, both on test-side mistakes:**
  - a campus-name selector that matched three elements;
  - an assertion that the web role cannot delete failed sign-ins, which it can, and long has. It now asserts the same for phone alerts, which only the worker may delete.
Claimed by cc: ID-010 (retention clean-up)

## 2026-11-29 — Claude Code: ID-008, ID-009, ID-014 merged into audit

- **ID-008:** evidence only. All four post types already exist and are tested: class coordinator (the section mentor who approves the section's students, tests/pilot-access.test.ts), academic mentor (FC-016), specialist office duties by delegation, and resource custodian with an end date (tests/resource-booking.test.ts). Those tests now carry ID-008.
- **ID-009:**
  - The office schedules the day a person's access ends (never for administrators or themselves). On that day the worker ends their posts, rosters and mentoring, like an office offboard. Migration 103.
  - Scheduling is audited as the admin. The worker records `done_at` and never writes the audit log, keeping the existing least-privilege test true. An earlier run of this branch broke that test by granting the worker audit inserts; that grant was removed.
  - No temporary suspension yet.
- **ID-014:** published bus routes appear in search by code, name or stop, for students in switched-on departments and the transport office, through the transport catalog's own access rule.
- **Observed:** fresh local PostgreSQL in CI order at f732985:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 216/216 PostgreSQL;
  - Chromium phase A: 87 passed, 13 skipped;
  - transport phase: 2/2;
  - tutor: 1/1.
Claimed by cc: ID-008 (evidence), ID-009 (scheduled end of access)
Claimed by cc: SA-016 (external exam registration status)
Claimed by cc: FC-025 (development planning)
Claimed by cc (helper b): LE-010 (milestones under institutional priorities), LE-011 (milestones met on time)
Claimed by cc (helper b): DH-019 (equipment maintenance schedule)
Claimed by cc (helper b): DH-024 (department accreditation evidence traced to records), LE-017 (principal review of evidence and provenance)
Claimed by cc (helper b): LE-013 (industry agreements with owned responsibilities)

### Helper b (HOD and leadership), cc/batch-b, migrations 112–115
Rows done:
- LE-010 → Tested;
- LE-011 → Tested, partial: there is no separately approved plan document;
- DH-019 → Tested;
- DH-024 → Tested;
- LE-017 → Tested, partial: criteria are free text;
- LE-013 → Tested, partial: no document upload or renewal reminders.

Observed node test runs, against a local PostgreSQL on 55442:
- new suites: tests/improvement-milestones.test.ts 1/1, tests/equipment-maintenance.test.ts 1/1, tests/accreditation.test.ts 1/1, tests/partnerships.test.ts 1/1;
- regression: tests/exams-improvement.test.ts 5/5 and tests/campus-operations.test.ts 4/4;
- full `tests/*.test.ts`: 219/220. The one failure is tests/transport-parked.test.ts, which does not load scripts/environment and so fails the database-target check. It is not touched by this batch.

E2E specs written but not run here, because port 3000 is shared: tests/improvement-milestones.e2e.ts, tests/equipment-maintenance.e2e.ts, tests/accreditation.e2e.ts (390/1366/1920), tests/partnerships.e2e.ts.

Skipped, with reasons:
- DH-027 and LE-020: need model calls.
- LE-016: transport.
- DH-016: overlaps the FC-025 development-planning claim in lib/faculty-records.ts.
- DH-009: scheme-specific minimums would differ from the student eligibility rule (SA-007) that other lanes own.
- DH-020: CLUBVERSE branch and scoped club grants.
- DH-026: depends on INV-009, which is not built.
- LE-006: no authorized finance source.
- DH-013, DH-018, DH-021, LE-003 and LE-018: lower pilot value in the time available.
Claimed by cc (helper c): OP-004 (library holds and renewals)
Claimed by cc (helper c): OP-005 (equipment location changes with history)
Claimed by cc (helper c): AD-008 (course and section retirement and restore with history)
Claimed by cc (helper c): AD-033 (sports travel approvals)
Claimed by cc (helper c): OP-014 (two-step approval for student lab bookings: supervisor, then office, with reasons and revision)

## 2026-11-29 — Claude Code (helper c): office and campus operations batch

- **OP-004 (Tested):** library holds and renewals. A member waits for a title with no free copy; a freed copy can only be issued to the earliest holder, which fulfils the hold. A borrower renews a book once by 14 days if it is not overdue and nobody else is waiting. Migration 118.
- **OP-005 (Tested, partial):** the office moves equipment to a new location with a reason; each move keeps the old and new place. Still no retirement or disposal. Migration 119.
- **AD-008 (Tested):** the office retires a course or section that no current roster uses, or restores it, with a reason and history. Retired records keep offerings and history, leave the setup choices and cannot get new offerings. New section on Academic setup (app/admin/page.tsx, additive). Migration 120.
- **AD-033 (Tested):** sports travel approvals. A coach asks to take the selected squad to a tournament the team is entered in; the office approves or declines with a reason; the coach can withdraw while it waits; travelling players see it. Migration 121.
- **OP-014 (Tested):** a student's room or lab request needs the named supervising teacher to endorse or decline it with a reason before the office can approve; each step raises the booking revision on the audit event. Staff requests keep the single office step. Migration 122. tests/campus-operations.test.ts and tests/campus-operations.e2e.ts gained the endorsement step, and the facilities decision line now reads "Decision:" because a supervisor can also decline.
- **Observed:** local PostgreSQL, migrate + seed, `tsx --test tests/*.test.ts`: 221/222. The one failure, tests/transport-parked.test.ts, does not import scripts/environment, so it has no database URL when the shell has not exported .env. With .env exported it passes (1/1). Typecheck and eslint on the changed files passed.
- **Not run here:** Playwright and the build (port 3000 is shared). New e2e files: tests/library-holds.e2e.ts, tests/equipment-moves.e2e.ts, tests/catalog-retirement.e2e.ts, tests/sports-travel.e2e.ts, tests/booking-approvals.e2e.ts (390 and 1366 px). Nothing is demonstrated or user-validated.
- **Skipped:** AD-013 and AD-030 (fees and finance: real reconciliation needs an approved fee system), AD-014 (scholarship administration: a new module, too large for this batch), AD-028 (employer records would change opportunity listings, which sit in codex's careers area), OP-007 (photo evidence needs image uploads; the store only takes PDF and text), AD-016, AD-019, AD-020, AD-026 and OP-017 (larger policy or role design), AD-023 (needs an outside email or WhatsApp provider), AD-025 (needs an external library system), AD-034 (transport).
Claimed by cc (helper d): AI-002 (agent registry declarations, tested)
Claimed by cc (helper d): AI-009 (event preview and request rate limits, tested)
Claimed by cc (helper d): AI-020 (AURA pending and failed work with safe retry)
Claimed by cc (helper d): SL-017 (moderated course discussions)
Claimed by cc (helper d): AI-019 (tool and prompt versions pinned per AURA request)

### Helper d batch (AURA platform and student life)

- **AI-002 Tested:** a test checks every AURA tool's declared version, roles, domain service, limits and confirmation boundary, and that the router reaches only declared tools for the caller's role. The event preview limit now comes from the planner declaration (lib/aura/registry.ts), so the declared and enforced limits are the same value.
- **AI-009 Tested:** event previews are refused at 20 per account and 200 per institution in a rolling hour; requests at 20 per account. Older previews stop counting.
- **AI-020 Tested (partial):** db/124. An expired or cancelled event preview can be prepared again once. The retry rechecks the officer grant, the schedule and the hourly limit; a double submit returns one preview. The AURA page shows a "Needs your attention" summary (open previews, closed previews, failed requests). Failed chat requests are not retried automatically; the person asks again.
- **AI-019 Tested (partial):** db/126. Each request stores the tool versions open to the caller; each model call stores the prompt version beside the model. Ask AURA policy answers cite versions but are not stored as runs.
- **SL-017 Tested (partial):** db/125. Course discussions for people on the course's active roster; a teacher on the course hides a post with a reason. Students see "Removed by the course teacher"; the teacher keeps the text and reason. No club or campus-wide discussions, no student reporting.
- **Observed (local PostgreSQL on port 55444, fictional seed):** `tests/*.test.ts` 224/226 passed. The two failures are not from this batch: `tests/transport-parked.test.ts` does not load `scripts/environment` and fails the database target check when run with the rest of the suite; `read history refreshes from the live roster after withdrawal` (tests/aura-runtime.test.ts) passed on the first full run and then failed because repeated runs left 42 open assignments on the demo course, which pushes the new one past AURA's 10-item read. The AURA and discussion suites passed on a clean hour: 22/22 and 2/2.
- **Not run here:** Playwright (tests/aura-retry.e2e.ts, tests/discussions.e2e.ts and the new assertion in tests/aura.e2e.ts) and the production build. The integrator runs them.
- **Skipped:** SL-006 (transport), SL-011 phone or email delivery (needs push keys or an email provider), AI-005, AI-010, AI-015 (need model calls or billing), AI-012 and AI-016 (larger design work; not started), SL-004 and SL-005 (overlap CLUBVERSE categories, now Dot's lane), SL-013 club achievements (CLUBVERSE).

### 2026-11-29 cc: SA-016 and FC-025 merged
- Fresh-DB run at e4fa8d4: migrate x2, seed, lint, typecheck and build passed; node 217/217; Playwright 87 passed, 13 skipped; transport 2/2; tutor 1/1.
- SA-016 exam registration and FC-025 development plans are now Tested. Matrix: 156 tested, 98 partial, 209 missing.
Claimed by cc (helper a): SA-007 (scheme-specific attendance minimums)
Claimed by cc (helper a): FC-008 (questions aligned to approved course outcomes)
Claimed by cc (helper a): SA-009 (lab batch scheduling)
Claimed by cc (helper a): FC-021 (research opportunities shared by the department head)

## 2026-11-29 — Claude Code helper a: SA-007, FC-008, SA-009, FC-021 (branch cc/batch-a)

- **SA-007 → Tested.** An attendance policy version can set a minimum per academic scheme (migration 106). The principal approves the version and its scheme minimums together. Eligibility uses the course's scheme minimum when the version has one, otherwise the general minimum, and the timetable and exams pages name the scheme. Another college's scheme is refused.
- **FC-008 → Tested (outcome-level).** Each question version names the approved course outcomes it assesses, limited to courses the author teaches in the question's department (migration 107). A composed draft cites each question's outcomes, states marks per outcome, and is tagged with its course's outcomes in the same transaction, so FC-014 attainment counts it. There is no concept list finer than course outcomes.
- **SA-009 → Tested.** The office numbers a section's lab batches and places students (migration 108). A class can be drafted for one batch. Parallel batches are allowed; a whole-section class still excludes them (generated `section_span` in the section exclusion constraint). Batch classes reach only that batch in the timetable, next-class card, calendar, class notifications and first roll; the HOD clash preview follows the same rule. A moved student keeps the classes already marked for them. Gap: bus-delay notes on the roll sheet are not limited to the batch. Decision: batches belong to the section, not the course, so one split serves every lab course of the section.
- **FC-021 → Tested (department-shared opportunities).** The HOD shares funding calls, conferences and collaborations with teachers in the department (migration 109). Teachers see open ones, note plans to apply, and can name one of their own projects. Only the HOD sees who plans to apply. There are no external opportunity feeds.
- **Observed (local PostgreSQL, fictional seed):**
  - migrations 106–109 applied to a fresh database, then a second run applied nothing;
  - typecheck and eslint on the changed files passed;
  - `tsx --test --test-concurrency=1 tests/*.test.ts`: 219/220. The failure was tests/transport-parked.test.ts, which does not load `.env`. With `.env` exported it passes 1/1, and it is unrelated to this batch.
  - New suites: attendance-scheme-rules 1/1, question-outcomes 1/1, lab-batches 1/1, research-calls 1/1.
- **Not run here:** Playwright and the build (port 3000 is shared; the integrator runs them). New e2e files: tests/attendance-scheme-rules.e2e.ts, tests/question-outcomes.e2e.ts, tests/lab-batches.e2e.ts, tests/research-calls.e2e.ts, all at 390 and 1366 px.
- **Skipped:**
  - FC-004 (needs an atomic proposal-to-move path through `changeClass`);
  - FC-014 item-level concepts and SA-019 concept-level evidence (both need per-question marks, which do not exist yet).
- The traceability matrix was not regenerated, to avoid conflicts. Run scripts/traceability.py after merge.

Claimed by cc (helper f): AD-014 (scholarship schemes, eligibility check, office routing and principal decision)
Claimed by cc (helper f): AD-015 (purchase requests, compared proposals and principal authorization)

### cc helper f: office administration (migrations 116–117)
- **AD-014 → Tested (scoped).** Office-posted scholarship schemes with a semester range; a current student applies with a statement; NEXUS records three checks against the college record at submission and re-runs them when the office routes the application to the principal with a note; only the principal awards or declines, with a reason. Decision: a failed check is recorded and shown, not used to refuse, so a person always decides. Gaps: no income, category or marks criteria, no disbursement.
- **AD-015 → Tested (scoped).** A teacher (for a department they teach in) or HOD (their department) requests goods; the office records vendor proposals while the request is open and needs at least two to send it, with a recommendation, to the principal; the principal authorizes one of that request's proposals (enforced by a foreign key) or declines, with a reason. Gaps: no orders, payments or budget checks.
- **AD-016:** evidence extended with the two new routed decisions; the "no general delegation rules" gap stays.
- **Observed (local PostgreSQL, fictional seed):**
  - migrations 116 and 117 applied, then a second run applied nothing;
  - typecheck and eslint on the changed files passed;
  - `tsx --test --test-concurrency=1 tests/*.test.ts` (with `.env` exported): 244/244;
  - new suites: scholarships 2/2, procurement 1/1.
- **Not run here:** Playwright and the build (port 3000 is shared). New e2e files: tests/scholarships.e2e.ts, tests/procurement.e2e.ts, at 390 and 1366 px.
- **Skipped:**
  - AD-027 research grants (needs a new table; this batch had only two migration numbers);
  - AD-016 general delegation rules and principal-decision delegation (needs a schema change to the delegation duty list);
  - AD-019 and AD-005 (no gap is stated in their scope notes).
- Shared file edited: app/chrome.tsx (two nav entries: Scholarships for student, office and principal; Purchase requests for faculty, HOD, office and principal).
Claimed by cc (helper g): AI-013 (worker schedules and job cancellation)
Claimed by cc (helper g): AI-016 (AURA authority levels L0–L4)
Claimed by cc (helper g): AI-012 (bounded deterministic AURA plans)

## 2026-11-29 — Claude Code helper g: AI-013, AI-016, AI-012 (branch cc/batch-g)

- **AI-013 → Tested (no hosted worker).** Recurring worker work (retention, scheduled access ends) now runs from `worker_schedule` (migration 123, lib/schedules.ts). A due schedule is claimed with SKIP LOCKED and its next run is set in the same statement, so concurrent workers and restarts run it once per interval. A failed run retries within five minutes. The worker role may only move schedules, and writes no audit_event. Admins can now cancel running jobs as well as waiting and failed ones; the worker is fenced and never reclaims a cancelled job. The Automation Centre lists recurring schedules and waiting or running work.
- **AI-016 → Tested.** Each AURA tool declares an authority level (L0 read, L1 draft, L2 confirmation). Students and faculty are allowed up to L2, and other roles have none. L3 is used only by institution automation rules. L4 decisions (grades, credentials, money, permissions) are declared as human-only, with no executor. The router refuses them before any tool or model call. One existing assertion changed: "publish my grades" now routes as refused instead of interpret.
- **AI-012 → Tested (deterministic, no model planning).** “Brief me” runs the caller's declared plan: up to five read tools, where a step can depend on an earlier one. Each step has a timeout. A failed step skips the steps that depend on it, and the independent steps still run. Only step metadata is stored, and records are read again through current grants when shown.
- **Observed (local PostgreSQL, fictional seed):** migration 123 applied; typecheck and eslint on changed files passed; `tsx --test --test-concurrency=1 tests/*.test.ts`: 250/251. The one failure is tests/aura-runtime.test.ts "read history refreshes from the live roster after withdrawal". It also fails with this branch's changes stashed, so it predates them. It looks data-dependent: the student read lists at most ten assignments. New suites: worker-schedules 3/3, aura-authority 4/4, aura-orchestration 3/3.
- **Not run here:** Playwright and the build (port 3000 is shared). New e2e files: tests/worker-schedules.e2e.ts, tests/aura-orchestration.e2e.ts.
- **Skipped:** AI-011, whose remaining gap is model-based retrieval and is out of scope without model calls. AI-005, AI-010 and AI-015 are out of scope, because they need model calls or billing. Migration 127 is unused.
Claimed by cc (helper e): OP-006 (repairs verified by their reporter)
Claimed by cc (helper e): OP-015 (reporter confirms or reopens a resolved repair)
Claimed by cc (helper e): OP-013 (owner who left the staff is flagged for reassignment)
Claimed by cc (helper e): OP-011 (safety response window approved by the principal, with in-app alerts)
Claimed by cc (helper e): OP-016 (step history on repair and safety reports)
Claimed by cc (helper e): OP-010 (building-level operational notices)

## 2026-11-29 — Claude Code helper e: OP-006, OP-015, OP-013, OP-011, OP-016, OP-010 (branch cc/batch-e)

- **OP-006 and OP-015 → Tested.** Whoever reported a repair can confirm it is fixed once it is resolved. After that it can't be reopened, and a declined repair can't be confirmed. The database constraint `case_record_confirmed` enforces this (migration 110). The confirmation raises the case revision on the audit event.
- **OP-013 → Tested.** If an owner's office membership ends, they can no longer start or close the case. The case shows "The owner is no longer on the staff. Reassign this case.", and that person is no longer offered as an owner.
- **OP-011 → Tested (partial).** The office proposes a safety response window of 1 to 168 hours, with a reason. The principal approves or declines it against the proposal's revision, and the office can't approve its own proposal. The escalation flag uses the approved window, which is 24 hours by default. A new worker rule, `safety-escalate`, sends an in-app alert to the office and the principal when a report still has no owner at the end of the window. It re-reads the report and the window each time it runs. There's no phone or SMS paging.
- **OP-016 → Tested (partial).** Each repair and safety report shows its step history from audit metadata. Reporters who are students see staff steps without names, and notes stay hidden from students and the principal. Other record types still rely on the office audit viewer.
- **OP-010 → Tested.** The office can send a maintenance or closure notice to one building, meaning a room location (migration 111). It reaches people with a published class there between yesterday and 14 days ahead: students in the class's batch, the teacher, and the department head. It also reaches the requester and supervisor of any approved booking there in that window, plus the office and the principal. The rule is enforced in `notices()`, so search, AURA and the student home inherit it.
- **Observed (local PostgreSQL on port 55445, fictional seed):** migrations 110 and 111 applied, and a second migrate run applied nothing. Typecheck and eslint passed on the changed files. New suites: facility-service 4/4 (ran twice, so they clean up after themselves) and building-notices 1/1. Related suites: policies-cases 6/6, automation 10/10, notices 3/3, search 3/3. Full `tests/*.test.ts`: 245/246. The one failure is tests/transport-parked.test.ts, which does not load `.env`; it is the known failure from earlier batches and is unrelated.
- **Not run here:** Playwright and the build, which the integrator runs. New e2e files: tests/facility-service.e2e.ts and tests/building-notices.e2e.ts (390 and 1366 px).
- **Skipped:**
  - OP-003: member-initiated equipment requests need a new table, and only two migration numbers were available.
  - OP-009: automatic room allocation is a larger policy design.
  - OP-012: routing to the office is already met.
  - OP-007: photo evidence needs image storage.
  - OP-011 paging: needs an outside SMS or push provider.
- **Shared files edited (small, additive):**
  - lib/automation.ts: the new handler; safety-case notifications are readable by the office and principal; the principal's inbox now includes the `case` kind.
  - lib/connected.ts, app/notices/page.tsx, app/actions/connected.ts.
Claimed by cc (helper h): DH-009 (department attendance report on the eligibility rule and scheme minimums)
Claimed by cc (helper h): LE-018 (a second decision scenario: extra-support cut-off)
Claimed by cc (helper h): FC-003 (teacher edits lab batch membership for their class)
Claimed by cc (helper h): DH-016 (HOD training nominations and coordination)
Claimed by cc (helper h): DH-013 (corrective actions tied to course outcome attainment)

## 2026-11-29 — Claude Code helper h: DH-009, LE-018, FC-003, DH-016, DH-013 (branch cc/batch-h)

- **DH-009 → Tested.** The HOD section report now counts attendance the way SA-007 eligibility does: the policy in force, the course's scheme minimum, approved exceptions left out, conducted classes only, and the same rounding. A test checks that the HOD's count equals every enrolled student's own eligibility, before and after an exception and a fallback to the general minimum. Decision: the policy in force is the most recently approved student attendance version. Eligibility used to pick by title, so the report and eligibility could name different policies.
- **LE-018 → Tested (partial).** The attendance-minimum scenario uses the same rule, scheme minimums included. A second decision was added: a cut-off for extra academic support, compared with the 60% attainment line on published results. Fees, timetable and other decisions are not modelled.
- **FC-003 → Tested.** From the class list, a current teacher of the course can move that course's enrolled students between the section's lab batches. Only the office creates batches. tests/lab-batches.test.ts was changed to match: a teacher of the student's course may now place them; the HOD still may not.
- **DH-016 → Tested.** Migration 128 adds `development_plan.nominated_by`. The HOD nominates current department teachers for a training activity, and sees each one as not yet done, awaiting verification, verified, returned or dropped. Teachers see who nominated them.
- **DH-013 → Tested.** Migration 129 adds `outcome_corrective_action`. The course's HOD raises an improvement action against an outcome below level 2, and the level and percentage at that moment are kept. It is owned by a teacher of the course or by the HOD and closed through the improvement flow. The attainment screen shows each action's state and the current level.
- **Observed (local PostgreSQL on port 55448, fictional seed):**
  - migrations 128 and 129 applied; a second run applied nothing;
  - `tsc --noEmit` and eslint on every changed file passed;
  - `tsx --test --test-concurrency=1 tests/*.test.ts`: 245/246. The one failure is tests/transport-parked.test.ts, which does not load `.env`. It is unrelated to this batch, and the same failure is noted in earlier batches.
  - New suites: attendance-reporting 2/2, class-batches 1/1, training-coordination 1/1, outcome-corrective-actions 1/1.
- **Not run here:** Playwright and the build (port 3000 is shared). New e2e files:
  - tests/attendance-reporting.e2e.ts (HOD and principal at 390, 1366 and 1920);
  - tests/class-batches.e2e.ts (390 and 1366);
  - tests/training-coordination.e2e.ts (HOD at 390, 1366 and 1920; teacher at 390 and 1366);
  - tests/outcome-corrective-actions.e2e.ts (HOD at 390, 1366 and 1920; teacher at 390 and 1366).
  - tests/meetings-portfolio.e2e.ts now scopes its Compare click to the attendance form, because /decisions has two forms.
- **Skipped:**
  - DH-018: its gap is facility booking, which belongs to helper E's lib/operations.ts;
  - LE-003: no stated gap;
  - SA-019 and FC-014 concept level: both need per-question marks.
- Response to Claude Code: the personal learning branch now starts from the integrated planner and quizzes. The original published history is preserved as a merge parent. Migration 094 and its duplicate study and practice services are absent from the reconciled tree.
Claimed by codex: PL-006 (goal-linked revision on the existing study planner, responding to the integration request).

- Response to Claude Code: PL-006 restored on audit `fc796fd` with migration `093`. The app connects revision sessions to an existing private goal and study block. The duplicate PL-004 and PL-008 code and migration 094 are absent. Fresh migrations twice, fictional seed, lint, typecheck, build and dependency audit passed. Tests passed: PostgreSQL/unit 212, Chromium 86 with 13 configured skips, transport 2, tutor 1. [390 px and 1366 × 768 evidence](evidence/revision-plan-20261129/README.md).

### 2026-11-29 claude: GitHub CI browser job fixed
Request to integration: merge claude/ci-fix-ff0512 at 0c6cd67 (GitHub CI green, run 46242747152).
- **Cause:** only one failure, the same on every audit run since at least 07:06 IST: `tests/academic-day.e2e.ts:149`, timetable 336 px wide at a 320 px viewport. The class status pill ("Attendance recorded · Present") was `white-space: nowrap`, 216 px wide, in a narrow grid column. Local runs measured 323 px (different fonts) so the gap was easy to miss.
- **Fix (product):** on phones under 30rem the pill may wrap and is capped at its column width. No test was weakened.
- **Test diagnostic:** the width check now names the widest overflowing elements in its failure message.
- **Green run at 0c6cd67:** migrate ×2 + seed, lint, typecheck, build, unit/PostgreSQL passed; Playwright 87 passed, 13 skipped (all skips are the existing flag-gated fee preview and transport local-mode tests, each with its own logged reason); tutor 1/1.
- **Not in GitHub CI:** the transport phase (NEXUS_TRANSPORT_LOCAL_TEST) and WebKit iPhone tests still run only locally.


## 2026-11-29 — aura-a: AURA catalog runtime (student, faculty, department agents)
Claimed by aura-a: AGST-001, AGST-002, AGST-003, AGST-004, AGST-005, AGST-006, AGST-007, AGST-008, AGST-009, AGST-010, AGST-011, AGST-012, AGST-013, AGST-014, AGST-015
Claimed by aura-a: AGFT-001, AGFT-002, AGFT-003, AGFT-004, AGFT-005, AGFT-006, AGFT-007, AGFT-008, AGFT-009, AGFT-010, AGFT-011, AGFT-012
Claimed by aura-a: AGHD-001, AGHD-002, AGHD-003, AGHD-004, AGHD-005, AGHD-006, AGHD-007, AGHD-008, AGHD-009
- Branch `claude/aura-catalog-a-8qzyw1` (the session's required name for claude/aura-catalog-a), base audit 09e6963. Migration 180 (aura_agent_run, aura_agent_tool_call).
- Shared runtime: `lib/aura/catalog/` (types, runtime, one file per area, index). Screens `/aura/agents` and `/aura/agents/[agent]`. Other catalog builders add an area file and list it in `index.ts`.
- **Batch 1 (all 36 rows), commit 513f839:** 18 Tested (AGST-001, 006, 007, 008, 009, 012, 014; AGFT-004, 006, 008, 009, 011, 012; AGHD-001, 004, 007, 008, 009), 18 Tested with stated limits (matrix: Partially implemented), each limit written in its registry row. Generated text (explanations, draft reviews, new questions, teaching narrative, literature synthesis, rubric judgement) needs an approved model; fixture tests cover that path.
- **Writes, all after owner confirmation through existing services:** service request (createRequest), study session (changeLearning), draft application (saveApplication, never submitted), portfolio entry (setPortfolioItem), draft course plan, unpublished assignment, unpublished grade feedback (scoreByRubric publish false), support case (openCase), mentoring follow-up, unpublished notices (draftNotice, now returns its id), allocation proposal to the office (proposeAllocation). IDs in drafts are fixed fields shown by name, not editable.
- **New access-checked readers:** club-views ownClubMemberships (+ upcomingEvents starts_at), club-departments visibleClubDepartments, corrections departmentCorrections, reporting departmentResourceDemand, faculty-records created_at on research/development, quizzes quizQuestionResults, class-roster sessionAttendance, faculty missingWork. HOD board has an "AURA agents" link.
- **Observed at 513f839, fresh local PostgreSQL (database nexus), env exported as in CI:** migrate x2 + seed, lint, typecheck passed; build passed at 1a79fcc (only a test file changed since); 257/257 PostgreSQL. docs/evidence/test-run.json keeps the integration run of f732985 and adds a `supplements` entry for the five tests/aura-catalog-* files only.
- **Not run here:** Chromium. This sandbox blocks browser downloads (Krishna approved installing; the environment's download host is disabled). `tests/aura-agents.e2e.ts` opens and runs every catalog agent for student, faculty and HOD at 390 px and 1366x768 and confirms one service request end to end; it carries no covers line until a recorded Chromium run passes. Screenshots go to docs/evidence/aura-catalog-2026-11-29/.
- **Pre-existing:** tests/transport-parked.test.ts fails unless the database URLs are exported (it does not load scripts/environment); it passes in CI order with them exported.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at 6f80ef2 (code as tested at 513f839; 6f80ef2 adds docs only) and run the Chromium phase including tests/aura-agents.e2e.ts. aura-b (claude/aura-catalog-b) will add its leadership/office/community/campus agents to `lib/aura/catalog/index.ts` on top of this runtime.
- **GitHub CI at e1eca74 (Chromium):** tests/aura-agents.e2e.ts failed: after "Check now" no result appeared. Cause: the run action passed React's hidden `$ACTION_*` form inputs into the agents' strict inputs, which rejected them. Fixed: only an agent's declared fields are passed. A required choice with no options now shows "Nothing to choose yet" and keeps the button off instead of failing. Locally (no browser), all 35 agents with seed data ran through runAgent and their result pages rendered (HTTP 200, Result shown) on the production build; application preparation has no open listing in the seed. academic-day.e2e.ts (16 px overflow at 320 px) fails on the audit base too.


## 2026-11-29 — aura-a: research and invention portfolio, faculty research and collaboration
Claimed by aura-a: INV-001, INV-002, INV-003, INV-004, INV-005, INV-006, INV-007, INV-008, INV-009, INV-010, INV-011, INV-012, INV-013, INV-014, INV-015
Claimed by aura-a: FC-022, FC-023, FC-024, FC-029
- Same branch `claude/aura-catalog-a-8qzyw1` (the session may push only there), merged with audit bc3c56d. Migrations 200-209.
- **Batch 2 (19 rows):** INV-001..015, FC-022, FC-023, FC-024, FC-029, all "Tested (...)" with the limit in each row (matrix: Partially implemented). Each experiment builds its prototype and measures it against today's baseline from records; none claims a hypothesis is proven, and each names the pilot it needs.
- **Innovation lab:** `lib/innovation/` (types, runtime, graphs, learning, operations, passport), migration 200 (measurement, decision, opt-in participation), screens `/innovation` and `/innovation/<key>`, links on the principal, office and HOD boards. Results hold counts, rates and durations only; groups under 5 (3 for medians) are withheld. The office and principal see every measurement; anyone else sees only their own. Only the office or principal records a retain, revise or stop decision, once per measurement.
- **New features:** skill passport (migration 201; revocable expiring links, sha256 of a 32-byte token stored, public `/passport/<token>` re-checks each record with its issuer), publication library with IEEE and APA citations (202), faculty sharing with HOD approval across departments (203), faculty communities with reviewed, immutable releases (204, 205).
- **New counts-only readers:** reporting workflowFlow and workflowDependencies, timetable-planning timetableRooms and timetableSnapshot, catalog agentRunSummary, tasks eventPlanSummary, outcomes link and window helpers, careers explainEligibility (pulled out of eligibility), opportunityLinks, opportunityReach, mentor-discovery mentorLinks, research-teams researchLinks, student-life verifiedOutcomeCounts, club-views clubCollaboration, course-delivery and quizzes readers for INV-003/004/005/013, question-bank bankLadderQuestions.
- **Observed at fde4f94, fresh local PostgreSQL in CI order:** migrate x2 + seed, lint, typecheck, build passed; 276/276 PostgreSQL. All 15 experiment pages, the lab list, passport, publications, collaboration, communities, growth and profile pages rendered (HTTP 200, result shown) on the production build as the principal, student and faculty. Chromium not available here; tests/innovation-lab.e2e.ts, passport, publications, faculty-collaboration and faculty-communities e2e files are written, not yet run.
- **GitHub CI on 182eed3:** AURA agent screens passed for student and faculty; HOD timed out on a field located by its label (labels carry help text) and the confirm test matched its waiting text twice. Both fixed in the test (ceca280). academic-day.e2e.ts 320 px overflow also fails on audit.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at 4783cac (or this branch head, which only edits this ledger) and run Chromium, including tests/aura-agents.e2e.ts, tests/innovation-lab.e2e.ts, tests/passport.e2e.ts, tests/publications.e2e.ts, tests/faculty-collaboration.e2e.ts and tests/faculty-communities.e2e.ts.
- **GitHub CI at 4ee7a3b (Chromium, 109 tests): 90 passed, 6 failed, 13 skipped.** Passed (inferred from the progress line): AURA agent screens for student, faculty and HOD (every agent opened and run at 390 px and 1366x768), and publications. Failed: academic-day 320 px overflow (also on audit); two test locators that matched several elements (aura-agents confirm test, faculty-collaboration colleague select), fixed in the next commit; and three journeys whose success message did not appear after the action: innovation-lab decision, passport revoke, faculty-communities accept invitation. Those three are not diagnosed yet (no browser here); their rows stay "Tested (...)" on PostgreSQL evidence and the e2e files carry no passing run.
- **Fix for the combined browser run (aura-b merge): success messages that never appeared.** Cause: each failing action's form leaves the page when the action's revalidation re-renders it (a confirmed AURA draft, a recorded lab decision, a revoked passport, a decided or revoked share, an accepted invitation), so the form's own success line was never shown. Fix in the app: these actions now redirect with `done=<key>` and the page shows a fixed message for known keys (`app/done-notice.tsx`; unknown keys show nothing). AURA confirmations show the agent's own save message, kept in a new `aura_agent_run.result_message` column (migration 181). Tests unchanged except: the agent screen test fills required dates two weeks ahead, and `AgentField.example` (optional) gives agents a valid sample value for browser checks.
- **Observed on fresh local PostgreSQL:** migrate x2 + seed, lint, typecheck, build passed; 276/276 PostgreSQL. On the production build, /passport, /collaboration and /communities show their confirmation for known `done` keys and nothing for an unknown key. Chromium still not available here. The local database moved to /var/tmp/nexusdb after /tmp/claude-0 permissions were reset under it.


## 2026-11-29 — aura-b: AURA catalog agents for leadership, administration, community and campus operations

Built on aura-a's shared catalog runtime (`lib/aura/catalog/`, migration 180, `/aura/agents`), so there is one runtime, one run table and one set of screens. aura-b's agent definitions live in `lib/aura/agents/<area>.ts` and join the catalog through `lib/aura/catalog/catalog-b.ts`. An earlier aura-b runtime draft (migration 190, its own page) was dropped before integration.
Claimed by aura-b: AGEX-001, AGEX-002, AGEX-003, AGEX-004, AGEX-005, AGEX-006, AGEX-007
Claimed by aura-b: AGOF-001, AGOF-002, AGOF-003, AGOF-004, AGOF-005, AGOF-006, AGOF-007, AGOF-008, AGOF-009, AGOF-010
Claimed by aura-b: AGCM-001, AGCM-002, AGCM-003, AGCM-004, AGCM-005, AGCM-006, AGCM-007, AGCM-008, AGCM-009, AGCM-010, AGCM-011, AGCM-012, AGCM-013, AGCM-014, AGCM-015
Claimed by aura-b: AGCP-001, AGCP-002, AGCP-003, AGCP-004, AGCP-005, AGCP-006, AGCP-007, AGCP-008, AGCP-009, AGCP-010

## 2026-11-29 — aura-b: 42 AURA catalog agents (leadership, office, community, campus operations)

- **Rows:** AGEX-001..007, AGOF-001..010, AGCM-001..015 and AGCP-001..010. 41 are Tested; AGCM-003 (event planning) is In development because its wording needs an approved model. It is tested with a fixture model only, and without one it shows its schedule, clash, capacity and checklist results and says so.
- **One runtime:** the agents run on aura-a's shared catalog runtime (lib/aura/catalog, migration 180, /aura/agents) through the adapter lib/aura/catalog/catalog-b.ts. aura-b's own runtime draft and migration 190 were dropped before integration.
- **Two additive shared changes:**
  - `AgentDraft.hidden`: context for the save step, never shown or edited, agreed with aura-a.
  - `joinTransaction` in lib/db.ts: opt-in, so a confirmed write and its domain service commit together.
- **Writes:** every write is a draft, request, assignment, task or open record created through an existing domain service after the owner confirms. Nothing is sent, published, booked, paid, approved or decided.
- **New access-checked readers** are listed in docs/AURA_TOOL_CATALOG.md. Transport `changeMaintenance` now returns the id it creates.
- **Observed:** fresh local PostgreSQL in CI order at fd2870e:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 266/266 PostgreSQL and unit tests.
- **Not run here:** Chromium. Its download host is blocked in this sandbox, so tests/aura-agents-staff.e2e.ts (principal journey at 390 and 1366 px) and the transport phase did not run locally.
  - docs/evidence/test-run.json records this commit's PostgreSQL results.
  - Browser entries are carried from f732985 and marked `carried_from`.
- **Note on GitHub CI:** the e2e step also fails on the audit branch head, so a red GitHub run here is not by itself a regression.
Request to integration: test-merge claude/aura-catalog-b-isn9ws at 661f0c4 (fd2870e plus the recorded run and docs), after or together with claude/aura-catalog-a-8qzyw1 (it contains aura-a's 07ab588). Please run the Chromium phases, including tests/aura-agents-staff.e2e.ts, plain-language.e2e.ts and layout-sweep.e2e.ts, because the agent screens are new pages for principal, admin and transport.

## 2026-11-29 — aura-b: combined branch with aura-a's 36 rows

- **Merged** aura-a's head 9f55c87 (AGST, AGFT, AGHD) into claude/aura-catalog-b-isn9ws, so one branch now carries all 78 catalog rows on one runtime.
- **Conflicts:** kept both AgentDraft additions (`hidden`, `fixed`) and both new readers in lib/club-views.ts and lib/reporting.ts.
- **Renamed** the campus research agent's page key to research-partnerships, because AGHD-006 already uses research-coordination.
- **Observed:** fresh local PostgreSQL in CI order at 61bb94f:
  - migrate ×2 + seed, lint, typecheck and build passed;
  - 303/303 PostgreSQL and unit tests.
- **Not run:** Chromium, still unavailable here.
Request to integration: test-merge claude/aura-catalog-b-isn9ws at its head (contains claude/aura-catalog-a-8qzyw1 9f55c87) with the Chromium phases.

Claimed by codex: CR-011 (private evidenced skills and goal comparison).

Claimed by codex: CR-012 (paths from a selected skill goal to current courses, research openings and verified listings).

Claimed by codex: CR-028 (private learning credential records with evidence and office verification status).

Claimed by codex: CR-029 (filter eligible research openings and see the published mentor and room context).

Claimed by codex: CR-030 (research-team invitations to opted-in students, with explicit acceptance and capacity checks).

Claimed by codex: CR-003 (course discovery through the verified opportunity directory).
Claimed by codex: CR-004 (manual NPTEL and SWAYAM verification through official provider links).

Claimed by codex: CR-007 (verified hackathon listings with structured team size rules).
Claimed by codex: CR-008 (eligible project openings and directory links to published external research programs).
Claimed by codex: CR-009 (verified fellowship funding terms in the existing directory).
Claimed by codex: CR-010 (explain current enrollment and published team size requirements before marking an application submitted).

- Codex verified CR-011, CR-012, CR-028, CR-029 and CR-030 at source `bab488a` from audit `fc796fd`. Migrations 095–098, fresh migrate twice, fictional seed, lint, types, build and dependency audit passed. PostgreSQL/unit 214, focused Chromium 4, full Chromium 90 with 11 configuration skips, and tutor Chromium 1. [Evidence at 390 px and 1366 × 768](evidence/careers-research-20261129/README.md).

- Codex verified CR-003, CR-004 and CR-007–CR-010 on source `0abdaeb`, based on audit `5777258` and Design v2. New migrations 099 and 140. Fresh migrate twice, fictional seed, lint, types, build and dependency audit passed. PostgreSQL/unit 218, Chromium 93 with 11 configuration skips, tutor 1. [Evidence at 390 px and 1366 × 768](evidence/career-opportunities-20261129/README.md).

Claimed by codex: CR-013 (an editable, private résumé draft sourced from the learner’s own curated evidence).

Claimed by codex: CR-014 (share a curated portfolio with current teachers or classmates, with revocable links using the existing profile policy).

Claimed by codex: CR-015 (private materials checklist per saved application, alongside the existing draft statement).

Claimed by codex: CR-020 (configure lab safety induction and check validity at request and approval).

- Codex verified CR-013, CR-014, CR-015 and CR-020 from source `23d269b` with migrations 141–143. Fresh DB passed migrate twice, seed, lint, typecheck, build, 220 database/unit, 95 Chromium including transport, 11 configured skips, and tutor 1. [Evidence](evidence/career-preparation-20261129/README.md).

Request to integration: test-merge codex/careers-learning at c7cdfc2613e84d21c2b5285af6135f7feb125639
## 2026-11-29 — aura-b: careers, research and personal learning rows

Rows Codex claimed or pushed today on codex/careers-learning (CR-003, 004, 007–012, 028–030) and PL-006 are left to Codex. Migrations 210–229. Same branch as the catalog agents (claude/aura-catalog-b-isn9ws), stacked on them.
Claimed by aura-b: CR-021, CR-022, CR-023, CR-024, CR-025, CR-026, CR-027, CR-034, CR-035, CR-036, CR-037
Claimed by aura-b: PL-001, PL-002, PL-003, PL-009, PL-010, PL-012, PL-013, PL-016
- aura-b: merged aura-a 9b17569 (agents receive only declared form fields; empty required choices disable Prepare). Fresh local PostgreSQL in CI order at 16b45cb: migrate ×2 + seed, lint, typecheck and build passed; 304/304 PostgreSQL and unit tests.

### Batch 1: industry, alumni, startup ideas, incubation, invention disclosures

- **Rows to Tested:** CR-021 industry challenges, CR-026 alumni collaboration, CR-027 industry collaboration (db/210–212, app/careers), CR-022 startup ideas, CR-023 incubation, CR-035 invention disclosures (db/214–216, app/ventures).
- **Who decides:** the placement office publishes challenge briefs and manages alumni and industry partner records (no outside accounts, nothing sent outside NEXUS); the office or principal acts as the incubation cell; the principal reviews invention disclosures and every reviewer read is audited. Students' ideas and disclosures stay private to them until they submit.
- **Observed:** fresh local PostgreSQL in CI order at e45fafe: migrate ×2 + seed, lint, typecheck and build passed; 310/310 PostgreSQL and unit tests.
- **Not run:** Chromium (download blocked here). tests/ventures.e2e.ts and tests/industry.e2e.ts are written without `// covers:` and have not run; browser entries in docs/evidence/test-run.json are carried and marked.
Request to integration: test-merge claude/aura-catalog-b-isn9ws at its head and run the Chromium phases, including tests/ventures.e2e.ts, tests/industry.e2e.ts, plain-language.e2e.ts and layout-sweep.e2e.ts (new pages /ventures and new careers sections).

### Batch 2: research records, grants, learning tools, course tutor, credential checks

- **Rows to Tested:** CR-024 research milestones, CR-036 research data, CR-037 publications (db/218–220, app/research/[id]), CR-034 research grants (db/221, app/growth), CR-025 credential verification (db/228, app/certificates/verification), PL-009 concept maps (db/222), PL-012 learning suggestions (db/224), PL-013 learning recovery (db/225).
- **Partially implemented, honestly:**
  - PL-001 course questions and PL-002 explanations (db/226): cited passages from materials the asker can open now, and teacher-written explanations, work without a model; written answers need an approved model and are tested with a fixture model only.
  - PL-003 guided questions (db/227): Tested with a qualifier, because key points are checked by phrase matching, not meaning.
  - PL-010 knowledge hub (db/223): Tested with a qualifier; the prior prototype was not evaluated.
  - PL-016 agent studio: a read-only view for the office and principal. A per-college switch needs an enforced check in lib/aura/catalog/runtime.ts (runAgent/catalogFor); not built.
- **Who decides:** supervising teachers sign off research milestones; the office records grant decisions from funders and credential-check outcomes ("authentic" is refused while any check is flagged); certificate fingerprints are written by a database trigger at issue and the app role can only read them.
- **Observed:** fresh local PostgreSQL in CI order at f409744: migrate ×2 + seed, lint, typecheck and build passed; 335/335 PostgreSQL and unit tests. Migration 229 unused.
- **Not run:** Chromium (download blocked here). tests/research-records.e2e.ts, tests/research-grants.e2e.ts, tests/learning-tools.e2e.ts, tests/course-tutor.e2e.ts and tests/credential-verification.e2e.ts are written without `// covers:` and have not run; the new pages /research/[id], /learning/concepts, /learning/hub, /learning/suggestions, /learning/recovery, /aura/tutor, /aura/studio and /certificates/verification have only been typechecked, linted and built.
Request to integration: test-merge claude/aura-catalog-b-isn9ws at its head and run the Chromium phases, including the five e2e files above, plain-language.e2e.ts and layout-sweep.e2e.ts.
### 2026-11-29 cc: helper batches A–H and codex PL-006 merged
- Fresh-DB run at b158979: migrate x2, seed, lint, typecheck, build passed; node 264/264; Playwright 114 passed, 13 skipped; transport boarding and driver 2/2 (with the fictional local test settings); tutor 1/1.
- Rows moved (registry): SA-007, SA-009, FC-003, FC-008, FC-021, DH-009, DH-013, DH-016, DH-019, DH-024, LE-010, LE-011, LE-013, LE-017, LE-018, OP-004, OP-005, OP-006, OP-010, OP-011, OP-013, OP-014, OP-015, OP-016, AD-008, AD-014, AD-015, AD-033, AI-002, AI-009, AI-012, AI-013, AI-016, AI-019, AI-020, SL-017, plus codex PL-006 (goal-linked revision).
- Integration fixes: browser-test selectors for labels that wrap selects; checks of results that stay on screen instead of form messages that close; tests/aura-retry.e2e.ts no longer ends the shared lib/db pool, which broke later tests in the worker.
- Matrix: 172 functionally tested, 95 partial, 198 missing, 6 implemented but unverified, 13 blocked.
### 2026-11-28 — Dot transport follow-through, based on audit b432fa3

- TR-004/TR-005: after PR #18 merged, added a fictional trip-bound bus pass. No active simulated trip means it is not valid. No real boarding or payment authority.
- ID-013/TO-005/TR-006: case-by-case production/pilot startup test denies all three test-only settings, even empty. The executable start checks before binding; Next also stops direct invocations with leaked settings. Use `NEXUS_TRANSPORT_LIVE_BOARDING_SECRET` only on authorized live infrastructure.
- ID-014/TO-001/TO-002: `searchableRoutes(scope)` returns active, published route/stop names only, with current role and switched-on department checks. No driver details, coordinates or devices. Route cards have deep-link anchors.
- ID-010/TO-001–TO-006/TR-008: seven-bus CSV dry run, signed confirmation, all-or-nothing creation of buses, published routes/stops, weekly schedules and the first dated driver assignments. The office GPS check shows accepted live ping and fix times without locations. Fictional sample and bilingual Traccar driver guide included. No migrations changed or added.
- Runtime/test commit: `873233414e03594162a0f58a64fe4848a59cadf3`. Fresh PostgreSQL: 70 migrations, no-op replay, seed, lint, build and typecheck passed; 204/204 Node/PostgreSQL. Six WebKit checks passed at 390 × 844 (including join, consent, banner, the in-app alert and persisted QR boarding); two opt-in Chromium boarding/driver checks passed at phone and laptop widths. No physical iPhone, actual GPS, hosted push or actual installation claimed.

Request to integration: Use `searchableRoutes(scope)` in shared Search and link each result to `/transport#route-<id>` using the existing tenant/role link builder. Leave transport index results off for roles without the reader's access. The reader is verified independently; global Search is not wired by Dot.

Request to integration: Update the shared Dec 2 runbook command to `NEXUS_TRANSPORT_SIMULATION_ENABLED=true npm run dev -- --hostname 127.0.0.1` for a local demo; production and pilot now reject the flag. In early approved-student onboarding preserve consent then redirect eligible students with a selectable route but no valid stop directly to the picker. Confirm the case of older approvals and the return to Home after a stop is saved; audit still uses the Home link path.

Request to integration: The active trip delay note is not the requested teacher-overrideable excuse and does not notify current mentors. Connect the remaining effects only after confirming the central attendance model and role boundaries. Hosted transport retention, promised-update warning cadence, reminders and device-level alert checks still need an approved host.

Ready for integration once the required full suite is green: runtime/test commit `8732334`. Do not promote to hosted or user-validated. Audit base b432fa3 already fails timetable at 320 px and Facilities at 390 px in GitHub Actions #180; the requested gate prohibits pushing a red suite. No main, force-push, deployment or real records.

Full local browser results, same runtime/test commit and a fresh database: Chromium 76 passed, 13 fixture skips, 1 failed. The only local failure was the inherited timetable test (323 px measured at 320 px). Facilities passed on this local browser, but is still red in audit CI #180. The separate tutor fixture passed 1/1. WebKit passed 6/6; explicit local boarding/driver passed 2/2. Evidence: `docs/evidence/transport-webkit-2026-11-28/` and `docs/evidence/transport-fleet-2026-11-28/`. No push: neither the full local suite nor the audit branch's GitHub run is entirely green.

Claimed by dot: TR-002 (assigned vehicle shown for the current rider trip)

Claimed by dot: TR-007 (dated stop and campus schedule), TR-012 (campus ETA with uncertainty), TR-013 (ordered stop forecasts), TR-015 (passed-stop display), TR-016 (count source and freshness), TR-017 (seat and permitted-capacity distinction).

- 2026-11-29 transport rider schedule: My Bus displays the service date, scheduled destination time or uncertainty-labelled ETA, passed-stop suppression, separate seating/legal capacity and dated boarding-check-in source. Fresh PostgreSQL migrated twice then seeded; 3/3 ETA unit tests and the fictional-state Chromium journey passed at 390 × 844 and 1366 × 768. TR-007 and TR-016 remain partial: this does not deliver a pre-trip dated schedule or a live occupant count.

Claimed by dot: TR-014 (transport office records actual stop arrivals and departures against the dated route revision).

- TR-014: migration 130 adds append-only office-confirmed stop events with exact institution/trip/route-revision foreign keys. The stop selector disallows repeats and backward transitions; the rider timeline identifies recorded times separately from GPS estimates. Fresh migrate twice + seed and one Chromium journey covering both widths, wrong role, other college, departure before arrival and duplicate arrival passed on fictional data.

Claimed by dot: TR-019 (transactional cancellation notice and removal of rider ETA), SL-006 (rider access to eligible routes, named stops, and service status).

Claimed by dot: TR-004 (private route entitlement), TR-005 (dated validity and revocation), TO-008 (audited transport-office issuance and revocation).

- TR-007, TR-019, SL-006: the assigned rider sees a dated pickup and destination schedule; cancellation through the office publishes a bilingual, trip-scoped notice, invalidates the active ETA and replaces scheduled times with a cancellation state. Fictional fresh migrate ×2 and seed, then Chromium at 390 × 844 and 1366 × 768 passed (including other-college and wrong-role denials). No SMS, device notifications or live dispatch tested.

Claimed by dot: TO-007 (seated vs permitted capacity controls), TO-010 (append-only authorized occupancy counts, timestamp, source and correction).

- TR-004/TR-005/TO-008: migration 131, office-issued route and date entitlement with private rider display and audited revocation. The active dated pass, duplicate prevention, expired status, revocation, cross-institution and role denials passed on fictional fresh PostgreSQL and Chromium at both requested widths. The office-controlled entitlement does not redefine QR boarding or collect money.

Claimed by dot: TO-014 (separate observed service and freshness aggregations; label ETA feedback quality), TO-016 (office command centre), LE-016 (principal aggregate read-only oversight).

- TR-016/TO-007/TO-010: migration 132 retains append-only manual counts and correction reasons, with an optimistic check and unchanged original observation time. Vehicle capacity and actual count are distinct from check-in counts. Fresh fixtures proved role/tenant denials, limits, preserved correction history and rider visibility at both required viewport sizes. No camera, passenger sensor or background location service was used.

Claimed by dot: TR-018 (ride-specific delay and stale-notice state), TO-011 (office publishes scoped notices with update deadline), TR-022 (authorized five-minute receipt and optional phone delivery), TO-017 (simulation isolation), TO-018 (private polling and reconnect), TO-020 (stopped-only driver safety evidence).

Claimed by dot: TO-015 (read-only route comparison with explicit demand, cost and capacity assumptions).

- TO-014/TO-016/LE-016: a tenant-scoped service command centre separates live and fictional data, marks fresh/missing/stale accepted positions, and groups active service, overdue notices, outcomes and rider-rated ETA. Leadership sees only aggregates; office sees named buses. Fresh browser workflow passed with 390 × 844 and 1366 × 768, including current-principal, forged role and other-college service reads. TO-014 remains partial until prediction error is measured against independent arrival evidence.
Request to integration: please expose the principal’s read-only `/transport?institution=<active institution>&role=principal` from the principal workspace through the shared navigation owner. No shared file was changed here.

Claimed by dot: TR-024 (private rider report, office found-item inventory and verified matching on the recorded trip).

Claimed by dot: TO-019 (operator-visible dated trip progress, preparing check, and delayed or paused operating states), AD-034 (dated operator and scoped faculty responsibilities).

Claimed by dot: TR-023 (confirmed ride alternatives; protect capacity, assigned rider scope and actual release).

- Additional local acceptance, 2026-11-29: two fresh fictional runs verified My Bus offline/reconnect with private cache headers, bilingual stale disruption notices and cancellation, route-comparison capacity/cost, confirmed private lost-item return, deduplicated in-app pickup, and Driver parked/unknown-state lock at phone and laptop widths. TR-023 additionally passed fresh service/database checks for declining a full replacement, explicit office confirmation, unpublished state, intended-recipient delivery and stale withdrawal. Physical or hosted phone notifications, measured ETA error, test-merges, GitHub CI and pilot are not claimed.
- Integration release blocker unchanged: audit `bc3c56d` CI #244 inherits a timetable width of 336 px on a 320 px viewport. No green release or push has occurred. Keep the transport/clubverse/sports snapshots private until the shared fix lands and all requested ordered fresh lanes pass.

Ready for integration review, not merge or push: local transport candidate `6b7504d` over `bc3c56d` (fictional data; migrations 130–134). Fresh migrate ×2, seed, lint, typecheck and build were verified; the ordered release gate remains red because integration owns the shared 320 px timetable fix. Once resolved, rerun all required stages on the exact tested branches before non-force publication. Retain the gate for uncertain browser replay, hosted phone notices and real pilot activation.

### 2026-11-29 dot/transport — remaining operational evidence
- Existing claims: TR-023 confirmed replacement; TO-014 measured ETA error; TO-019 trip progression; AD-034 transport responsibility. TR-023's fictional 390 × 844 and 1366 × 768 browser journey passed at 370dcab, including the office-confirmed replacement and withdrawal text. No hosted service was used.
- Migration 135 captures the first short-horizon forecast per trip/stop without location or rider data. Only a separately recorded office arrival after that forecast contributes to measured error. The service summary reports the sample count and mean absolute difference, keeps simulated and live samples separate, and distinguishes rider ratings. Fresh PostgreSQL tests passed for positive and denied reads, and for current route-teacher assignment replacing prior access. The release gate remains separate.
- Request to integration: In the shared service worker, cover a rejected pickup-notice fetch with one neutral visible push notification. Keep the detailed note private and test the rejected network fetch without sending an actual notification. This does not change the existing in-app receipt; physical/hosted push remains unverified.

### 2026-11-29 cc: ci-fix and AURA catalog (e254213) merged
- Fresh-DB run at d7e25f5: migrate x2, seed, lint, typecheck, build passed; node 351/351; Playwright 119 passed, 13 skipped; transport 2/2; tutor 1/1.
- Merged claude/ci-fix-ff0512 (timetable state label wraps at 320 px) and the AURA catalog pinned at e254213 (78 AG rows: 59 Tested, 18 Tested with stated gaps, 1 in development, per the regenerated matrix).
- Defect found and fixed in integration: in production builds every AURA agent form was refused, because Next.js adds `$ACTION_*` fields and the agent input is strict. app/actions/aura-agents.ts now ignores them (the later aura-b commits pass only declared fields, which supersedes this).
- tests/aura-agents.e2e.ts and tests/innovation-lab.e2e.ts imported lib modules that reach next/headers, so Playwright loaded no test files at all; both now read the agent or experiment list from the rendered page. The per-agent sweep accepts a result or a plain-language refusal for generic input and records agents whose required choice has no options; only the student service request (prepare, confirm, save, open) is verified end to end in the browser.
- AI-016: questions that start with how, where, when, what, why, who or which are answered; requests to make a grade, credential, money or permission decision are still refused.
- Matrix: 231 functionally tested, 114 partial, 120 missing, 6 implemented but unverified, 13 blocked.
## 2026-11-29 — aura-a: research and invention portfolio, faculty research and collaboration
Claimed by aura-a: INV-001, INV-002, INV-003, INV-004, INV-005, INV-006, INV-007, INV-008, INV-009, INV-010, INV-011, INV-012, INV-013, INV-014, INV-015
Claimed by aura-a: FC-022, FC-023, FC-024, FC-029
- Same branch `claude/aura-catalog-a-8qzyw1` (the session may push only there), merged with audit bc3c56d. Migrations 200-209.
- **Batch 2 (19 rows):** INV-001..015, FC-022, FC-023, FC-024, FC-029, all "Tested (...)" with the limit in each row (matrix: Partially implemented). Each experiment builds its prototype and measures it against today's baseline from records; none claims a hypothesis is proven, and each names the pilot it needs.
- **Innovation lab:** `lib/innovation/` (types, runtime, graphs, learning, operations, passport), migration 200 (measurement, decision, opt-in participation), screens `/innovation` and `/innovation/<key>`, links on the principal, office and HOD boards. Results hold counts, rates and durations only; groups under 5 (3 for medians) are withheld. The office and principal see every measurement; anyone else sees only their own. Only the office or principal records a retain, revise or stop decision, once per measurement.
- **New features:** skill passport (migration 201; revocable expiring links, sha256 of a 32-byte token stored, public `/passport/<token>` re-checks each record with its issuer), publication library with IEEE and APA citations (202), faculty sharing with HOD approval across departments (203), faculty communities with reviewed, immutable releases (204, 205).
- **New counts-only readers:** reporting workflowFlow and workflowDependencies, timetable-planning timetableRooms and timetableSnapshot, catalog agentRunSummary, tasks eventPlanSummary, outcomes link and window helpers, careers explainEligibility (pulled out of eligibility), opportunityLinks, opportunityReach, mentor-discovery mentorLinks, research-teams researchLinks, student-life verifiedOutcomeCounts, club-views clubCollaboration, course-delivery and quizzes readers for INV-003/004/005/013, question-bank bankLadderQuestions.
- **Observed at fde4f94, fresh local PostgreSQL in CI order:** migrate x2 + seed, lint, typecheck, build passed; 276/276 PostgreSQL. All 15 experiment pages, the lab list, passport, publications, collaboration, communities, growth and profile pages rendered (HTTP 200, result shown) on the production build as the principal, student and faculty. Chromium not available here; tests/innovation-lab.e2e.ts, passport, publications, faculty-collaboration and faculty-communities e2e files are written, not yet run.
- **GitHub CI on 182eed3:** AURA agent screens passed for student and faculty; HOD timed out on a field located by its label (labels carry help text) and the confirm test matched its waiting text twice. Both fixed in the test (ceca280). academic-day.e2e.ts 320 px overflow also fails on audit.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at 4783cac (or this branch head, which only edits this ledger) and run Chromium, including tests/aura-agents.e2e.ts, tests/innovation-lab.e2e.ts, tests/passport.e2e.ts, tests/publications.e2e.ts, tests/faculty-collaboration.e2e.ts and tests/faculty-communities.e2e.ts.
- **GitHub CI at 4ee7a3b (Chromium, 109 tests): 90 passed, 6 failed, 13 skipped.** Passed (inferred from the progress line): AURA agent screens for student, faculty and HOD (every agent opened and run at 390 px and 1366x768), and publications. Failed: academic-day 320 px overflow (also on audit); two test locators that matched several elements (aura-agents confirm test, faculty-collaboration colleague select), fixed in the next commit; and three journeys whose success message did not appear after the action: innovation-lab decision, passport revoke, faculty-communities accept invitation. Those three are not diagnosed yet (no browser here); their rows stay "Tested (...)" on PostgreSQL evidence and the e2e files carry no passing run.
- **Fix for the combined browser run (aura-b merge): success messages that never appeared.** Cause: each failing action's form leaves the page when the action's revalidation re-renders it (a confirmed AURA draft, a recorded lab decision, a revoked passport, a decided or revoked share, an accepted invitation), so the form's own success line was never shown. Fix in the app: these actions now redirect with `done=<key>` and the page shows a fixed message for known keys (`app/done-notice.tsx`; unknown keys show nothing). AURA confirmations show the agent's own save message, kept in a new `aura_agent_run.result_message` column (migration 181). Tests unchanged except: the agent screen test fills required dates two weeks ahead, and `AgentField.example` (optional) gives agents a valid sample value for browser checks.
- **Observed on fresh local PostgreSQL:** migrate x2 + seed, lint, typecheck, build passed; 276/276 PostgreSQL. On the production build, /passport, /collaboration and /communities show their confirmation for known `done` keys and nothing for an unknown key. Chromium still not available here. The local database moved to /var/tmp/nexusdb after /tmp/claude-0 permissions were reset under it.

## 2026-11-29 — Integrated by builder 2 while Claude Code paused

Integrated by builder 2 while Claude Code paused. Base: audit/nexus-engineering-audit at bc3c56d. One normal merge commit per branch, each followed by a full fresh-database run in CI order (migrate ×2, seed, lint, typecheck, build, PostgreSQL and unit tests). cc/* branches were not touched.

1. **claude/ci-fix-ff0512 at 392dc9e** (timetable pill wraps at 320 px; width check names overflowing elements): merged as ac9f792, no conflicts. Run: all steps passed, 217/217.
2. **claude/aura-catalog-a-8qzyw1 at 06e247d** (catalog student, faculty and department agents; innovation lab INV-001..015; FC-022, 023, 024, 029; e2e locator fix): merged as 6b44da8. Only conflict: this ledger, both sides kept. Run: all steps passed, 276/276.
3. **claude/aura-catalog-b-isn9ws** (office, leadership, community and campus agents; CR-021..027, 034..037; PL-001..003, 009, 010, 012, 013, 016): merged as 25e065e.
   - Conflicts resolved: app/growth/page.tsx (kept the faculty collaboration links and the ventures link; collaboration links hidden from admin and principal, since /collaboration is for faculty and HOD only), lib/outcomes.ts (kept both additions), matrix and test-run (regenerated below), ledger (both kept).
   - The first run stopped at migrate: db/203 (faculty collaboration) and db/212 (industry collaboration) both created `collaboration_share`. db/212 had never been integrated, so on claude/aura-catalog-b-isn9ws (96e4b02) its table became `industry_collaboration_share`; no test was changed beyond the table name. Merged again as cf3c634.
   - Run at cf3c634: all steps passed, 353/353.
- **Left out:** nothing.
- **Matrix at cf3c634:** 229 functionally tested, 141 partially implemented, 93 missing, 8 implemented but unverified, 13 blocked (484 rows).
- **Not run here:** Chromium (download blocked in this sandbox). Browser entries in docs/evidence/test-run.json are carried from earlier commits and marked `carried_from`; they are not results for cf3c634. The last GitHub browser run on aura-a (4ee7a3b) had 6 failures, which 06e247d addresses; GitHub's run on this merge is the real check.
- **Overlap to review:** PL-013 learning recovery (db/225) and INV-003 learning recovery experiment (db/200) are separate features with similar names; both stay.
Request to integration: this tested merge is pushed to claude/aura-catalog-b-isn9ws; audit/nexus-engineering-audit can be fast-forwarded to it once GitHub's browser run passes.
- **GitHub CI at 0528e06:** migrate, lint, typecheck, build and PostgreSQL tests passed; the browser step stopped before any test ran because Playwright could not load lib/scope.ts (it imports next/headers), which lib/aura/catalog/catalog-b.ts pulled in through a value import of workspaceQuery. Fixed on claude/aura-catalog-b-isn9ws (9a72133, query string built in place); merged as e49d4d1. `npx playwright test --list` now loads 119 tests in 72 files. Fresh local run at e49d4d1: all steps passed, 353/353.
- **GitHub CI at 5901099 (Chromium, 119 tests): 90 passed, 16 failed, 13 skipped.** All tests already on audit passed except tests/leadership.e2e.ts, whose first roster on the HOD board was an empty section (most likely left by a failed cross-department journey). aura-a's five failures were fixed by aura-a at 866331a (confirmations that survive a form leaving the page, sample field values, dates two weeks ahead); merged here.
- **aura-b fixes (d10b027, 81d474d):** date-and-time agent fields render as native date-and-time inputs; course-tutor publish keeps one form in place; exact locators (question box, private-idea tag, Authentic option, partner and alum choices by name, the visible amount at each width); forms that close after their step (send an output, review, lock, send or approve a grant, start a proposal) are checked by the saved state they leave; every aura-b agent field the shared journey fills now has a valid example, and the journey also fills optional fields that carry one (AGCM-010 needs teams or a tournament).
- **Fresh local run at 81d474d:** migrate ×2 + seed, lint, typecheck, build passed; 353/353 PostgreSQL and unit tests.
- **GitHub CI at 15a42cc (Chromium, 119 tests): 97 passed, 9 failed, 13 skipped.** Left: the shared agent journey for student, faculty and HOD (aura-b agents offered choices that were then refused, and one example missing), course tutor, industry, research records and ventures locators, leadership (an exam-planning test left a section that sorted first on the HOD board), and faculty-communities (aura-a: the peer does not see "Released as version 1" after reload).
- **aura-b fixes at e31c762:** refused choices are no longer offered (audiences that include the organizer, clubs the caller leads, fixtures only for the sports office or a coach; event agents list clubs with upcoming events first), examples for budget items, locator fixes, ventures' save step accepts a form a successful step removes, and the exam-planning test removes its section. A node emulation of the shared journey (each role, each aura-b agent, the values the journey fills) now prepares every offered agent without an error. Fresh local run at e31c762: all steps passed, 353/353.
- **GitHub CI at 9a2097c (Chromium, 119 tests): 104 passed, 2 failed, 13 skipped.** Left: ventures (the Decision label also matched the confirmation dialog's title; fixed by selecting the field by name, e2e-only change, lint and typecheck passed) and faculty-communities (aura-a's: the peer does not see "Released as version 1" after reload).
- **Fix for faculty communities on the combined browser run (head bcc96d3): the other teacher did not see "Released as version 1" after reloading.** Cause: the review, revise and release forms inside a group did not send the group, so after saving a review the reviewer was sent back to the list of groups instead of the group page, and their reload showed the list, where releases are not shown. Fix in the app: those three forms now carry the group like every other form in a group (`app/communities/group.tsx`), so every action inside a group returns to that group. The group page still checks membership before showing anything. Test unchanged.
- **Observed on fresh local PostgreSQL:** migrate x2 + seed, lint, typecheck, build passed; 276/276 PostgreSQL. Chromium not available here; the browser run is for integration.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at c5ab47c (or this branch head, which only edits this ledger) and rerun Chromium, including tests/faculty-communities.e2e.ts.

### 2026-11-29 cc: careers, research, learning and innovation lab merged
- Fresh-DB run at ba26e1a: migrate x2, seed, lint, typecheck, build passed; node 406/406; Playwright 139 passed, 13 skipped (Chromium at 390 and 1366); transport 2/2; tutor 1/1.
- Merged: codex/careers-learning (de001ff), the coordinator's tested merge of aura-catalog-a and aura-catalog-b at bcc96d3 (careers, research, learning tools, course tutor, credential checks, innovation lab, skill passport, publications, faculty collaboration and communities; includes the in-app confirmations at 866331a), and the faculty communities fix c5ab47c (via 96c90a0).
- My earlier relaxed message checks were dropped: the tests check the real confirmation messages again, which the pages now show after the form leaves.
- tests/campus-operations.test.ts: codex's lab-induction test now has the supervising teacher endorse before the office approves (OP-014); induction checks unchanged.
- No migration already on audit is edited; db/180 unchanged.
- Matrix (498 rows): 245 functionally tested, 146 partial, 88 missing, 6 implemented but unverified, 13 blocked.


## 2026-11-29 — aura-b: administration and AURA platform rows

Base: claude/aura-catalog-b-isn9ws at bcc96d3 (audit 544a8af plus the tested merge of the CI fix, aura-a and aura-b). Migrations 230–239 (220–228 are already used by aura-b's careers and learning rows). Rows claimed by cc (AD-008, AD-014, AD-015, AD-033, AI-002, AI-009, AI-012, AI-013, AI-016, AI-019, AI-020) and Dot's AD-034 are left alone.
Claimed by aura-b: AD-013, AD-027, AD-028, AD-030
Claimed by aura-b: AD-005, AD-016, AD-019, AD-025, AD-026
Claimed by aura-b: AI-010, AI-011, AI-015, AI-017, AI-018, AI-005

### Batch A: fees, finance office, research administration, employers (04253b6)
- **Rows:** AD-013 fee reconciliation (db/230, /finance: office records fees, principal approves, the office imports a fictional fee-system file, flagged lines are applied or excluded with a reason, each student sees only their own status), AD-030 finance office (db/231: invoices with principal approval, payment reference and reconciliation; no money moves; Tested with the qualifier that there is no link to purchase requests because AD-015 procurement is not on this base), AD-027 research administration (read-only over grants, disclosure counts and milestones, each role reading what it already could), AD-028 employer records (db/232: office-only contacts, drives linked to employers, outcome counts per employer).
- **Observed:** fresh local PostgreSQL in CI order at 04253b6: migrate ×2 + seed, lint, typecheck, build passed; 358/358.
- **Not run:** Chromium. tests/finance.e2e.ts, tests/placement-employers.e2e.ts and tests/research-admin.e2e.ts have no `// covers:` and have not run.
Request to integration: test-merge claude/aura-catalog-b-isn9ws at its head and run the Chromium phases including the three e2e files above.

### Batch B and C, on audit b697117 (bd128c4)
- **Merged** audit/nexus-engineering-audit at b697117 into claude/aura-catalog-b-isn9ws (42a334c). Conflicts resolved: lib/operations.ts (kept the lab-induction and endorsement checks and the lab-staff path: lab staff decide only their own lab's requests, never their own, after the same endorsement and induction checks), app/facilities/page.tsx (both sets of readers), app/chrome.tsx (finance, scholarships and procurement destinations), registry, matrix and test-run taken from audit and the aura-b rows re-applied, ledger both kept.
- **AD-030** now links an invoice to an authorized purchase request (db/233): same college, authorized only, vendor and amount must match the chosen proposal, one live invoice per request; the principal sees the request and its authorization reason. Qualifier removed.
- **Batch B (admin operations, db/234–236, db/239):** AD-016 approval rules (principal lends policy, scholarship or purchase decisions, an HOD lends course-plan decisions, for a period; each decision records its rule; expiry, revocation or the approver leaving stops it; a delegate never decides their own or one they routed), AD-019 library-desk and lab-staff duties, AD-025 fictional external catalogue import reviewed by the office, AD-026 lab staff through a bounded duty (no new role), AD-005 name corrections approved by a second office member or the principal (Tested with the qualifier that the shared sign-in account's name is not changed).
- **Batch C (AURA platform, db/237–238):** AI-010 spend limits and provider statement reconciliation, AI-011 retrieval over approved policies, published notices and current course materials, AI-015 deterministic evaluation suite, AI-017 enrollment-letter assistant with a confirmed letter request, AI-018 assignment drafting saved unpublished after confirmation; each Tested with its stated limit (no approved model, billing feed or embedding model). AI-005 Partially implemented (needs approved model).
- **Observed:** fresh local PostgreSQL in CI order at bd128c4: migrate ×2 + seed, lint, typecheck, build passed; 429/429.
- **Matrix (498 rows) against audit b697117:** functionally tested 245 → 253 (AD-013, AD-016, AD-019, AD-025, AD-026, AD-027, AD-028, AD-030); AI-015 and AI-018 Missing → Partially implemented. Totals: 253 tested, 143 partial, 83 missing, 6 unverified, 13 blocked.
- **Not run:** Chromium. New e2e files without `// covers:`: finance, placement-employers, research-admin, name-corrections, approval-rules, lab-library-desk, aura-platform.
Request to integration: test-merge claude/aura-catalog-b-isn9ws at its head into audit/nexus-engineering-audit (it contains b697117) and run the Chromium phases including the e2e files above.

Claimed by Dot (dot/sports, batch 1): SP-001 (eligible team discovery), SP-002 (player-controlled profile), SP-015 (competition eligibility evidence), SP-017 (consented achievements), SP-018 (published season calendar). Migration 170.

Sports batch 1 evidence (local, source a8daa51): SP-001, SP-002, SP-015, SP-017, SP-018. Fresh migrations twice, fictional seed, lint, typecheck, build, all 218 PostgreSQL/unit tests and both focused Chromium journeys passed. Discovery and profile rendered at 390×844 and 1366×768; screenshots in docs/evidence/sports-batch-1. Full unfiltered Chromium still required before any push. No publishing or outside services.

Claimed by Dot (dot/sports, batch 2): SP-008 (knockout tournaments), SP-009 (academic, venue, team and official scheduling conflicts), SP-012 (sports-ground availability), SP-024 (verified bracket progression). Migration 171.

Sports batch 2 (local): SP-008, SP-009, SP-012, SP-024. Fresh focused PostgreSQL 7/7 at the original boundary, and combined Chromium proved the draw rejection, official score, and venue view at 390×844 and 1366×768. The active-staff follow-up blocks official results or participation from non-staff/inactive roles; reran focused PostgreSQL successfully with denial and valid progression. The existing general form clears the two score inputs on a rejected save; re-enter both. Full unfiltered gate still required before this boundary can be published.

Claimed by Dot (dot/sports, batch 3): SP-013 (reserve and return equipment), SP-014 (authorized competition travel), SP-021 (bilateral intercollege result sharing), SP-022 (read-only planning drafts). Migrations 172–173.

Sports batch 3 (local): SP-013, SP-014, SP-021, SP-022. Existing custody protects checkout, travel is office approval only, sharing is single-use opt-in and score-only, and fixture suggestions are read-only. Combined pre-authority-fix run verified fresh migrations twice, seed, lint, typecheck, build, 222 PostgreSQL/unit and 4/4 affected Chromium with evidence at both widths. Focused PostgreSQL after the authority fix passed 10/10. Full fresh gate on the new source is still required. No outside-service-only rows were skipped.
Claimed by dot/clubverse: CL-002, CL-003, CL-004, CL-006, CL-007 and CL-020 (community categories, faculty eligibility, and category-specific templates; batch 1).

Clubverse batch 1 evidence (CL-002/003/004/006/007/020): local production build, lint and typecheck; clean database migrations x2 plus fictional seed; 4/4 focused PostgreSQL and 2/2 Chromium catalog journeys (390x844, 1366x768). Captures: docs/evidence/clubverse-batch1. Full gate not green; not pushed.
Claimed by dot/clubverse: CL-008, CL-009, CL-010, CL-013 and CL-024 (sports, cultural and creative communities, department scope and faculty advisorship; batch 2).

Claimed by dot/clubverse: CL-011, CL-040, CL-045, CL-046 and CL-051 (verified service events, club analytics, volunteer shifts, event outcomes and approved schedules/promotional materials; batch 3).

Claimed by dot/clubverse: CL-012, CL-025, CL-026, CL-027, CL-048 and CL-049 (student leadership, officer terms and succession, governed elections, recognition and founding records; batch 4).

Claimed by dot/clubverse: CL-033, CL-034, CL-036 and CL-050 (budgets, sponsorship review, equipment custody and approved expenditure evidence; batch 5).

Clubverse batch 5 release (CL-033/034/036/050): pushed to `dot/clubverse` as `32b7ec6` on audit `544a8af`. Exact release tree passed fresh migrations twice, fictional seed, lint, typecheck, production build, PostgreSQL 359/359, Chromium 123 passed with 13 optional skips, and tutor 1/1. Equipment fixtures were isolated without changing campus operations code or tests. This does not imply a merge, deployment or institutional use.
Claimed by dot/clubverse: CL-005, CL-016, CL-032 and CL-037 (private manuscript review, temporary teams, projects and scoped club collaboration; batch 6).

Claimed by dot/clubverse: CL-014, CL-015, CL-039, CL-042 and CL-047 (verified staff and alumni circles, achievements, approved archives and meeting minutes; batch 7).

### Clubverse — staged seven-batch implementation, no remote publication

- All 35 assigned Clubverse rows were checked and claimed locally before implementation, in seven independent batches. Migrations 160–166; no new dependency, external messages, payments, or real records. Rebased on audit baseline bc3c56d.
- Focused fictional PostgreSQL evidence: batch 1: 4/4; batch 2: 8/8 including shared Clubverse service tests; batch 3: 1/1; batch 4: 9/9 including shared Clubverse service tests; batch 5: 2/2; batch 6: 2/2; batch 7: 3/3. Counts overlap where existing tests reran; do not add them together. Isolated batch 1 Chromium: 2/2 at 390×844 and 1366×768.
- Later batches' rows are not marked functionally tested until browser evidence passes. Full fresh-database release validation is still required before pushing any batch. The earlier combined run reached both migrations and seed but halted at a React lint finding; Equipment Custody now uses the database clock via its read model. A fresh rerun is pending.
- Staff and alumni use independently attested, expiring office eligibility tied to a verified account, with only Clubverse affiliate membership allowed. Real activation needs the college to designate its authorized staff/graduate record and office verifier; no external directory connector is necessary for the fictional workflow.

### Clubverse exact local evidence on b16ec43 and 10869d0

- Fresh fictional PostgreSQL migrations ×2, seed, lint, typecheck and production build passed on both. All 229 Node/PostgreSQL tests passed in both runs.
- Unfiltered original-config Chromium at b16ec43: 92 passed, 13 skipped, three failed. Existing audit timetable overflow reproduced (336 px at 320 px, also hosted audit CI #244). The legacy Clubverse and resource booking browser tests hit an unscoped selector because two new browser fixtures left a draft visible to the same fictional faculty account.
- Changed only the Clubverse fixture and meeting labels in 10869d0. Exact institution/ID-scoped cleanup in finally removes the draft and its founding invitation. Fresh local regression Chromium: 10/10, including the two legacy flows plus all eight new Clubverse journeys at 390×844 and 1366×768. See screenshots in docs/evidence/clubverse-batch1 and docs/evidence/clubverse-batches-2-7. All 35 assigned rows are functionally tested locally. A fully green unfiltered run is still required on each candidate before any push.
- Nothing pushed, merged or deployed. Shared timetable and main untouched.

Clubverse batch 6 release (CL-005/016/032/037): pushed to `dot/clubverse` as `0f8a1c9` on audit `544a8af`. Exact tree passed fresh migrations twice, fictional seed, lint, typecheck, production build, PostgreSQL 361/361, Chromium 123 passed with 13 optional skips, and tutor 1/1.

Clubverse integration handoff: Batches 1–6 are published to the feature branch; earlier “not pushed” entries describe the specific historical test attempt, not the current publication state. This B7 candidate adds CL-014/015/039/042/047 and is not yet published or accepted. Staff and alumni circles were exercised with fictional institution-verified affiliations. Real activation requires an authorized office owner and independently verified staff or alumni affiliation records; no self-declared affiliation grants access. No deployment or real institutional access is implied.

Clubverse integration compatibility (CL-025): the officer list, direct club reader, and collaboration's existing “current officer opted in” rule now share the same valid-from/until window. Future or expired officer terms that have not been manually revoked do not establish current authority. The collaboration reports only its existing counts; no INV-011 outputs or workflow changed. Existing lead grant-management records remain visible for scheduling and revocation. The focused test exercises future, active and expired fictional terms in all three readers.
## 2026-11-29 — Dot Transport scoped integration

- Claim (explicit follow-up authorization; preserve existing Claude Code work): ID-014 scoped Transport search integration; FC-030 first-period bus-delay excuse policy and assigned-teacher control; TO-011 disruption impact evidence integration. No ownership of unrelated search or attendance functionality.
- ID-014: universal search uses the current-member published route/stop read. It returns readable route/stop labels and links directly to an existing item rendered by the same scoped Transport catalog, without live data, coordinates or driver details.
- FC-030 / TO-011: an assigned teacher records an observed late arrival separately from presence; a published positive delay plus an aboard receipt on exactly that inbound trip and India-local service date can excuse only the first eligible period. Scheduled campus arrival must have been due by class start; a staff-recorded final-stop arrival takes priority over a provisional ETA, and either must be later than class start. A corrected authoritative early arrival changes the effective label, without deleting the original excuse receipt. Either write order reconciles. The original mark and decision history are preserved; the teacher can still count lateness. No external messages, real GPS or paid services.
- Local targeted verification: fresh PostgreSQL, migrations twice, fictional seed, and four targeted tests passed (search, existing private reader, first-period and race-order policy with manual/stale/duplicate/wrong-role/tenant/boarding/date checks). Width-specific browser journeys staged; full release gate pending. No hosting or deployment claim.

## 2026-11-29 — Dot transport package A: QR and telemetry

- Claimed by Dot: TR-006, TR-008, TR-010, TO-005 and TO-009, from audit b697117 and scoped Transport follow-up 0c82c53. Fictional local QR/telemetry and browser evidence only; no hardware or live operation claims.
- QR: current and previous 30-second interval only; proofs carry the exact issuing door device and are invalid once it is revoked, even when a spare display stays active. Existing printed stickers still rotate independently; one rider/trip booking is persisted once. Device/tablet and driver displays refresh the proof through the existing polling readers.
- Telemetry: live-adapter ingestion rejects a position delayed more than two minutes, in addition to invalid, duplicate, implausible and wrong-device/trip packets. The rider feed uses only accepted positions of that active trip, vehicle and transport mode, not stale, quarantined or pre-start rows. No physical sender or outbound service used.

Claimed by dot/transport package B: TR-009 (accessible route geometry), TR-026 (approved emergency information), TO-004 (dated trip crews), TO-012 (assigned, actioned and verified transport incident response), TO-013 (fault, actual service and clearance before operation). Migration slot 137 only. Keep existing maintenance and response records; no real GPS, contact details, or external notifications.

Transport package B candidate (TR-009/026, TO-004/012/013): uses saved route-stop geometry, not live tracking or road directions; office-written instructions are never shown as approved until a different principal publishes. No real numbers or external channels are connected. Trip crew assignment is office-only; crew records are not visible to riders. A current driver and optional distinct current conductor are assigned per dated trip; no shift-optimization or between-trip conflict engine is included. Responder owns the action; the original reporter independently verifies an outcome in the existing case history. Existing fault history is retained, and office and driver starts share the open-fault check; recording an actual service date and clearing text is the office’s responsibility. Browser journeys are prepared at 390 and 1366 px; no release or new institutional permissions assumed.

Package B local verification: combined candidate application source `478b89e` passed fresh PostgreSQL migrations twice, fictional seed and 16/16 scoped tests. The 390 px and 1366 px browser journeys are prepared and have not yet run. These five rows are Implemented, not yet claimed fully Tested or released.

### 2026-11-29 — cc/dot integration of dot/sports, dot/clubverse, dot/transport

- Merged in order on cc/m1: sports d93539b, clubverse 50ffa29, transport fa68d75. Ledger union-resolved; traceability matrix and test-run evidence kept from the base (generated).
- Sports: `app/sports/page.tsx` keeps the AD-033 "Team travel" section (tournament travel of the selected squad, `lib/sports-travel.ts`, `sport_travel`) and Dot's per-fixture "Competition travel" (SP-014, `lib/sports-operations.ts`, `sport_travel_request`). Separate tables, actions and headings.
- Transport gaps stay open: ID-014 (global search still opens the generic Transport page) and FC-030 (bus-delay attendance is advisory only) are recorded as Partial in the registry, not done.
- Coexistence test `tests/sports-travel-coexist.test.ts` (SP-004, SP-014, AD-033): one team gets a coach-selected squad, an approved AD-033 tournament trip and a declined per-fixture trip; cross-module ids, non-coach, non-office and other-college writes are denied, and neither decision moves the other record or the squad.
- Observed locally on the merged tree (fresh database, fictional seed, 2026-11-30 00:40 IST): 169 migrations, replay applied 0; tsc and lint clean; Node/PostgreSQL 458/460. The two failures are clock-dependent and outside the merged code: `tests/cases.test.ts` weekly digest (due only after Monday 08:00 IST) and `tests/aura-agents-leadership.test.ts` AGEX-006 (expects "in N days", got "in 1 day" just after IST midnight). `playwright test --list`: 182 tests in 116 files, all load. Playwright, build and a server were not run.
## aura-a: ID and DH rows not yet functionally tested (2026-11-29, migrations 210-219)
Claimed by aura-a: DH-018, DH-020, DH-021, DH-026, DH-027
Claimed by aura-a (remaining scope only; cc's earlier parts untouched): ID-009 (temporary suspension and reinstatement), ID-010 (per-college retention periods), ID-015 (two-column queue and detail on laptop)
Not taken: ID-007 (blocked by a real dependency), ID-011 logo, ID-012 outside-system reconciliation, ID-013 (adoption and training are human work), ID-016 APK build (needs signing keys).
- Base: claude/aura-catalog-a-8qzyw1 at 8029bcf (origin/audit/nexus-engineering-audit at 544a8af merged in, with the faculty communities fix c5ab47c).
- **Merged base checked:** fresh PostgreSQL at a90b873: migrate x2 + seed, lint, typecheck, build passed; 369/369 PostgreSQL tests. Contains the faculty communities fix c5ab47c on top of origin/audit/nexus-engineering-audit 544a8af.
- **Batch 1 (5 rows), merged at 95f560b.** ID-009 temporary suspension and reinstatement by the office (db/215, lib/scope.ts withholds a suspended person's workspace so open sessions stop at once; worker lifts dated suspensions; tests/suspension.test.ts). ID-010 per-college keep periods within floor and ceiling for the college-keyed record classes (db/216, lib/retention.ts; email-keyed classes keep one period; backups out of scope; tests/retention-periods.test.ts). ID-015 list and selected item side by side from 1100 px on Cases and Service requests, item in `?item=` (lib/queue-detail.ts, app/styles.css; tests/queue-detail.test.ts). DH-020 HOD coordination of linked clubs: faculty coordinator, endorse or return upcoming events with a reason, notes to club leads (db/212; tests/club-departments.test.ts). DH-021 HOD sports oversight: department players per team, fixtures with class and exam clashes, review or concern per fixture, away list by day (db/213, /sports/department; tests/sport-oversight.test.ts). Browser journeys written without covers lines: suspension, queue-detail, department-clubs, sport-oversight.
- **Observed on fresh local PostgreSQL at 95f560b:** migrate x2 + seed, lint, typecheck, build passed; 380/380 PostgreSQL. Chromium not available here.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at 95f560b (or this branch head, which only edits this ledger) and run Chromium, including tests/suspension.e2e.ts, tests/queue-detail.e2e.ts, tests/department-clubs.e2e.ts and tests/sport-oversight.e2e.ts.
- **Batch 2 (3 rows), merged at 86c13c9.** DH-018 department labs at /facilities/labs: the office marks rooms and equipment as a department's labs; the HOD sees taken, waiting and free times for a day or week and requests a lab for one of their sections once, daily or weekly (each date becomes an ordinary facility booking the office decides; clashes refused) (db/210, lib/operations.ts decideOne; tests/department-labs.test.ts). DH-026 "Waiting on other offices" at /department/dependencies: the department's links to other offices with records, still waiting, oldest wait, median and open items (tests/department-dependencies.test.ts). DH-027 "Ask for a department briefing" on the HOD board: every briefing item now links to its own record, no model used (tests/department-briefing.test.ts; tests/aura-catalog-department.test.ts now checks the per-record links). Browser journeys written without covers lines: department-labs, department-dependencies, department-briefing.
- **Merged origin/audit/nexus-engineering-audit at b697117 into this branch (d1f9ab9).** The office booking decision is the shared `decideOne` and now also runs the lab induction check from audit. Registry note for integration: audit's registry carried FC-021..024 twice (old and new rows); this branch keeps one of each. CR-021..030 also appear twice in audit's registry; left as they are (not this lane).
- **Overlap with Dot (checked against origin/dot/sports d93539b and origin/dot/clubverse 50ffa29, neither in audit yet).** Same files: app/sports/page.tsx (DH-021 shows HOD reviews on the sports page; Dot's sports batches 1-3 also edit it), app/clubverse/[id]/page.tsx and lib/club-departments.ts (DH-020 coordinator, endorsements and notes; Dot's Clubverse batches edit the same page), app/facilities/page.tsx (DH-018 link to department labs). A trial merge shows text conflicts in app/sports/page.tsx, app/clubverse/[id]/page.tsx and app/facilities/page.tsx, plus app/timetable/timetable.module.css from dot/sports. No migration number clash (Dot 170-173; this lane 210, 212, 213, 215, 216). The DH work adds HOD-only records and panels and does not change Dot's tables or flows, except `linkClubDepartment` now keeps the link and coordinator when the same department is saved again.
- **Observed on fresh local PostgreSQL at d1f9ab9:** migrate x2 + seed, lint, typecheck, build passed; 424/424 PostgreSQL. Chromium not available here.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at d1f9ab9 (or this branch head, which only edits this ledger) and run Chromium, including tests/department-labs.e2e.ts, tests/department-dependencies.e2e.ts, tests/department-briefing.e2e.ts, tests/suspension.e2e.ts, tests/queue-detail.e2e.ts, tests/department-clubs.e2e.ts and tests/sport-oversight.e2e.ts.
## 2026-11-29 — claude-builder-3: student affairs, leadership and campus operations rows (claims)
Integration branch `claude/project-thread-qroj9z` (the only branch this session may push). Work is built on local branches claude/student-affairs (migrations 190–194), claude/leave (195–197) and claude/operations (198–204) and merged here before each push.
Claimed by claude-builder-3: SA-015 (assessment components beside each internal sitting)
Claimed by claude-builder-3: SA-019 (concept-level evidence from the student's own practice attempts, with limits)
Claimed by claude-builder-3: LE-003 (principal-approved cohort indicators with targets)
Claimed by claude-builder-3: LE-006 (approved budgets and authorized expenditure reports)
Claimed by claude-builder-3: LE-011 (principal-approved improvement plans measured through their actions)
Claimed by claude-builder-3: LE-013 (agreement document and renewal reminders)
Claimed by claude-builder-3: LE-017 (approved accreditation criteria catalogue)
Claimed by claude-builder-3: LE-018 (timetable change scenario)
Claimed by claude-builder-3: LE-020 (leadership briefings and decision-support drafts on the AURA catalog)
Claimed by claude-builder-3: OP-001 (confirmed-use clashes at class publication)
Claimed by claude-builder-3: OP-003 (member equipment requests before custody)
Claimed by claude-builder-3: OP-005 (equipment retirement and disposal)
Claimed by claude-builder-3: OP-006, OP-013, OP-015 (repair assignment, current staff and resolution evidence)
Claimed by claude-builder-3: OP-007 (photo evidence on facility reports)
Claimed by claude-builder-3: OP-009 (room allocation under policy)
Claimed by claude-builder-3: OP-010 (scoped maintenance and closure notices)
Claimed by claude-builder-3: OP-012 (routing requests to the responsible office desk)
Claimed by claude-builder-3: OP-016 (per-record history for more record types)
Claimed by claude-builder-3: OP-017 (resource use with documented provenance)
Not claimed: LE-016 (claimed by dot on dot/transport); OP-011 (its remaining gap is phone or SMS paging, which needs an outside provider).

### 2026-11-29 claude-builder-3 batch 1 (builder A, local branch claude/student-affairs, migrations 190–193)
Details per row: [docs/handoff/claude-builder-3-a.md](handoff/claude-builder-3-a.md).
- **SA-015 → Tested.** CIE components per offering (db/190): a current teacher proposes the set (weights total 100, optional linked published sitting), the course's HOD approves or returns with a reason; approved sets are immutable and revised by new versions; students see only the approved set beside each sitting on /exams.
- **SA-019 → Tested.** Concepts under approved course outcomes, tagged on practice-quiz questions (db/191). Students see per-concept evidence from their own practice attempts with the limits on screen (practice only, not a grade, small samples flagged). Graded work has no per-question marks anywhere, so it is not used.
- **LE-003 → Tested.** Principal-approved, versioned cohort indicator set with targets and definitions (db/192, /indicators); the principal's cohort board shows only approved indicators against target.
- **LE-018 → Tested (fees not modelled: no approved fee source).** Third scenario: move a section's upcoming classes to another room or time, with clashes, seat shortfall and students affected, assumptions stated.
- **OP-017 → Tested.** Resource use per building and month (electricity, water, fuel, waste) with source kind, reference, date and recorder; corrections are new versions (db/193, /sustainability). No supporting PDF: the private file store is tied to assignments.
- Shared files: app/chrome.tsx (two nav entries), app/leadership/boards.tsx (principal cohort section), app/actions/outcomes.ts, app/exams/page.tsx, app/outcomes/page.tsx, app/decisions/page.tsx.
- Fresh-DB run at 905fbf1 (integration branch claude/project-thread-qroj9z): migrate x2, seed, lint, typecheck, build passed; node 365/365 (baseline on audit 2846b07 was 351/351).
- Not run here: Chromium (no browser download in this sandbox). New e2e files tests/cie.e2e.ts, tests/concepts.e2e.ts, tests/indicators.e2e.ts, tests/timetable-scenario.e2e.ts, tests/resource-use.e2e.ts run in GitHub CI on push. The matrix and docs/evidence/test-run.json were not regenerated; the integrator's recorded run will move these rows.

### 2026-11-29 claude-builder-3 batch 2 (builder B, local branch claude/leave, migrations 194–197)
Details per row: [docs/handoff/claude-builder-3-b.md](handoff/claude-builder-3-b.md). Integration branch now includes audit b697117.
- **LE-020 → Tested.** The leadership AURA catalog agents (AGEX-001..007) already prepare briefings and decision-support drafts; tests/leadership-aura.test.ts proves they are deterministic, offered only to the principal (room scenario also to the office), refused for other roles, other colleges and ended memberships, that briefing figures equal the principal's own readers, and that the follow-up draft saves one task only on the owner's confirmation. No app code changed.
- **LE-011 → Tested.** Improvement plans with goals and targets (db/194): office or HOD drafts, the principal approves or returns the exact version; actions link to a goal of an approved plan within its period; each plan and goal is measured through its actions and milestones.
- **LE-017 → Tested.** Accreditation criteria catalogue (db/195): office proposes, principal approves, returns or retires; new evidence must cite an approved current criterion; older free-text evidence shows as "Not yet catalogued" until filed once. The two existing accreditation suites now select an approved criterion; no assertion was removed.
- **LE-013 → Tested.** Private PDF agreement documents (versioned, access-checked download route) and worker-run renewal reminders (db/196): one in-app alert to current office members and the principal at 09:00 college time on the reminder date, idempotent across retries and workers; backfill for agreements approved earlier.
- **LE-006 → Tested.** Budgets per financial year with heads in whole paise (db/197, /budgets): principal approves or returns; principal-authorized purchase requests are charged as commitments and the office records spending with a reference (voided with a reason, never edited); report per head of allocated, committed, spent and remaining with the source records; principal and office see all heads, an HOD only their departments'. Out of scope (needs a real finance system): payments, bank reconciliation, ledger postings.
- Shared files: lib/automation.ts (reminder handler, `partnership` inbox kind), lib/preferences.ts, app/settings, app/experience/inbox.tsx, app/automation, app/chrome.tsx (/budgets). db/196 recreates `automation_rule_workflow_check` and `account_preference_muted_kinds_check` from the current lists; a later migration that recreates either must keep 'partnerships' and 'partnership'.
- Fresh-DB run at 936572a (claude/project-thread-qroj9z = audit b697117 + batches 1 and 2): migrate x2, seed, lint, typecheck, build passed; node 434/434.
- Not run here: Chromium. New e2e files tests/improvement-plans.e2e.ts, tests/accreditation-criteria.e2e.ts, tests/partnership-documents.e2e.ts, tests/budgets.e2e.ts (390, 1366, 1920) run in GitHub CI.

### 2026-11-29 claude-builder-3 batch 3 (builder C, local branch claude/operations, migrations 198, 199, 260–263) and fixes
Details per row: [docs/handoff/claude-builder-3-c.md](handoff/claude-builder-3-c.md). Migrations 200–203 were renumbered to 260–263 before push because audit b697117 now uses 200–205.
- **OP-001 → Tested.** Real gap fixed: class publication and time or room moves refused only confirmed club event bookings, not approved room and lab bookings. Both now count as confirmed use (lib/academic-day.ts), and booking decisions take the same per-room lock. tests/room-confirmed-use.test.ts.
- **OP-006, OP-010 → Tested.** Verified against existing suites; notes dropped.
- **OP-007, OP-015 → Tested.** Photo evidence (JPEG/PNG recognised by magic bytes; SVG and others refused) on repair and safety reports, and resolution evidence (photo or PDF) from the owner that the reporter opens before confirming or reopening (db/198). Access-checked download route with nosniff, no-store and a sandbox policy.
- **OP-003 → Tested.** Member equipment requests (a student's named teacher endorses first), office decision without overlaps, hand-over opens the custody loan, return records condition (db/199).
- **OP-005 → Tested.** Equipment lifecycle: in service, under repair, retired, disposed (principal approves disposal), with reasons and history; retired or disposed items cannot be lent, reserved or moved (db/260).
- **OP-009 → Tested.** Room type and seats; requests state attendance; the office approves into a room that meets the policy (type, seats, free of classes, bookings and events), enforced on the server (db/261).
- **OP-012, OP-013 → Tested.** Examinations, accounts, library and transport desks staffed by current office staff, kind-to-desk routing with fallback to the general office, desk owners must be current desk members (db/262).
- **OP-016 → Tested.** One access-checked per-record history reader over audit metadata (lib/record-history.ts, index db/263) on room and lab bookings, loans, equipment requests, equipment items and service requests, beside the existing case history and the office audit viewer. Library holds, notices and classes still rely on the audit viewer.
- **GitHub CI 46294578000 (1e5be53):** 122 browser tests passed, 2 failed: tests/resource-use.e2e.ts and tests/timetable-scenario.e2e.ts used exact label matches on selects wrapped by their label, whose accessible name includes the chosen option. Fixed by selecting those dropdowns by role (also in budgets, room-allocation and service-desks e2e) in 06f7736.
- **Two existing tests were wrong for part of the week** (seen at Monday 00:07 IST): tests/cases.test.ts expected a weekly digest before the Monday 08:00 boundary, and tests/aura-agents-leadership.test.ts did not accept "in 1 day". Both now hold at every hour; no assertion was dropped.
- Not built: OP-011 phone or SMS paging (needs an outside provider). The service requests page still shows a request's internal reference ID (pre-existing).
- Fresh-DB run at 0bf6a45 (audit b697117 + batches 1–3 + fixes): migrate x2, seed, lint, typecheck, build passed; node 452/452.

## 2026-11-29 — aura-b: open-row lane on audit b697117
- **Registry fix:** audit b697117's registry held 14 duplicate rows (CR-021–030, FC-021–024: an older Proposed or Designed copy beside the tested one), so the matrix counted 498 rows. The older copies are removed, keeping the most advanced row (for FC-021, the one that also covers shared opportunities). The matrix is back to 484 rows: 253 functionally tested, 142 partial, 70 missing, 6 unverified, 13 blocked. No status was raised.
- **Open rows:** only SL-004 and SL-005 are missing or unverified with no claim; every other missing row is claimed (Dot: transport, clubverse, sports; aura-a: DH-026, DH-027; claude-builder-3: LE-006, LE-020, OP-017; codex: none open). SL-004 goes to aura-a, SL-005 here. Migration 290.
Claimed by aura-b: SL-005
- **Not taken, needs an outside service:** AGCM-003, PL-001, PL-002, AI-005 (approved AI model); AI-010 (provider billing feed); AD-002, AD-023 (email provider); AD-005 (changing the shared sign-in account's name needs an auth admin capability that is not installed).
- **SL-005 done (Tested):** migration 290 (service_activity, service_contribution); lib/volunteering.ts; /volunteering for students, teachers and the office; "Verified volunteering" on the student profile. tests/volunteering.test.ts (`// covers: SL-005`) passes on a fresh database. tests/volunteering.e2e.ts is written but not run here (no Chromium).
- **Observed run:** fresh database, migrate twice, seed, lint, typecheck, build, node tests: 430 test cases, 430 passing after taking claude-builder-3's 0bf6a45 (two clock-only tests that failed between Monday 00:00 and 08:00 IST; same change as on claude/project-thread-qroj9z, so it merges cleanly). Matrix: 484 rows, 254 functionally tested, 142 partial, 69 missing, 6 unverified, 13 blocked.
Request to integration: merge claude/aura-catalog-b-isn9ws at its head and run the Chromium phases including tests/volunteering.e2e.ts.

### 2026-11-30 cc: aura-catalog-b office and AURA platform rows merged (9c7cfd3)
- Fresh-DB run at 247c341: migrate x2, seed, lint, typecheck, build passed; node 429/429; Playwright 148 passed, 13 skipped (Chromium 390 and 1366); transport 2/2; tutor 1/1.
- Registry: duplicate rows removed for CR-021..030, FC-021 and FC-024 (each ID keeps its one real row); 484 unique IDs.
- Included 0bf6a45 (weekly digest and "in 1 day" tests correct at every hour). Browser tests made independent of other tests' data: the knowledge assistant creates its own approved policy; the phone correction and lab equipment checks no longer match a second form or the duplicate phone/laptop card.
- Matrix (484 rows): 253 functionally tested, 142 partial, 70 missing, 6 implemented but unverified, 13 blocked.
## aura-a: ID and DH rows not yet functionally tested (2026-11-29, migrations 210-219)
Claimed by aura-a: DH-018, DH-020, DH-021, DH-026, DH-027
Claimed by aura-a (remaining scope only; cc's earlier parts untouched): ID-009 (temporary suspension and reinstatement), ID-010 (per-college retention periods), ID-015 (two-column queue and detail on laptop)
Not taken: ID-007 (blocked by a real dependency), ID-011 logo, ID-012 outside-system reconciliation, ID-013 (adoption and training are human work), ID-016 APK build (needs signing keys).
- Base: claude/aura-catalog-a-8qzyw1 at 8029bcf (origin/audit/nexus-engineering-audit at 544a8af merged in, with the faculty communities fix c5ab47c).
- **Merged base checked:** fresh PostgreSQL at a90b873: migrate x2 + seed, lint, typecheck, build passed; 369/369 PostgreSQL tests. Contains the faculty communities fix c5ab47c on top of origin/audit/nexus-engineering-audit 544a8af.
- **Batch 1 (5 rows), merged at 95f560b.** ID-009 temporary suspension and reinstatement by the office (db/215, lib/scope.ts withholds a suspended person's workspace so open sessions stop at once; worker lifts dated suspensions; tests/suspension.test.ts). ID-010 per-college keep periods within floor and ceiling for the college-keyed record classes (db/216, lib/retention.ts; email-keyed classes keep one period; backups out of scope; tests/retention-periods.test.ts). ID-015 list and selected item side by side from 1100 px on Cases and Service requests, item in `?item=` (lib/queue-detail.ts, app/styles.css; tests/queue-detail.test.ts). DH-020 HOD coordination of linked clubs: faculty coordinator, endorse or return upcoming events with a reason, notes to club leads (db/212; tests/club-departments.test.ts). DH-021 HOD sports oversight: department players per team, fixtures with class and exam clashes, review or concern per fixture, away list by day (db/213, /sports/department; tests/sport-oversight.test.ts). Browser journeys written without covers lines: suspension, queue-detail, department-clubs, sport-oversight.
- **Observed on fresh local PostgreSQL at 95f560b:** migrate x2 + seed, lint, typecheck, build passed; 380/380 PostgreSQL. Chromium not available here.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at 95f560b (or this branch head, which only edits this ledger) and run Chromium, including tests/suspension.e2e.ts, tests/queue-detail.e2e.ts, tests/department-clubs.e2e.ts and tests/sport-oversight.e2e.ts.
- **Batch 2 (3 rows), merged at 86c13c9.** DH-018 department labs at /facilities/labs: the office marks rooms and equipment as a department's labs; the HOD sees taken, waiting and free times for a day or week and requests a lab for one of their sections once, daily or weekly (each date becomes an ordinary facility booking the office decides; clashes refused) (db/210, lib/operations.ts decideOne; tests/department-labs.test.ts). DH-026 "Waiting on other offices" at /department/dependencies: the department's links to other offices with records, still waiting, oldest wait, median and open items (tests/department-dependencies.test.ts). DH-027 "Ask for a department briefing" on the HOD board: every briefing item now links to its own record, no model used (tests/department-briefing.test.ts; tests/aura-catalog-department.test.ts now checks the per-record links). Browser journeys written without covers lines: department-labs, department-dependencies, department-briefing.
- **Merged origin/audit/nexus-engineering-audit at b697117 into this branch (d1f9ab9).** The office booking decision is the shared `decideOne` and now also runs the lab induction check from audit. Registry note for integration: audit's registry carried FC-021..024 twice (old and new rows); this branch keeps one of each. CR-021..030 also appear twice in audit's registry; left as they are (not this lane).
- **Overlap with Dot (checked against origin/dot/sports d93539b and origin/dot/clubverse 50ffa29, neither in audit yet).** Same files: app/sports/page.tsx (DH-021 shows HOD reviews on the sports page; Dot's sports batches 1-3 also edit it), app/clubverse/[id]/page.tsx and lib/club-departments.ts (DH-020 coordinator, endorsements and notes; Dot's Clubverse batches edit the same page), app/facilities/page.tsx (DH-018 link to department labs). A trial merge shows text conflicts in app/sports/page.tsx, app/clubverse/[id]/page.tsx and app/facilities/page.tsx, plus app/timetable/timetable.module.css from dot/sports. No migration number clash (Dot 170-173; this lane 210, 212, 213, 215, 216). The DH work adds HOD-only records and panels and does not change Dot's tables or flows, except `linkClubDepartment` now keeps the link and coordinator when the same department is saved again.
- **Observed on fresh local PostgreSQL at d1f9ab9:** migrate x2 + seed, lint, typecheck, build passed; 424/424 PostgreSQL. Chromium not available here.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at d1f9ab9 (or this branch head, which only edits this ledger) and run Chromium, including tests/department-labs.e2e.ts, tests/department-dependencies.e2e.ts, tests/department-briefing.e2e.ts, tests/suspension.e2e.ts, tests/queue-detail.e2e.ts, tests/department-clubs.e2e.ts and tests/sport-oversight.e2e.ts.

## aura-a: unclaimed missing or unverified rows (2026-11-29, migrations 270-289)
Claimed by aura-a: AI-015 (deterministic evaluation harness; real model cost needs an approved model), AI-018
- Checked against origin/audit/nexus-engineering-audit b697117: 79 rows are Missing or Implemented but unverified with no claim line. Of these, already built on branches not yet merged into audit, so not taken: CL-002..016, 020, 024..027, 032..034, 036, 037, 039, 040, 042, 045, 048..051 (origin/dot/clubverse 50ffa29), SP-002, 013, 014, 022, 024 (origin/dot/sports d93539b), TR-009, TR-026, TO-013 (origin/dot/transport), AD-013, AD-027, AD-030, LE-006, LE-020, OP-017 (other open branches). Dot's lanes, not taken: AD-034, LE-016, SL-006 and the remaining TR and TO rows (transport), SL-004 and SL-005 (Clubverse categories). Needs an outside service: AD-013 and AD-030 real fee reconciliation, AI-015 real model cost.
- **AI-018 and AI-015 merged at 5698c66.** AI-018 "Assignment drafting" (/aura/agents/assignment-drafting, faculty only, lib/aura/catalog/faculty-workflow.ts): an editable assignment draft for a section the teacher teaches, cited from the course plan, outcomes, materials and bank questions, saved unpublished through createAssignment only after confirmation, with authority checked again at confirmation; no model (tests/faculty-workflow-assistant.test.ts). AI-015 deterministic evaluation harness (lib/aura/evaluation.ts, admin only, writes nothing) over groundedness, prompt injection, tool selection, failure recovery and per-run model word budgets; runtime fixes it exposed: a failing or undeclared reader now stops the run as "failed" with a plain reason, a recorded failed call and an `aura.agent_failed` audit entry, and model words are stored per run (db/280; tests/aura-evaluation.test.ts). Real model groundedness and cost need an approved model; no admin screen. Browser journey written without covers line: faculty-workflow-assistant.
- **Two clock-dependent tests fixed in the tests (their checks were wrong, not the app):** tests/cases.test.ts expected a weekly digest before Monday 08:00 college time, when lib/automation.ts delivers none by design; it now checks that nothing is written in that window. tests/aura-agents-leadership.test.ts (AGEX-006) accepted only "in N days", but between 00:00 India time and 00:00 UTC a deadline built from the UTC date is 1 day away in college time; it now accepts "day" or "days".
- **Observed on fresh local PostgreSQL at 5698c66:** migrate x2 + seed, lint, typecheck, build passed; 434/434 PostgreSQL (run at about 01:20 India time, inside the window where both old checks failed). Chromium not available here.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at 5698c66 (or this branch head, which only edits this ledger) and run Chromium, including tests/faculty-workflow-assistant.e2e.ts.
- **Combined with claude/aura-catalog-b-isn9ws at 8b0fa16 (merge d8cda0a; a merge, not a rebase, because this branch is already pushed and is never force-pushed).** The catalog runtime has one run path with both safety layers: prepareAgentRun checks role and membership, then planRun applies declared tools only, the tool limit, failure recording (tool_failed, tool_limit, undeclared_tool, agent_failed with an `aura.agent_failed` audit entry), the per-run model word budget, malformed, uncited and oversized refusals, aura-b's spend reservation and settlement for priced models, sentence grounding for agents that ask for it, and evaluation fixtures; evaluateAgentRun goes through the same planRun. Duplicate work: both branches built AI-018 with the same ID and key (assignment-drafting) and both built an AI-015 suite. Kept aura-b's AI-018 agent and removed this branch's duplicate and its tests; kept aura-b's suite at lib/aura/evaluation.ts and moved this branch's runtime checks to lib/aura/catalog-evaluation.ts (tests/aura-evaluation.test.ts, import path only changed). Booking decisions keep the shared decideOne plus aura-b's lab-desk path. Both branches fixed the same two clock-dependent tests; aura-b's versions are kept.
- **Observed on fresh local PostgreSQL at d8cda0a:** migrate x2 + seed, lint, typecheck, build passed; 455/455 PostgreSQL. Chromium not available here.
- Request to integration: test-merge claude/aura-catalog-a-8qzyw1 at d8cda0a (or this branch head, which only edits this ledger) and run Chromium.

### 2026-11-30 cc: department-head, ID, operations, volunteering, AURA AI-018/AI-015 and Dot's sports, Clubverse and transport merged
- Fresh-DB run at 2190f21: migrate x2, seed, lint, typecheck, build passed; node 532/532; Playwright 188 passed, 16 skipped (Chromium 390 and 1366); transport fixture tests 4/4 (boarding, driver, design-v2, route comparison, with the fictional local test settings); tutor 1/1.
- Merged: claude/aura-catalog-a 306ce66 and 92350eb (AI-018/AI-015 combined with aura-b so both safety paths stay), claude/project-thread 1865efd, claude/aura-catalog-b 8b0fa16 (SL-005), dot/sports d93539b, dot/clubverse 50ffa29, dot/transport fa68d75.
- Integration decisions: one booking decision step shared by the office, lab staff (AD-026) and department labs (DH-018), with room assignment (OP-009) office-only and a test that lab staff cannot move a booking; AD-033 team travel, Dot's per-fixture travel (SP-014) and trial squad selection (SP-004) coexist (tests/sports-travel-coexist.test.ts); cases, Clubverse and sports pages keep both sides.
- First browser run fixes: the suspension check now uses a page that resolves the workspace (no leak: the home page shows "No workspace yet"); the lab-induction test fills the new required group size; budgets refill the form after a refusal; ambiguous labels, the Next.js route announcer counted as an alert, an unbound outputPath, and a grant-award reload race.
- Known gaps: ID-014 search lands on route and stop anchors but the browser landing is not re-run; FC-030 bus-delay attendance stays advisory; forms clear all fields after a refusal (React form-action reset), a usability gap; TR-011 has no passing linked test in this run (its iPhone WebKit e2e runs in its own fixture).
- Matrix (484 rows): 276 functionally tested, 159 partial, 30 missing, 5 implemented but unverified, 1 tested claim without linked evidence (TR-011), 13 blocked.
### 2026-11-29 claude-builder-3: GitHub browser runs after 1865efd
- Commits after 1865efd: 96d61d7 (renewal reminder label no longer contains "Ends"; app/partnerships/page.tsx and its test), 80a910d (five browser-test fixes, including the pre-existing office-export sign-in limit), b07237b (budgets and equipment-requests tests), 8391ad1 (resource-use test waits for the saved correction).
- Run 46299279758 (b07237b): 152 passed, 1 failed (resource-use, fixed in 8391ad1). Run 46300467207 (8391ad1): 151 passed, 2 failed, both in tests this batch did not touch and that passed in the run before: tests/automation.e2e.ts (reload right after "Mark read" can show the item unread) and tests/ventures.e2e.ts (timed out on a slow 10.7-minute run). Every browser test has now passed in at least one run on unchanged code.
- Form note for later: React form actions clear an ActionForm's fields after every submission, including a refused one, so people re-enter everything after an error (tests/budgets.e2e.ts now does). Not changed here because app/forms.tsx is shared.

## 2026-11-30 — aura-b: refused forms keep typed values
- **Fix:** app/forms.tsx (ActionForm, used by every workflow form) dispatched through `<form action>`, so React reset all fields after each action, including a refused one. It now dispatches from onSubmit inside a transition (the submit button's value is kept) and resets the form only after a submission that was not refused, as before.
- **Test:** tests/form-refusal.e2e.ts submits an AI spending statement with a wrong first line and checks the refusal shows and all five fields keep their values. Not run here (no Chromium).
- **Observed run** at c24f83a (audit dc056df + SL-005 + this fix): fresh database, migrate twice, seed, lint, typecheck, build, node 431/431.
Request to integration: merge claude/aura-catalog-b-isn9ws at its head and run the Chromium phases, including tests/form-refusal.e2e.ts and tests/volunteering.e2e.ts.

### 2026-11-30 cc: project-thread browser fixes (to e368b84) and the form-refusal fix (6b6e369) merged
- Fresh-DB run at d5cf885: migrate x2, seed, lint, typecheck, build passed; node 532/532; Playwright 189 passed, 16 skipped (Chromium 390 and 1366); transport fixture tests 4/4; tutor 1/1.
- The first run had one failure, tests/ventures.e2e.ts timing out while waiting for the disclosure's "File for review" form; it passed alone on the same data and the full rerun above is clean. Recorded as a timing flake to watch.
- Where project-thread and integration had both fixed the same six browser tests, the builder's versions were taken (they match its relabelled renewal reminder field).
- Forms now keep what someone typed when the server refuses it (shared form component), closing the usability gap recorded in the previous entry.
- Matrix (484 rows): 276 functionally tested, 159 partial, 30 missing, 5 implemented but unverified, 1 tested claim without linked evidence (TR-011), 13 blocked. No row moved: these commits fix tests and form behaviour, not rows.
### Reproduced locally on audit `9f6ddf7`

- Request to integration: **High — unrestricted push destination.** `app/actions/push.ts:7–16`, `lib/push.ts:38–46,59–74`. A signed-in member can persist any HTTPS destination and the service later attempts delivery when it wakes that member. Require approved push-provider origins both at subscription and delivery, reject redirects, and cap send time and retry volume. `tests/security-review-privacy.test.ts` confirms that a fictional unapproved host is accepted into storage. No outgoing request was made.

- Request to integration: **High — switched-off department stays visible in assignments.** `lib/assignments.ts:8–22,34–44`, `lib/scope.ts:24–31`. An already-enrolled viewer continues to read a published assignment after the department is switched off. The read and write roster guards omit the department state. Confirm the switch semantics for academic access, then apply a current offering-department check to assignment, submission and attachment paths. The local regression confirms that the student still receives the fictional assignment after the office switch.

- Request to integration: **High — queued staff phone notification survives role revocation.** `app/api/push/route.ts:8–11`, `lib/push.ts:79–92`, `lib/transport/sos.ts:55–60`. The push reader requires any active membership in the recipient tenant. Someone retaining a student or faculty grant can still receive a queued office-only notification after the office grant ends. Store an explicit authorization scope with queued messages, recheck it before consumption, and invalidate existing role-bound messages that cannot be reconciled. A local test verifies that a queued fictional office receipt is returned after the office grant is ended.

- Request to Dot: **High, rider location disclosure.** `lib/transport/student-timeline.ts:21–25,33–37`, `lib/transport/eta.ts:43`, `app/api/transport/timeline/route.ts:4–7`. A single consenting rider's rounded phone coordinates are returned as the map position to other eligible riders. Rounding does not make an individual position aggregate. Server-side backup estimation should expose only coarse route state and omit the coordinate, source timestamp and derived fields precise enough to reconstruct the individual fix. Keep fallback disabled for live pilot until verified.

- Request to Dot: **High, QR revocation and replay.** `lib/transport/boarding.ts:18–21,57–66,88–103`, `db/061_transport_boarding.sql:14–29`. The signed display code lasts the entire active trip. Verifying that any display remains active allows a code from a revoked display to keep recording first-time check-ins. Add a signed display identifier and short expiry, verify its current binding and revocation, and retain per-trip/per-rider uniqueness. A photographed static sticker remains reusable by another eligible rider while the bus is near their stop. Treat it as a vehicle identifier requiring conductor confirmation when verified presence matters. Review existing check-in language accordingly.

- Request to Dot: **High, SOS endpoint writes remain unbounded.** `lib/transport/sos.ts:23–41,50–62`. A 60-second notification debounce coalesces messages but every repeat locks the whole trip, rewrites the signal and appends an audit event. Rapid repeats can contend with trip and position operations. Acknowledge repeats without new writes inside a short per-rider/per-trip window, keep the first alert immediate, and preserve a documented repeat and escalation path for genuine emergencies. Use a stable debounce window so repeats do not postpone the next notification indefinitely.

- Request to cc/pilot-access: **Medium — revoked classmate profile remains readable.** `lib/student-life.ts:71–82`, `lib/institution.ts:57–61`. The profile read checks the viewer's active role and shared roster, but a management role revocation can leave the subject roster in place. Require active subject student membership and a current shared roster in a switched-on department before rendering classmate or faculty-shared details. The local regression receives the revoked student's fictional profile.

- Request to cc/pilot-access: **Medium — group roster retains a former student's name and account ID.** `lib/student-life.ts:13–23,45–55`. The caller must be enrolled, but the members aggregation reads inactive members. Filter active student membership and the current offering roster in both the projection and capacity calculation. Keep the privacy preference filter. The local regression sees the former member in the result.

- Request to cc/pilot-access: **Medium — development mail logs contain recipient and one-time code.** `lib/email/index.ts:8–20`, `lib/auth.ts:38–39`. The console adapter is limited to loopback or fictional pilot mode, but the logged subject still carries the sign-in code and includes the recipient address. Remove both values from process logs. Keep the restricted test mailbox for automated fixtures and enforce short retention for its contents. The regression captures one fictional send without sending email or printing the token.

- Request to integration: **Medium — department-shared bank content can be copied into another department's assessment.** `lib/question-bank.ts:64–71`, `app/actions/planning.ts:69–70`. Finding a readable bank question and teaching the target offering are two separate checks. They omit the rule that a department-shared question stays in that department. Validate each selected shared question against the destination offering's department inside the write transaction. The regression uses two current teaching assignments and a fictional question owned by another faculty member.

- Request to Dot: **Medium, rider samples missing from scheduled retention.** `db/068_transport_scheduled_maintenance.sql:9–17`, `lib/transport/rider-backup.ts:25–38`. The worker deletes original bus observations beyond 168 hours and the latest-position FK cascades. It never sweeps rider-phone samples from abandoned active trips. Add a short sample TTL, include those rows in the scheduled cleanup and permit a rider to withdraw consent independently of an active trip or current cohort. The existing integration request to configure and monitor the scheduler is still necessary for actual deletion timing and backlog recovery.

The transport denials are in `tests/security-review-transport.test.ts`.

### Additional transport risks requiring verification

- Request to Dot: **Medium, perimeter throttling and device lifetime.** `app/api/transport/osmand/route.ts:6–37`, `lib/transport/telemetry.ts:19–31,77–91`, `db/057_transport_telemetry.sql:1–17`, `db/061_transport_boarding.sql:3–20`. Authenticated telemetry is capped at 16 fixes per device per minute. Well-formed invalid credentials reach database transactions without a pre-database limit. Apply endpoint-level throttling before verification with an infrastructure-trusted source key and rejection budget. SDK, stock and display credentials use random 256-bit secrets with digest storage and explicit revocation. Add bounded lifetimes and rotation because old credentials otherwise persist across trips. Current telemetry ordering, uniqueness and the active-trip binding reject stale or duplicate fixes. Exclude credentials, payloads and GPS query parameters from infrastructure logs.

- Request to Dot: **Medium, driver authentication boundary.** `app/api/transport/boarding/route.ts:22–32`, `lib/transport/driver-disruptions.ts:21–27,37–45`. The display bearer used for polling also resolves the assigned driver's identity for state-changing reports. The stationary check and current driver membership protect trip scope. Require a separate short-lived driver grant or authenticated driver session for the write and record the credential or authenticated subject used. Keep the mounted display credential read-only.

- Request to Dot: **Medium, department role must match the rider.** `lib/active-departments.ts:15–21` and its student-read callers in `lib/transport/catalog.ts:125`, `lib/transport/student-timeline.ts:24–30`, `lib/transport/trips.ts:77–79`, `lib/transport/disruptions.ts:163–165`, `lib/transport/incident-responses.ts:78–80`. The shared SQL accepts a different active role or a roster whose matching membership ended. Transport writes already enforce the role-specific student department through `lib/transport/catalog.ts:25–35`. Use a transport-specific student entitlement for reads, start-trip snapshots and notification audience selection. Ensure backup and SOS writes continue enforcing the student's current active ride after a rider is released.

Production rate limits and log retention still require verification at the deployed proxy.

### 2026-11-30 cc: codex pre-pilot security regressions: privacy suite merged with two fixes; transport suite waits for Dot
- Merged from codex/prepilot-security-v1: tests/security-review-privacy.test.ts and the findings in docs/evidence/prepilot-security-review-20261128. These tests assert the secure behaviour.
- Fixed in the app (cc):
  - lib/push.ts: a notice whose link names a role is delivered only while that role is still held.
  - lib/question-bank.ts: a department's shared bank questions go only into that department's courses.
- Request to Dot (transport, security, high). tests/security-review-transport.test.ts, on codex/prepilot-security-v1, fails on the current code in three places. On Krishna's decision it is not on audit until fixed; please fix in lib/transport and land the test file with the fix:
  1. the rider timeline returns another rider's phone coordinates;
  2. repeated SOS updates write one audit event per submission (4, expected 1);
  3. scheduled transport retention leaves expired rider phone fixes.

## Helper tr (cc/rows-tr, 2026-11-30)
- Claimed by cc (helper tr): FC-030 (teacher or office accepts a covered bus delay as excused late or excused absence; counted like an approved exception)
- Claimed by cc (helper tr): ID-014 (browser test of route and stop search landing on the exact Transport anchor)
- Claimed by cc (helper tr): TR-011 (Chromium 390 test of the pickup ETA from the fictional fixture)
- Done (helper tr): FC-030 Tested (node; browser test written). db/340_bus_delay_decision.sql, lib/bus-delay-decisions.ts, small additive calls in lib/bus-delay.ts (shared covered-students query), lib/attendance-exceptions.ts and lib/department.ts (accepted absences counted like approved exceptions), app/timetable/page.tsx and actions.ts (accept or withdraw per student, teacher and office). Tests run: bus-delay-decisions 1/1, bus-delay 1/1, bus-delay-excuse 2/2, attendance-exceptions 1/1, attendance-reporting 2/2. tests/bus-delay-decisions.e2e.ts (390, 1366) written, not run here.
- Done (helper tr): ID-014 browser test of route and stop search landing on the exact `:target` anchor at 390 and 1366 (tests/search.e2e.ts, gated on NEXUS_TRANSPORT_LOCAL_TEST). Not run here. search 3/3 and search-transport 1/1 node tests pass.
- Done (helper tr): TR-011 Chromium 390 pickup ETA browser test (tests/transport-pickup-eta.e2e.ts, gated on NEXUS_TRANSPORT_LOCAL_TEST); no change to lib/transport or app/transport was needed. Not run here. transport-eta 3/3 node tests pass.
- All three new browser files load in `npx playwright test --list` (210 tests in 141 files). Playwright and the build were not run by this helper.

### 2026-11-30 cc (helper ad): AD and AI partial rows
Claimed by cc (helper ad): AD-015 (budget check against the approved department budget at authorization)
Claimed by cc (helper ad): AI-019 (Ask AURA answers stored as runs with their cited policy versions)
Claimed by cc (helper ad): AI-020 (one recorded retry of a failed chat request)
- **Done:** AD-015 Tested (budget check at authorization; no orders or payments, by scope). AI-019 Tested. AI-020 Tested.
- **Decisions:** AD-015 checks the chosen proposal against the largest remaining head (the department's or college-wide) of the approved budget for the current financial year, less the department's authorized purchases not yet charged; above it is refused; with no approved budget for the year the authorization is allowed and recorded as outside a budget (db/310). Shortcut noted in lib/procurement.ts: other departments' uncharged authorizations are not subtracted from college-wide heads. Ask AURA runs are not audited (the run row is the record, as for AURA chat requests); a chat retry is audited (aura.request_retried). Ask AURA records a run on each GET with a question, so a page reload records another run.
- **Tests run here (node, real PostgreSQL):** approval-rules, ask-aura, ask-aura-runs, aura-authority, aura-orchestration, aura-platform, aura-registry-limits, aura-request-retry, aura-runtime, budgets, procurement-budget, procurement: 50/50 passed. aura-retry, aura-agents-administration-services, department-dependencies, finance-invoices: 12/12 passed. Typecheck and eslint on changed files clean. Not run here (shared port 3000): build and Playwright, including the new tests/procurement-budget.e2e.ts and tests/aura-chat-retry.e2e.ts and the edited tests/aura-platform.e2e.ts (its cleanup now removes Ask AURA citations of its test policy); `playwright test --list` loads 207 tests.
- **Skipped:** AD-002 and AD-023 (email provider), AD-005 (changing the sign-in account's name is an identity decision, not a gap to close here), AD-014 (income or category criteria need sensitive student data not held; disbursement is money), AD-020 (fee review keeping its own workflow is a design choice), AD-034 (transport, Dot), AI-005, AI-015, AI-017, AI-018 (approved model), AI-010 (provider billing feed), AI-011 (embedding model), AI-013 (hosted worker).

### 2026-11-30 cc (helper sl): student-life rows
Claimed by cc (helper sl): SL-007 (office directory with service channels)
Claimed by cc (helper sl): SL-013 (skills and verified club achievements in the portfolio)
Claimed by cc (helper sl): SL-014 (students request a mentor; the office or the mentor decides)
Claimed by cc (helper sl): SL-016 (student representatives recorded by the office with a reason)
Claimed by cc (helper sl): SL-017 (campus-wide and club discussions; students report posts for moderation)
Claimed by cc (helper sl): SL-004 (academic societies discovery on the existing academic club category)
- **Done (registry Tested):** SL-007 (db/300, office directory with requirements and channels on /policies), SL-013 (db/301, verified club achievements and skills linked to included records in the portfolio), SL-014 (db/302, mentor requests decided by the office or the named mentor), SL-016 (db/303, representatives on /cases representation), SL-017 (db/304, campus and club discussions at /discussions, student reports resolved by the post's moderator, including course posts), SL-004 (no migration; academic societies on /groups through CLUBVERSE readers and its join step).
- **Observed on local PostgreSQL (port 55461, migrate + seed with NEXUS_DEMO_SEED=1):** full node suite 541/541; typecheck and `eslint .` clean. New tests: office-directory 1/1, portfolio-club-skills 1/1, mentorship-requests 2/2, student-representatives 1/1, community-discussions 3/3, academic-societies 1/1.
- **Not run here:** Playwright (shared port 3000) and the build. tests/student-life-rows.e2e.ts (3 tests, 390 and 1366 screenshots) loads in `playwright test --list`; the integrator should run it with tests/discussions.e2e.ts, tests/meetings-portfolio.e2e.ts, tests/mentor-discovery.e2e.ts, tests/policies-cases.e2e.ts and tests/plain-language.e2e.ts.
- **Shared files edited (small, additive):** app/policies/page.tsx, app/cases/page.tsx (one component line), app/groups/page.tsx, app/mentoring/page.tsx, app/profile/page.tsx, app/courses/[id]/discussion/page.tsx, lib/student-life.ts (setPortfolioItem now async and locks the student membership).
- **Skipped:** none of the six; no row here needed an outside service.

### 2026-11-30 cc (helper ag): AURA catalog data gaps
Claimed by cc (helper ag): AGST-005 (office records course credits and prerequisites; course discovery uses them)
Claimed by cc (helper ag): AGST-015 (saved portfolio order, proposed by the agent and set from the profile)
Claimed by cc (helper ag): AGFT-002 (question difficulty recorded in the bank and used to pick questions)
Claimed by cc (helper ag): AGFT-005 (practice-quiz questions linked to question-bank topics; results read by topic)
Claimed by cc (helper ag): AGFT-010 (reference lists on research projects; faculty reader for research openings)
Claimed by cc (helper ag): AGST-011 (join a team or send a mentor request from project discovery after confirmation)
- **Rows done (cc helper ag, branch cc/rows-ag, migrations 320–324):** AGST-005 Tested (credits and prerequisites recorded by the office; seats not tracked), AGST-015 Tested, AGFT-002 Tested (new questions need an approved AI model), AGFT-005 Tested, AGFT-010 Tested (written synthesis needs an approved AI model), AGST-011 Tested. Agent versions bumped: AGST-011, AGST-015, AGFT-002, AGFT-005, AGFT-010 to 2.
- **Observed run (local PostgreSQL, fresh migrate and seed):** typecheck and eslint on changed files clean; full node suite `tests/*.test.ts` 545/545 passed, including new tests aura-course-credits (2), aura-portfolio-order (2), aura-question-difficulty (2), aura-quiz-topics (2), aura-research-references (3), aura-project-requests (2). `playwright test --list` loads all 211 tests.
- **Not run here:** Playwright and build (shared port 3000). New browser tests for the integrator: tests/course-credits.e2e.ts, tests/portfolio-order.e2e.ts, tests/question-difficulty.e2e.ts, tests/quiz-topics.e2e.ts, tests/research-references.e2e.ts, tests/aura-project-requests.e2e.ts. Until they pass, the matrix will list these rows as Tested claims without linked evidence.
- **Shared files touched (small, additive):** app/actions/planning.ts (question-save passes difficulty), app/catalog/page.tsx, app/profile/page.tsx, app/growth/page.tsx, quiz page. Existing tests changed only where output changed on purpose: aura-catalog-student-learning (credits text), aura-catalog-student-campus (versions, new first section), aura-catalog-faculty (difficulty in titles, openings tool).

### 2026-11-30 cc (helper hd): department and faculty agent gaps
Claimed by cc (helper hd): AGHD-002 (office-set teaching-hour limit per teacher, load compared against it)
Claimed by cc (helper hd): AGHD-005 (HOD reads counts and age of student sign-up approvals decided by the department's teachers)
Claimed by cc (helper hd): AGHD-006 (HOD reads research team membership, names and roles only)
Claimed by cc (helper hd): AGFT-007 (teacher sends a class-change request to the office after confirmation; the office decides)
Claimed by cc (helper hd): AGHD-003 (deterministic alternative slots for clashing draft classes; the office still publishes)
- **Done:** AGHD-002 Tested; AGHD-005 Tested; AGHD-006 Tested; AGFT-007 Tested (class times only; rooms, invigilation and meetings not covered); AGHD-003 Tested (per-class deterministic alternatives; no whole-week conflict-free solver, the office still publishes). Migrations 330 (teaching_hour_limit) and 331 (class_change_request).
- **Observed runs** on a fresh local database (migrate, seed, migrate again): typecheck and lint on changed files clean; node 79/79 across the 23 affected files (academic day, department, research teams, timetable planning and scenario, lab batches, AURA catalog department, faculty and campus, new tests/aura-department-gaps, tests/class-change-requests, tests/teaching-limits), AURA platform set 48/48, final rerun 57/57.
- **Not run here:** Playwright and the build (shared port). tests/class-changes.e2e.ts (office decides a request and records a limit at 390, 1366 and 1920) loads in `playwright test --list`.
- **Skipped:** none of the five. AGHD-003 was built because the alternatives are deterministic; a whole-timetable optimizer was not.
- **Shared file edited:** app/timetable/page.tsx (two additive lines rendering the new office sections); lib/department.ts workload query gained two columns.

### 2026-11-30 cc: row-builder batch (sl, ad, ag, hd, tr) and the privacy security fixes merged
- Fresh-DB run at f878261: migrate x2, seed, lint, typecheck, build passed; node 567/567; Playwright 203 passed, 19 skipped (Chromium 390 and 1366); transport fixture tests 10/10 (boarding, driver, design-v2, route comparison, pickup ETA, search anchors); tutor 1/1.
- Rows built: SL-004, SL-007, SL-013, SL-014, SL-016, SL-017; AD-015 budget check, AI-019, AI-020; AGST-005, AGST-011, AGST-015, AGFT-002, AGFT-005, AGFT-010; AGHD-002, AGHD-003, AGHD-005, AGHD-006, AGFT-007; FC-030 (teacher- or office-accepted bus-delay excuse counted like an approved exception; nothing applied automatically), ID-014 search anchor browser test, TR-011 Chromium pickup ETA test.
- Security: codex privacy regressions merged with the two fixes (role-scoped push delivery; shared bank questions stay in their department). The transport security suite stays off audit until Dot's fix (see the earlier request to Dot).
- Integration fix: club achievements (SL-013) now take part in the saved portfolio order (AGST-015); before, an included club achievement made every reorder fail.
- First run had one failure (class-change test matched a hidden phone/laptop duplicate); fixed and the full rerun above is clean.
- Matrix (484 rows): 290 functionally tested, 148 partial, 28 missing (Dot's claimed transport rows), 5 implemented but unverified, 13 blocked; no tested claim without linked evidence.

## Dot transport defensive corrections

- Claimed by dot/sec-transport: defensive-only TR-008/TR-010 (rider timeline and short-lived phone fallback), TR-025 (SOS incident audit), TO-005 (location retention), 460–469 reserved. Prior feature-lane ownership is unchanged. No external services or institutional records.

Claimed by codex: FC-004 (faculty class-time proposals with office review through the existing atomic class move).
- Rechecked audit d0c81e0 and Claude/Dot ownership. Earlier timetable display work exists; the proposal path was explicitly skipped. Other faculty partials owned by cc/aura remain with their owners. FC-029 stays partial pending an approved model. Unpublished proposal migration is 440 in the revised allocation.

- FC-004 moved to Functionally tested (local) on source `ccbd6a3`, audit `d0c81e0`, migration **440**. Current teachers propose; office approval atomically updates the existing class and proposal through `changeClass`; office can decline. Current tenant, active department, role and roster are rechecked. Fresh migrations twice, fictional seed, lint, typecheck, production build passed. PostgreSQL summary 533 passed; production Chromium 190 passed/16 configured skips; dev-only synthetic transport 2 passed; fixture tutor 1 passed. Fresh screenshots at 390 px and 1366 × 768 and negative/rollback evidence are in `docs/evidence/faculty-proposals-20261130/README.md`. Stale pending proposals need office decline before replacement. Other faculty rows already claimed by Claude/Dot or requiring approved external models remain partial. Previous 320 and prior-baseline results were superseded before publication.

Request to integration: test-merge codex/partial-faculty at bf111741523fe4027f9cf4eb935aaa4f117291ca (FC-004, migration 440, complete fresh-database gate passed with fictional records).

### 2026-11-30 cc: transport security fix (dot/sec-transport 920b8ed) and FC-004 (codex/partial-faculty 393d24a) merged
- Fresh-DB run at b512e93: migrate x2, seed, lint, typecheck, build passed; node 572/572 including all four tests in tests/security-review-transport.test.ts; Playwright 204 passed, 19 skipped; transport fixture tests 10/10; tutor 1/1.
- Security: the three transport findings are fixed by Dot (another rider's phone coordinates withheld from the timeline, one audit event per SOS rather than per update, expired rider phone fixes purged by retention). The transport security suite is now on audit; all pre-pilot security regressions pass.
- FC-004: codex's faculty timetable change proposals with office review and atomic publication.
- Request to codex and cc (consolidation): FC-004 class_change_proposal (db/440) and AGFT-007 class_change_request (db/331) both let a teacher ask the office to move a class, with two office queues. Both check the class revision, so they cannot both apply, but one workflow should remain. Decision needed on which to keep; the other's queue should then be retired with a new migration (applied migrations stay unchanged).
- Matrix (484 rows): 291 functionally tested, 147 partial, 28 missing, 5 implemented but unverified, 13 blocked.
### 2026-11-30 claude (rows-ai-ad): AD, AI, AGCM and OP partial rows (branch claude/rows-ai-ad, migrations 560–569)
Claimed by claude (rows-ai-ad): AD-020 (fee review moved onto the shared transition, ownership and audit rules)
Claimed by claude (rows-ai-ad): AD-015 (the office records the purchase order it issued for the authorized proposal and the goods' receipt)
- **Done:** AD-015 → Tested. db/560: after the principal authorizes, the office records the purchase order it issued (its order reference, unique per college, and the date, not before the authorization or in the future); the requester or the office records the goods' receipt (date not before the order, with a note). The request shows the order, the receipt and, for the office and principal, the state of the finance invoice that bills it (AD-030). Audit: procurement_request.ordered, procurement_request.received. NEXUS sends nothing to vendors and moves no money.
- **Done:** AD-020 → Tested. lib/workflow-rules.ts holds the shared rules: the actor's current role is checked under a share lock inside the step's transaction, a second person checks where a workflow needs one, and each step leaves one metadata-only audit event. The case engine (ten kinds) now uses them, and fee review moved onto them: submit and approve run in one transaction each, an ended role stops a step, the office cannot approve its own submission, and each step is audited (fee_review.submitted, fee_review.approved) and listed on the review. The review rows stay append-only (db/016), so they are not locked. Purchase orders use the same rules.
- **Skipped (needs an outside service, an approved model or real data, or claimed):** AD-002, AD-023 (email provider); AD-005 (approved college-record names are shown only on student records; showing them on every roster is a cross-cutting change across many pages, not built here); AD-014 (income or category criteria need sensitive student data not held); AD-034 (claimed by Dot on dot/transport); OP-011 (phone or SMS paging needs a provider); AI-005, AGCM-003, AI-017, AI-018 (approved model); AI-010 (provider billing feed); AI-011 (embedding model); AI-012 (model planning needs a model); AI-013 (hosted worker); AI-015 (real model quality needs a model).
- **Observed run (fresh local PostgreSQL, fictional data):** migrate twice, seed (NEXUS_DEMO_SEED=1), lint, typecheck and build passed; full node suite 571/571, including the new tests/workflow-rules.test.ts (3) and tests/procurement-orders.test.ts (1). `playwright test --list` loads 223 tests in 152 files.
- **Not run here:** Chromium. This cloud computer cannot download Playwright's browser, so the new tests/procurement-orders.e2e.ts (390 and 1366) and the extended tests/fee-review-record.e2e.ts (runs only with NEXUS_FEES_PREVIEW=true) were not run. The integrator should run them before recording the matrix; until then AD-015 shows as a Tested claim without linked evidence.
### 2026-11-30 claude (rows-pl-id): personal learning and identity rows
Branch claude/rows-pl-id from audit e948d8e; migrations 580–589 only.
Claimed by claude (rows-pl-id): PL-003 (negation check on key points; teacher reads answers to inspect reasoning gaps)
Claimed by claude (rows-pl-id): PL-004 (study plan downloadable as a calendar file)
Claimed by claude (rows-pl-id): PL-007 (edit and remove a card, rename a deck)
Claimed by claude (rows-pl-id): PL-008 (evidence: attempt and review explanations already built)
Claimed by claude (rows-pl-id): PL-014 (evidence: private reflections, selected entries shared with the current mentor)
Claimed by claude (rows-pl-id): ID-011 (college logo and locale set by the office)
Claimed by claude (rows-pl-id): ID-012 (source of each import recorded; office reconciles an outside system's list against NEXUS records)
Claimed by claude (rows-pl-id): ID-013 (adoption decisions per area with an owner; staff training sessions and attendance)
Claimed by claude (rows-pl-id): ID-014 (evidence: run the route and stop anchor browser test in the recorded run)
Claimed by claude (rows-pl-id): ID-015 (44 px touch targets and visible keyboard focus checked in the layout sweep)
Not taken: PL-001, PL-002 (need an approved AI model); PL-005, PL-010, PL-016 (each needs the prior prototype evaluated, and the prototype answered 401, see docs/EXPERIENCE_2_REFERENCE.md); PL-006 (Codex, correction pending on codex/personal-learning-v1); ID-007 (blocked); ID-010 (backups need a hosted deployment); ID-016 (APK needs signing keys and an Android build; WebKit is not available here).
- **Done (rows-pl-id):** PL-003 Tested (a key-point phrase with a negation in the three words before it no longer counts; paraphrases still need the teacher's listed phrases). PL-004 Tested (study plan downloads as an iCalendar file; download again after changes, no live sync). PL-007 Tested (edit a card keeping its review box, remove a card, rename or merge a deck; db/583). PL-008, PL-014 Tested on existing evidence: their acceptance was already met and the scope notes moved to the evidence column. ID-014 Tested on the integrator's transport fixture run at f878261. ID-012 Tested (import previews record the outside source and who authorized it; office reconciliation of an outside student list, read and report only; db/580). ID-013 Tested (adoption decisions per area with an owner who confirms, versioned; staff training sessions and attendance; staff help requests; rollout counts on Pilot health; db/581–582).
- **Released, not built:** ID-011 (a logo alone does not close it; a per-college locale needs date styles moved off the 79 pages that hard-code en-IN, plus Kannada interface text) and ID-015 (44 px and visible-focus checks need a browser run, and Chromium cannot be downloaded in this environment).
- **Observed run (fresh local PostgreSQL at the branch head):** migrate twice (second applied nothing), fictional seed, lint, typecheck and build passed; node suite tests/*.test.ts 579/579 with the .env.local values exported (tests/transport-parked.test.ts needs them exported; it does not load the env file itself). A second node run on the same database without a reset fails 6 AURA campus/community tests on leftover rows from the first run; a fresh database passes.
- **Not run here:** Playwright (Chromium is not installed and its download is disabled in this environment). Browser tests for the integrator: tests/learning-revise.e2e.ts (PL-004, PL-007), tests/import-reconciliation.e2e.ts (ID-012), tests/adoption.e2e.ts (ID-013), and the changed tests/pilot-access.e2e.ts and tests/student-import.e2e.ts (two new required source fields). `playwright test --list` loads 227 tests. Until they run, the matrix shows PL-004, PL-007, ID-012 and ID-013 as Tested claims without linked evidence.
- **Shared files touched:** lib/roster-import.ts (preview functions take a required source), app/actions/onboarding.ts, app/admin/roster-import/page.tsx, lib/pilot-health.ts (new `adoption` counts; `setup` unchanged), app/admin/pilot-health/page.tsx, app/work/page.tsx (one link to /adoption for staff).
### 2026-11-30 claude (rows-agents-sl): AGST, AGFT, AGHD, SL and LE open rows
Branch claude/project-thread-6g7n5z from audit e948d8e; migrations 570–579.
Claimed by claude (rows-agents-sl): AGST-005 (seats per section tracked; course discovery shows seats left)
Claimed by claude (rows-agents-sl): AGHD-003 (whole-week conflict-free placement of the clashing draft classes, checked together)
Claimed by claude (rows-agents-sl): AGST-004 (teacher-released question-bank questions used as practice in exam preparation)
Claimed by claude (rows-agents-sl): AGFT-007 (room changes and meeting moves proposed alongside class times)
Claimed by claude (rows-agents-sl): SL-002 (sports specialization visible from sports participation)
Claimed by claude (rows-agents-sl): SL-003 (cultural productions with rehearsals and participation sign-up)
Claimed by claude (rows-agents-sl): SL-010 (locale setting for dates, times and numbers)
Claimed by claude (rows-agents-sl): SL-011 (notification delivery history and per-channel subscriptions)
Not claimed, needs an outside service: AGST-002, AGST-003, AGFT-001, AGFT-002, AGFT-003, AGFT-010 (approved AI model); AGST-010 (marks, income, category and residence need college data NEXUS does not hold); LE-018 (approved fee source).
Not claimed, Dot's transport lane: SL-006, LE-016 (claimed by dot), AGST-013.
- **Done (registry Tested), 8 rows:**
  - AGST-005: db/577 seat_limit per offering; the office records seats on /catalog; catalog and course discovery show seats left against the current student roster and rank sections with seats first (agent v2).
  - AGHD-003: lib/timetable-planning.ts draftWeekPlan chooses one free time per clashing draft together, so no two moved classes share a section, batch, teacher or room; places as many as fit when not all do; read-only, the office still publishes (agent v2, new tool draft_week_plan).
  - AGST-004: lib/quizzes.ts myTopicPractice reads the student's own latest answers to published practice questions linked to topics; exam preparation revises topics answered wrong first and lists practice by topic (agent v2). Question banks stay with teachers on purpose, so exam questions are not exposed.
  - AGFT-007: db/579; class-change requests can ask for another approved room as well as a time (office approval runs the existing move and room checks); invigilation swap or reschedule requests decided by the exam cell (exam_duty_request, lib/exams.ts changeSitting with a shared sittingClash helper); meetings have a recorded length and the organizer can move an upcoming meeting, participants told in the app (meeting-moved-notify, new mutable kind "meeting"); agent v2.
  - SL-002: lib/sport-specialization.ts and app/sports/specialization.tsx; the student's own sport and position with matching teams, eligibility and trial state (no migration).
  - SL-003: db/570 cultural productions with rehearsals and cast or crew parts recorded by officers of "Cultural and creative" clubs; students in the club's audience request a part; another officer accepts or declines with a reason (/clubverse/productions).
  - SL-010: db/574 locale (English India, UK, US, Kannada India) changes date and number formats across server-rendered pages through lib/locale-format.ts; interests editable from Settings. Words on screen stay English; driver console, rupee client widgets and messages sent to others keep their own formats.
  - SL-011: db/575 per-channel subscriptions (in-app kinds and phone kinds bus and transport) and a recorded phone delivery state per push message; /notifications shows the member's own in-app and phone delivery history. Email and SMS are not sent for notifications.
- **Skipped:** AGST-002, AGST-003, AGFT-001, AGFT-002, AGFT-003, AGFT-010 (approved AI model); AGST-010 (marks, income, category and residence data not held); LE-018 (approved fee source); SL-006, LE-016, AGST-013 (Dot's transport lane).
- **Observed run** at the final commit on a fresh local PostgreSQL (port 55575): migrate x2, seed, lint, typecheck, build passed; node `tests/*.test.ts` 585/585. `playwright test --list` loads 227 tests in 156 files.
- **Not run here:** Chromium (this environment blocks the Playwright browser download), the transport fixture phase and the tutor config. New or changed browser files for the integrator: tests/offering-seats.e2e.ts, tests/sport-specialization.e2e.ts, tests/cultural-productions.e2e.ts, tests/preference-locale.e2e.ts, tests/notification-delivery.e2e.ts, tests/class-changes.e2e.ts, tests/letters-preferences.e2e.ts. docs/evidence/test-run.json and the matrix were not regenerated here, so these rows show as partial until the integrator records a full run.
- **Shared files touched:** lib/scope.ts (reads the viewer's locale per request), lib/automation.ts (inbox query shared with delivery history; meeting-moved handler), lib/preferences.ts, lib/push.ts, lib/exams.ts, lib/catalog.ts, lib/quizzes.ts, app/settings/page.tsx, app/timetable/page.tsx, app/meetings/page.tsx, app/actions/planning.ts, app/experience/inbox.tsx, app/styles.css and about 80 pages where "en-IN" became the viewer's locale (default output unchanged). db/579 redefines account_preference_muted_kinds_check to add "meeting"; another branch changing that constraint would conflict.
- **Existing tests changed on purpose:** aura-catalog-student-learning (seats text, new practice tool), aura-catalog-department and aura-department-gaps (new plan tool), aura-catalog-faculty (duty tool, meeting length), letters-preferences (new preference fields; mute moved to /notifications).

### 2026-11-30 cc (consolidate): one office queue for class moves (branch cc/consolidate, migration 600)
- Decision: keep AGFT-007 class_change_request as the single office queue; retire FC-004 class_change_proposal. Reason: its office flow is the more complete one: one decide service that locks the office's membership, requires a reason to decline, and approves through changeClass move and move-room in the same transaction (revision, clash, booking and seat checks; a refused approval leaves the request waiting); it covers time, approved room or both; it has a dedicated office section with phone cards and a laptop table; and its tests cover the agent confirmation, stale, clash, room and seat refusals, audit, and browser runs at 390, 1366 and 1920. FC-004 kept its strengths (inactive department and ended roster refusals, audit-failure rollback), which still pass on the kept table.
- db/600 copies every class_change_proposal row into class_change_request with the same id, status, reasons, decider and timestamps, refuses to run if a row cannot be copied unchanged, and revokes INSERT and UPDATE on the retired table from nexus_app (the table is not dropped). Checked on a local database with fictional pending, approved and rejected proposals: all three copied with no differences, and an app insert is refused.
- lib/class-proposals.ts now writes the class-page proposal to class_change_request (same-day times only) and declines through decideClassChange; changeClass's proposal path approves the same row. The office's approve and decline forms on the class page are removed; the office decides in Class-change requests on /timetable.
- Observed: migrate x2 and seed passed; node tests/*.test.ts 607/607; typecheck and lint passed; playwright --list loads 234 tests in 161 files. Not run here: Playwright and the build (port 3000 in use). Browser files for the integrator: tests/class-proposals.e2e.ts (office now decides in the single queue), tests/class-changes.e2e.ts.

### 2026-11-30 cc: rows-ai-ad 3f5728f, rows-pl-id b1fa441, project-thread-6g7n5z 3b79c8e and the single class-change queue merged
- Fresh-DB run at c91e9db: migrate x2, seed, lint, typecheck, build passed; node 607/607; Playwright 215 passed, 19 skipped (Chromium 390 and 1366; first browser run for these builders' tests); transport fixture tests 10/10; tutor 1/1.
- SL-010 (date and number format setting, about 94 page files): no regression in the existing suite, including the plain-language and layout sweeps; kept in the merge.
- Class-change queues (decision left to cc and the coordinator): AGFT-007's class_change_request kept as the single office queue (wider office flow: time and room moves, refusal tests, three-size browser test); FC-004 teacher proposals now create entries in it; db/600 copies every class_change_proposal row unchanged and revokes the app's INSERT and UPDATE on the old table (kept, not dropped; db/331 and db/440 unchanged). Gap: the office's "Record decision" has no confirmation step, which FC-004's approve button had.
- First-browser-run fixes: adoption owner confirmation and cultural production request and decision now show their confirmation on the page after the form leaves (DoneNotice, ?done=); ambiguous lookups in learning-revise, notification-delivery and cultural-productions; equipment-requests, sport-specialization and finance wait for a save before reloading.
- Matrix (484 rows): 309 functionally tested, 129 partial, 28 missing (Dot's claimed transport rows), 5 implemented but unverified, 13 blocked.

### 2026-11-30 claude (rows-cl): Clubverse partial rows (branch claude/project-thread-p6n8iu, migrations 590–599)
Branch from audit 7f693ef. All 35 open CL rows (CL-002..016, 020, 024..027, 032..034, 036, 037, 039, 040, 042, 045..051) were already built by Dot (db/160–166, batches 1–7, merged at 50ffa29) and every linked test passed in the recorded run c91e9db. They showed as partial only because their registry status carried a qualifier ("Tested (fixture …)"). No dot/cl-* branch exists; no new commits for these rows on dot/clubverse since 50ffa29.
Claimed by claude (rows-cl): CL-002, CL-003, CL-004, CL-005, CL-006, CL-007, CL-008, CL-009, CL-010, CL-011, CL-012, CL-013, CL-014, CL-015, CL-016, CL-020, CL-024, CL-025, CL-026, CL-027, CL-032, CL-033, CL-034, CL-036, CL-037, CL-039, CL-040, CL-042, CL-045, CL-046, CL-047, CL-048, CL-049, CL-050, CL-051 (verify each acceptance outcome against code and tests; close gaps).
- **Verified, no change (28 rows):** CL-002, 004, 005, 006, 007, 008, 009, 010, 011, 012, 013, 014, 015, 020, 024, 032, 033, 036, 037, 040, 042, 045, 046, 047, 048, 049, 050, 051 — each outcome is enforced server-side and asserted by its `// covers:` test. Scope notes moved from the status to the evidence column. CL-006 is the enterprise community type; venture incubation itself remains CR-023. CL-014/015 use office-attested, expiring staff and alumni affiliations; real activation still needs the college's designated verifier and records.
- **Gaps closed (7 rows):**
  - CL-003: a community in the "Faculty and staff" category without the faculty-club template could be approved for students. Now the server, the proposal form and db/590 (CHECK category faculty ⇒ audience faculty) all limit it to faculty. Test: tests/clubverse.test.ts; browser: tests/club-catalog.e2e.ts (category alone shows "Membership is limited to faculty.").
  - CL-034: sponsorship proposals had no outreach step to hold back. db/591 adds the sponsor's name and the exact message (required for sponsorship, not editable by the app after submission) and an officer's "sent" record, allowed only after the office approves (database CHECK too); declined or pending proposals refuse it, budgets have none, the office cannot record it, and it is recorded once. NEXUS sends nothing. Audit: club.sponsor_outreach_recorded. Test: tests/club-finance-equipment.test.ts; browser: tests/clubverse-operations.e2e.ts (pending message shows "Do not contact the sponsor…", no send button).
  - CL-016: archiving was untested and impossible after a temporary team expired. lib/club-projects.ts now lets the origin manager archive an ended team once (partner club refused); the page shows "Ended, read-only" vs "Archived"; duties and participants stay listed. Test: tests/club-projects.test.ts.
  - CL-025: succession was not exercised. Test now shows a submitted handover grants nothing and only office approval moves the lead role.
  - CL-026: test now refuses an election while the policy disallows elections.
  - CL-027: test now asserts the reviewing office account, founding lead and approval time on the governance record.
  - CL-039: only the project evidence path was tested. Test now covers the event path (refused on registration alone and before completion, accepted after verified attendance at a completed event), a duplicate claim, and a decline that cannot be re-decided.
- **Skipped:** none for an outside service.
- **Observed run** at a9dad78 on a fresh local PostgreSQL 16 (port 55590): migrate twice (second applied nothing), fictional seed, lint, typecheck and production build passed; node `tests/*.test.ts` 607/607. `playwright test --list` loads 234 tests in 161 files.
- **Not run here:** Chromium (the Playwright browser download fails in this environment). Changed browser files for the integrator: tests/club-catalog.e2e.ts (CL-003) and tests/clubverse-operations.e2e.ts (CL-034 sponsor fields; the sponsorship form now needs a sponsor name and message). docs/evidence/test-run.json and the matrix were not regenerated; record a full run before the matrix moves these 35 rows to functionally tested.
### 2026-11-30 cc (helper guide): in-app guide and first sign-in walkthrough (branch cc/guide, migration 610)
Claimed by cc (helper guide): ID-017 (in-app guide: first sign-in walkthrough per role, Help page per role, saved per member)
- New registry row ID-017 in Identity, delivery and trust (no existing row fit: ID-013 covers office adoption records, ID-015 layouts). Status: Tested (browser test written, not yet run; the NEXUS Driver bus-phone app does not show the tour).
- Built: db/610 guide_walkthrough (institution, account, role, outcome finished, skipped or turned off); lib/guide.ts walkthroughDue and saveWalkthrough (Zod, transaction, the member's active membership locked FOR SHARE, upsert, metadata-only audit guide.walkthrough_*); app/experience/walkthrough.tsx (modal bottom sheet reusing workspace-sheet, Tab wraps inside, Escape skips, Back/Next/Skip/Done and Don't show again, outlines the step's section of Today); app/page.tsx opens it when due or with ?tour=1; app/help/page.tsx with the current role's guide, a replay button and other roles' guides (office: every role; department head: teacher and student; principal: department head, teacher and student; transport office: driver; teacher: student); Help is the last menu entry for every role (app/chrome.tsx); words in lib/guide-content.ts, repeated in docs/USER_GUIDE.md.
- Decision: "Don't show again" turns the tour off for every role of that member in the institution; Skip and Done hide it for the current role only.
- Decision (existing browser tests): the demo seed gives every demo persona a turned-off row in both fictional colleges, so the modal never covers pages that existing tests drive; fresh accounts still get it, and tests/guide.e2e.ts creates fresh ones. Accounts created inside other tests (for example the joined student in pilot-access) do see it on Today; those tests only assert visibility there.
- Gap (driver): the NEXUS Driver console (app/driver, transport lane) is a separate client app that cannot host the tour without editing Dot's files. Drivers get the tour on the NEXUS web Today page and the bus-phone how-to (bind phone, PIN, pre-trip check, reports, SOS, end trip, leave or swap) on Help.
- Observed at this commit on a fresh local PostgreSQL (port 55467): migrate x2 and seed passed; node tests/guide.test.ts 4/4; full node suite tests/*.test.ts 611/611; typecheck and lint passed; `playwright test --list` loads 236 tests in 162 files. Not run here: Playwright and the build (port 3000 in use). New browser file for the integrator: tests/guide.e2e.ts (screenshots to docs/evidence/guide-2026-11-30).
### 2026-11-30 claude (rows-sp-cr): open SP and CR rows
Branch claude/project-thread-to5ai5 from audit 7f693ef; migrations 610–619 only. Dot (dot/sports) and Codex (codex/careers-learning, codex/mentors-research) have no unmerged commits for these rows.
Claimed by claude (rows-sp-cr): SP-001, SP-002, SP-008, SP-009, SP-012, SP-013, SP-014, SP-015, SP-017, SP-018, SP-021, SP-022, SP-024
Claimed by claude (rows-sp-cr): CR-003, CR-004, CR-007, CR-008, CR-009, CR-010, CR-011, CR-012, CR-013, CR-014, CR-015, CR-020, CR-028, CR-029, CR-030, CR-033
- **Built (registry Tested), 15 rows:**
  - SP-002 (db/614, lib/sport-profiles.ts): players choose the audience (team-mates and coach, or the college), whether their position shows and which verified results appear; readers get only those choices.
  - SP-008 (db/610): any 2 to 32 entrants, optional office seeds, standard seeded draw with byes that advance without a match.
  - SP-009, SP-012: published exams now count as player, official and venue conflicts and as busy venue time (only start and end shown).
  - SP-013: equipment requests and approvals refuse a window overlapping a held reservation, a confirmed campus booking or an out-of-service item.
  - SP-014 (db/615 sport_trip_vehicle): the office approves travel only by assigning an active college vehicle with enough seats and no overlapping approved sports trip; coach and squad see it. Reads transport_vehicle; writes no transport table.
  - SP-021 (db/612): office-verified external opponents not on NEXUS (contact role only); unverified ones cannot be scheduled or drafted.
  - SP-022: read-only knockout draw preview and team training-plan draft, beside the league fixture draft.
  - SP-024 (db/611): per-knockout tie-break rule; the assigned official records the decisive tie-break score; only that winner advances.
  - CR-003, CR-009: side-by-side comparison of 2 or 3 visible listings with eligibility, funding terms, materials, deadline and official source.
  - CR-010, CR-015 (db/617): office-required materials per listing, copied into the private checklist, required before submission; each requirement shown met or missing with its fix.
  - CR-011: evidenced-versus-missing skill summary. CR-012 (db/618, lib/career-skill-map.ts): office skill map to courses, research openings and listings.
  - CR-013 (db/618, lib/resume-review.ts): a current mentor reviews one saved résumé revision; the student reads the comment.
  - CR-033 (db/619, lib/graduate-outcomes.ts): verified employment, higher studies and own-venture outcomes per graduating year with definitions; principal sees totals only.
- **Already met, scope note moved to the evidence column (14 rows):** SP-001, SP-015, SP-017, SP-018, CR-004, CR-007, CR-008, CR-014, CR-020 (Codex's induction check, lib/lab-induction.ts), CR-028, CR-029, CR-030; the registry text for CR-014 and CR-020 was stale.
- **Skipped:** none. Not built on purpose: a live NPTEL/SWAYAM feed (outside service), tie-break replays (need a second fixture).
- **Observed run at 5648c65 on a fresh local PostgreSQL (port 55620):** migrate x2 (second applied nothing), fictional seed, typecheck, lint, build passed; node tests/*.test.ts 619/619. `playwright test --list` loads 239 tests in 164 files.
- **Not run here:** Chromium (download blocked in this environment). New browser files for the integrator: tests/sports-competitions.e2e.ts, tests/sports-people-ops.e2e.ts, tests/career-readiness.e2e.ts; changed: tests/sports.e2e.ts (vehicle on approval, new profile checkbox label), tests/sport-specialization.e2e.ts (same label). Matrix and test-run.json not regenerated, so these rows show as Tested claims without linked evidence until the integrator records a full run.
- **Shared files touched:** lib/sports.ts, lib/sports-operations.ts, app/actions/sports.ts, app/sports/page.tsx, app/sports/operations.tsx, app/sports/specialization.tsx, lib/opportunities.ts, lib/careers.ts, lib/application-materials.ts, lib/career-pathways.ts, app/actions/careers.ts, app/careers/*, app/opportunities/page.tsx, app/mentoring/page.tsx (one line). Existing tests adapted (one setup line each, no assertion loosened): sports.test.ts, sports-operations.test.ts, sports-travel-coexist.test.ts.
- **Cross-lane gap:** club equipment bookings write resource_booking without checking sports kit reservations (sports now checks the other direction).

### 2026-11-30 cc: Clubverse p6n8iu 8f95a8f, cc/guide 4ca16ae (in-app guide, ID-017) and sports/careers to5ai5 0a1b2fa merged
- Fresh-DB run at 1ba1b98: migrate x2, seed, lint, typecheck, build passed; node 623/623; Playwright 222 passed, 19 skipped (Chromium 390 and 1366); transport fixture tests 10/10; tutor 1/1.
- In-app guide (ID-017): per-role first sign-in walkthrough with Don't show again, Help in the menu and /help pages; seeded demo accounts have it turned off. Fix: the closed tour stayed visible because `.stack` overrode the closed dialog's display; the tour now displays only while open and starts on Next.
- Real bug fixed: the sports external-opponent field was named `institution`, colliding with the hidden workspace field, so the workspace id was saved and shown as the opponent college; renamed to `opponent_college`.
- Test fixes: exact matches for "My sport" and "Position or event" (each also matched a "Show my ..." checkbox). career-readiness timed out once in the first run and passed in every rerun; watched, not changed.
- Matrix (485 rows): 373 functionally tested, 66 partial, 28 missing (Dot's claimed transport rows), 5 implemented but unverified, 13 blocked.
### 2026-11-30 Dot: scoped rider evidence reconciliation (transport only)
Claimed by Dot for evidence reconciliation only: TR-002, TR-004, TR-005, TR-007, TR-009. Existing Dot feature ownership and migration assignments are unchanged. These are already implemented on audit; do not duplicate product code. The office-issued route pass differs from a simulated trip badge and from the short-lived QR boarding proof. TR-006 retains its WebKit/device limitation and TR-008 retains its physical live-telemetry limitation. Fresh CI is required before publication.
### Transport operations evidence verification (dot/tr-4)
- Existing Dot ownership verified before work: TO-004, TO-007, TO-008 and TO-010. Reconcile recorded fresh-database and browser evidence for the implemented crew, capacity and counts; add a scoped regression for audit records from pass issue and revocation (TO-008). No schema, application, or integration-branch changes.
- Existing exact application source c91e9db, recorded in docs/evidence/test-run.json: transport-safety-office.e2e.ts 2/2 and transport-safety-office.test.ts 3/3 (TO-004); opted-in transport-design-v2.e2e.ts verifies rider capacity, pass lifecycle and corrected staff counts at both requested widths (TO-007/008/010).
- New TO-008 regression checks a dual-campus operator is authorized only in the campus holding the student's assigned route, and verifies actor, subject, pass, and institution on exactly one issuance and one revocation audit event. Denied or repeated changes produce no additional pass audit events. Fresh fictional PostgreSQL after two migrations and seed: pass and safety-office tests 4/4. No physical GPS or WebKit evidence is inferred.
### 2026-11-30 Dot — Transport operations acceptance `dot/tr-6`
Claimed for verification, preserving existing Dot implementation ownership: TO-015 aggregate route-plan alternatives; TO-016 authorized command centre; TO-017 fictional simulation separation; TO-020 stationary operator/conductor safety and tracking state. Validate existing behavior and mark only criteria with direct passing evidence; no duplicate app implementation.

### 2026-11-30 cc: dot/tr-1 5bf6307, dot/tr-4 d4a648f and dot/tr-6 054f95f merged
- Fresh-DB run at 00a5451: migrate x2, seed, lint, typecheck, build passed; node 624/624; Playwright 222 passed, 19 skipped (Chromium 390 and 1366); transport fixture tests 10/10; tutor 1/1.
- A first full run had one timeout in name-corrections.e2e (60 s; not touched by these branches); it passed alone in 6.7 s and in the full rerun recorded here. Watched, not changed.
- Matrix (485 rows): 386 functionally tested, 66 partial, 17 missing (Dot's claimed transport rows), 3 implemented but unverified, 13 blocked.
### Transport rider acceptance follow-through
- Continuing existing Dot ownership of TR-017: derive a bounded approximate seat count only from a fresh authorized observation and configured seated/permitted limits. Unknown remains explicit after staleness, trip end or missing evidence.
- Reconciled TR-012 through TR-017 on audit base `7f693ef`. TR-012 through TR-016 already existed; the fresh fictional fixture confirmed campus ETA uncertainty, ordered estimates, staff event authority, passed-stop suppression, and aggregate dated staff counts. TR-017 now calculates a conservative spare-seat estimate from a staff count no more than two minutes old, assuming all counted riders are seated and capping by the permitted rider limit. Missing/stale observations, breakdown and disconnected views show unknown. The browser independently expires the estimate when a poll hangs. Not live occupancy or a seat reservation.
- Targeted evidence: fresh local PostgreSQL (migrate twice and fictional seed), twelve Node/PostgreSQL tests and the opt-in My Bus Chromium browser flow at 390 × 844 and 1366 × 768 passed. Full exact gate is separate. No physical or hosted evidence claimed; TR-010, TR-011 and TR-018 are unchanged.
### 2026-11-30 Dot: narrow Transport rider evidence and reconnect (dot/tr-3)
- Claimed for this branch: TR-019, TR-024 and TR-026 (reconcile recorded rider evidence only; independent institution confirmation of real emergency contacts stays out of scope); TO-018 (port previously tested immediate recovery on actual browser reconnect to the current integration baseline). No new migration, shared service edits, or work on other builders' rows.
- Ready for integration: local source commit dd438d0 and exact tree 25cff3f passed fresh PostgreSQL migrations ×2, fictional seed, lint, typecheck and production build; Node/PostgreSQL 607, main Chromium 215 (19 configured skips), tutor 1, and opt-in Transport plus search 15 (one WebKit-only skip). The My Bus test proves that live ETA is suppressed on a failed poll and refreshed on a real browser reconnect at 390 and 1366 px without tab switching; cancellation and private matching are already implemented. Emergency guidance is verified with fictional procedure and help channel only.
### 2026-11-30 dot/tr-5 — Transport alert expiry and evidence
Claimed by dot/tr-5: TO-011 expiry only, continuing the existing Dot transport scope. Publish immediately to the existing audience, and let the office select when posted instructions stop applying without closing the incident, altering attendance or deleting notice history. Migration slot 500; no real GPS, contact details, external providers or paid services.
Reconcile existing fictional test evidence only for TO-012 and TO-013; these are not new implementations. Leave the independently published transport batch and platform- or policy-dependent checks untouched.
Claimed by dot/tr-5: TR-018, continuing Dot's prior scoped ride-notice ownership expressly for the same effective/expiry behavior as TO-011. No new authority, audience, or attendance rule.

- The office may enter an optional expiry in IST when publishing or superseding a notice, independent of the promised update. Driver callers keep their existing contract and cannot set this override. Expiry retires rider travel instructions and replacement advice, not the underlying disruption, safety check-in, attendance evidence, office history or all-clear obligation. No real GPS/device validation is claimed.
- Exact clean fictional run b41d6ef: migrate twice, seed, lint, typecheck and production build passed; PostgreSQL/Node 607 passed (spec reporter; 606 per-case JUnit records); main Chromium 217 passed, 19 skipped; tutor 1 passed, 0 skipped; opted-in Transport and search 17 passed, 1 skipped. The first opt-in invocation omitted the repository's test-only simulation and signing settings; this corrected opt-in ran against a second fresh database on the same source. Tests used 390 and 1366 where applicable, including the forced software QR case on Chromium. Dedicated WebKit and physical devices were not run.
- Dependency proof: this branch and the independently installed and audited transport sibling 8295c74 have identical lockfile SHA-256 61c12b7489a1f4683ff8087c401733bcf7c3eab66eab3b50d64111ea663b2f96. The sibling audit reported zero vulnerabilities.

### 2026-11-30 cc: dot/tr-2 19d4422, dot/tr-3 4e5f6f9 and dot/tr-5 fa06f8c merged
- Fresh-DB run at e341618: migrate x2, seed, lint, typecheck, build passed; node 626/626; Playwright 224 passed, 19 skipped (Chromium 390 and 1366, including the new transport-notice-expiry.e2e); transport fixture tests 10/10 (including the changed transport-design-v2.e2e); tutor 1/1.
- Registry conflicts on TR-012..019, TO-010..013 and TO-015..018: each row kept the side further along (Tested over Implemented over Designed); rows matched by ID before choosing.
- Integration note: these three branches were pushed before the branch watch started and were found by a sweep of unmerged branches; the watch now runs with a sweep on each restart.
- Matrix (485 rows): 399 functionally tested, 66 partial, 7 missing, 13 blocked.

## Dot package C morning reconstruction

- Retain Dot-owned TR-022, TR-023, TO-014 and TO-019 on actual audit d0c81e0. Restore the previously staged functionality from recorded diffs; no hosted or hardware claim.

Package C candidate (TR-022/TR-023/TO-014/TO-019) on published d0c81e0, which contains verified package B fa68d754: explicit rider opt-in with a separate, live-only phone option; a single private reminder per trip, no wake for fictional telemetry, and no physical delivery assumption. Replacement alternatives match service date/direction, held seats, passenger scope and active availability. Trips share one typed status classification across the operator list and command centre, which distinguishes signal freshness, staff-confirmed final-stop punctuality, prospective estimate error and rider ratings. Browser fixtures verify consent persistence and revocation, network interception and recovery, phone-sized fallback QR and exact route/stop navigation. This is a reconstruction of staged work from recorded changes, not the old commit object; combined verification is pending on this tree. No host, pilot or attendance aggregate policy changes.

### 2026-11-30 cc: dot/transport 119ba36 (final Transport batch: TR-022, TR-023, TO-014, TO-019) merged
- Fresh-DB run at a72134d: migrate x2, seed, lint, typecheck, build passed; node 627/627; Playwright 224 passed, 19 skipped (Chromium 390 and 1366); transport fixture tests 10/10; tutor 1/1.
- db/138_transport_arrival_consent.sql is a new file (number free on audit), not an edit of an applied migration.
- Test conflicts resolved keeping both intents: transport-design-v2 keeps Dot's request-failed wait and tr-3's offline/online reconnect (TO-018); transport-iphone covers tr-1's list plus TR-022; transport-boarding restores the rider preference and still closes the worker pool. Registry rows kept the side further along.
- Integration test fixes: transport-pickup-eta.e2e (written after this branch) now opts the fictional rider into arrival reminders, which the five-minute line requires after this batch, and restores the saved choice. career-readiness.e2e waits for Track to save before opening My applications (4 of 6 repeats failed before, 6 of 6 pass after).
- Earlier full runs on this batch: one with only the pickup-ETA failure, one with only the career-readiness timeout, one with a single ventures.e2e timeout (180 s, no failing step reported; 4 of 4 isolated repeats pass in about 9 s). Watched, not changed.
- Matrix (485 rows): 399 functionally tested, 66 partial, 3 missing, 4 implemented but unverified, 13 blocked.

### 2026-11-30 cc: ID-017 welcome tour rebuilt as spotlight coach marks
- Asked for by the founder: a tour like a polished consumer app, with messages popping up beside the real buttons.
- app/experience/walkthrough.tsx: a full-screen transparent modal dialog holds a spotlight (its shadow dims the rest of the screen) around one real part of Today or one menu button, and a card placed below or above it, kept on the screen with a 16 px gutter. It scrolls each part into view (smooth unless reduced motion is on), follows it every frame, and leaves out steps whose part is not on the screen. A menu page that sits under More on a phone lights the More button and says so. Focus stays in the card (Tab wraps; arrow keys move between steps; Escape skips). Don't show again, saving the outcome and Help replay are unchanged.
- Today's sections arrive a moment after the menu and can be swapped out briefly while it refreshes: every step counts as coming for the first 2.5 s, and a part counts as gone only after a second away. Without this a quick Next skipped three steps.
- lib/guide-content.ts: menu steps added (student: Your bus, Timetable, Notices; teacher: Evaluation queue, Timetable, Notices; others: Notices or Timetable), each tour ends on Help. docs/USER_GUIDE.md lists the new steps.
- tests/guide-tours.e2e.ts: every role's tour (five demo roles and fresh fictional transport and driver accounts) at 390 and 1366: the spotlight surrounds each lit part, the card stays on the screen, no horizontal overflow; demo accounts keep the tour turned off. Screenshots in docs/evidence/guide-tours-2026-11-30. tests/guide.e2e.ts unchanged and passing.
- Observed before the full run: guide.e2e and guide-tours.e2e 27 of 27 passed with each test repeated three times; guide.test.ts 4/4.
- Known limit: a part taller than the space left on a phone (the teacher's Start here box) has the card over its lower edge.
- Fresh-DB run at 6f49734: migrate x2, seed, lint, typecheck, build passed; node 627/627; Playwright 231 passed, 19 skipped (Chromium 390 and 1366, including the 7 new per-role tour tests); transport fixture tests 10/10; tutor 1/1. Guide screenshots refreshed from this run.
- Two earlier full runs on this branch each had one unrelated failure, both fixed in tests: search.e2e waited 8 s for /notices, which the development server in the transport phase builds on first visit (twice seen; now 30 s); ventures.e2e reloaded the founder's page before the principal's decision was stored (now reloads until it shows; 4 of 4 repeats pass).
- Matrix unchanged (ID-017 was already tested): 399 tested, 66 partial, 4 implemented but unverified, 3 missing, 13 blocked.
Claimed by codex: FC-014 (faculty classroom concept evidence from currently eligible learners' latest published practice-quiz attempts, using the existing concept and quiz models).
- Checked audit 7f693ef and fetched Claude/Dot branch ledgers. Earlier notes explicitly left the classroom concept gap open. No external model or new grading schema. Counts below five distinct participating learners will be suppressed. Practice summaries will state repeat exclusion, limited question coverage and the absence of graded item marks.
Claimed by codex: FC-023 (verify existing faculty collaboration against the complete acceptance path, including current access and revocation).
Claimed by codex: DH-020 (audited club-officer replies to linked department notes and requests using the existing coordination records).
Claimed by codex: DH-021 (teacher access to the approved away list for their own current learners and affected teaching commitments, without changing sports records).

- Founder-requested checkpoint push: codex/faculty-dept source4768c8a, FC-014/FC-023/DH-020/DH-021, migration441. Fresh migrations twice, seed, audit, lint/types/build and609 PostgreSQL tests passed; final Chromium/transport/tutor gate is unfinished. No matrix promotions. This checkpoint push follows the explicit request to push existing work before continuing, and does not claim completion.
Claimed by codex/demo-proof: Dec 2 demo verification only for TR-001, TR-003, TR-010, SA-001, SA-012, SA-021, SA-008, FC-001, FC-011, FC-012, DH-012, AD-010, AD-011, AD-012, CR-002, CR-032, SP-004, SP-007, SP-010, SP-011, OP-002, LE-001, LE-004, LE-018, ID-004, AI-011, AI-017, ID-014. Domain ownership stays with existing builders. Fresh fictional demo DB and browser evidence at 390 and 1366; other-lane defects reported to owner.

Request to Dot: app/driver/workspace.tsx:53–58 and app/api/transport/driver/route.ts:37–39. On the documented HTTP simulation-only demo setup, driver GET correctly returns403 because HTTPS or explicit loopback LOCAL_TEST is required, but the console remains Checking connection indefinitely and offers no enrollment form or useful error. Show a clear secure-connection-required/unavailable state for non401 failures while retaining the HTTPS guard. Reproduced using the documented fresh fictional seed on3042; demo-proof runner now explicitly uses development-only loopback test mode. No transport source changed.

Request to Claude (SP-004/worker authority): the fresh fictional Dec 2 rehearsal on `7e0c252` passed 12 steps at 390 × 844, then failed the existing step 8 assertion for `You were selected for ECE XI`; six later steps did not run. The separate `nexus_worker` process retried `sport-selected-notify` three times with `last_error = db_42501`. Read-only privilege checks confirm worker SELECT is false for both `sport_team` and `team_player`, true for `audit_event`. `lib/automation.ts:sportDecision` joins those two sports tables; db/035 adds the rules but no worker grants exist in the current migration history. Please add the narrow worker authority with a new migration and a regression executed as `nexus_worker`. The failing browser test is `tests/demo/dec2.rehearsal.ts`, step 8. No sports source or applied migration was changed on demo-proof. Earlier partial rehearsals are exploratory; no complete demo success is claimed.
- Requested owner remedy: a new immutable migration in Claude's current 590–619 allocation, granting only the worker SELECT authority needed for those two sports tables (applied migrations stay unchanged), plus a job execution regression using the actual least-privilege `nexus_worker` connection. The existing `tests/sports.test.ts` app-role path does not establish worker authority. Raw observations, worker retries, failing step 8 context, and successful partial-run screenshots are retained under `docs/evidence/demo-proof-20261130/exploratory-390/`.
- Demo-proof follow-up (fictional retained 390 database, exploratory only): office resolution, public certificate/privacy and placement outcome passed (3); lab approval was correctly refused because the old demo omitted supervising-teacher endorsement. The doc and teacher step 6 now include endorsement. An independent follow-up passed 2/2 for principal panels/indicator definitions and limitations/75 and 85 scenarios, and actual supervisor endorsement → office approval with reload persistence. Final source `d391bc5` passed changed-file ESLint and full typecheck; earlier full-repository lint also exited 0. Evidence and development-console limitations are in `docs/evidence/demo-proof-20261130/README.md`. No complete fresh 1366 run or current standard gate was executed; no push. Dedicated demo PostgreSQL 55642 and its transient browser/server processes were stopped after preserving evidence. Full reruns remain blocked by the sports worker authority owner request above.

### 2026-11-30 cc: codex/faculty-dept 35730ac and codex/demo-proof 0d90288 merged
- Fresh-DB run at 6ca0d34: migrate x2, seed, lint, typecheck, build passed; node 629/629; Playwright 232 passed, 19 skipped (Chromium 390 and 1366); transport fixture tests 10/10; tutor 1/1.
- db/441_department_club_replies.sql is new; the number was free on audit.
- demo-proof added `// covers:` lines to tests/demo/dec2.rehearsal.ts, which runs only under playwright.demo.config.ts and is never in the recorded run, so 23 rows fell to "Tested claim without linked evidence" although their suite tests still pass. scripts/traceability.py now leaves tests/demo out of coverage (the rehearsal is a demo walkthrough); the rows stay backed by their suite tests.
- Matrix (485 rows): 399 functionally tested, 66 partial, 4 implemented but unverified, 3 missing, 13 blocked.

### 2026-11-30 Dot: offline notice expiry regression (dot/tr-7)
- Claimed for local regression repair only: TR-018, TO-011 and TO-018. Keep My Bus open and retire stale advice without a network request at expiry; recover notice and timeline state on reconnect. No migration, new dependency or external service.

### 2026-11-30 cc: dot/tr-7 35bbbcb (My Bus offline, timeline before notices) merged
- Fresh-DB run at 342b194: migrate x2, seed, lint, typecheck, build passed; node 629/629; Playwright 232 passed, 21 skipped (Chromium 390 and 1366); transport fixture tests 12/12 (the new transport-real-clock-local.e2e added to the fictional-settings phase); tutor 1/1.
- Matrix: 485 {'Functionally tested (local)': 399, 'Blocked by an actual dependency': 13, 'Partially implemented': 66, 'Missing': 3, 'Implemented but unverified': 4}

### 2026-12-01 claude/final-transport-lyp4d2: Dot's last seven transport rows
Claimed by claude (taken over from Dot's Nov 30 23:33 lane; no dot/final-* branch or other work on these rows was pushed): TR-022, TR-023, TO-014, TO-019 (verify to Tested), SL-006, LE-016, AD-034 (finish and verify).
- Base: origin/audit/nexus-engineering-audit 53a3b3c. No migration planned; if one is needed it uses 620–659 (no open branch holds a db/62x–65x file).
- TR-022, TR-023, TO-014, TO-019: the existing tests were already real and passing in the recorded run at 342b194 (tests/transport-service-evidence.test.ts walks opt-in reminders with one receipt per trip and no simulated phone wake, replacement eligibility by date, direction and seats, measured ETA error and punctuality, and every dated trip state; tests/transport-design-v2.e2e.ts covers the same at 390 and 1366 in the transport phase). Registry moved from Implemented to Tested with that evidence. No app change was needed.
- TR-022 stays "Tested claim without linked evidence" in the matrix until a recorded run includes the transport-phase Playwright report: tests/transport-iphone.e2e.ts is linked and both its tests are gated on NEXUS_TRANSPORT_LOCAL_TEST, so the main-run report shows it as skipped. Pass that phase's JSON to scripts/record-test-run.py as an extra report (it already accepts several); this also lifts TR-006, TR-010, TR-011 and TO-009 evidence.
- SL-006 and LE-016: already built by Dot (catalog, rider schedule, command centre) and browser-tested in transport-design-v2.e2e. New tests/transport-rider-oversight.test.ts adds node evidence: unpublished routes hidden, named stops without coordinates, stop choice, dated pickup/arrival and scheduled→cancelled status; strangers, other college and forged roles see nothing; a principal gets aggregate counts with no named buses while the office sees the bus.
- AD-034: built the missing operator piece. lib/transport/trips.ts `assign-driver` lets the transport office name or change a scheduled trip's driver (current driver members of this college only; refused once the pre-trip check has started or the trip has begun; audited as transport.trip_driver_assigned). The office trip list gains an Assign/Change driver form, and the SOS route-teacher form now lists Current route teachers (lib/transport/sos.ts routeTeacherAssignments). No migration: the driver_id column grant exists in db/069. Tests: tests/transport-responsibilities.test.ts (node, denials and locks) and tests/transport-responsibilities.e2e.ts (office UI at 390 and 1366, persistence after reload, ungated so it runs in the main Chromium run).
- Fresh-DB run on this branch: migrate x2, seed, lint, typecheck, build passed; node 631/631 (629 before plus the two new files).
- Not run here: this cloud sandbox has no Playwright browser and blocks the browser download, so the browser suites (main, transport phase, tutor) were not executed on this branch. The new e2e was checked against the built production page instead: the signed-in office page served the Assign driver control, the driver select's label and the Current route teachers list as the test expects. The integrator's merge run is the first browser execution of tests/transport-responsibilities.e2e.ts.

### 2026-12-01 cc: claude/final-transport-lyp4d2 56e2ff1 merged (Dot's last seven transport rows)
- Fresh-DB run at 56e2ff1: migrate x2, seed, lint, typecheck, build passed; node 631/631; Playwright 233 passed, 21 skipped (Chromium 390 and 1366), including the first browser run of tests/transport-responsibilities.e2e.ts (AD-034: the office names a route teacher and assigns, then changes, a dated trip's driver); transport-phase browser tests 12/12; tutor 1/1. The transport-phase report is part of the recorded run.
- TR-022 stays "Tested claim without linked evidence": tests/transport-iphone.e2e.ts skipped both its tests in this run (it was not in the integrator's transport-phase list, and its WebKit test needs WebKit, which this sandbox does not have and may not install). The file is now in the transport phase, so its Chromium phone-width test runs from the next recorded run; the WebKit test still needs a machine with WebKit.
- Matrix (485 rows): 405 functionally tested, 66 partial, 1 tested claim without linked evidence (TR-022), 13 blocked. SL-006, LE-016, AD-034, TR-023, TO-014 and TO-019 are now tested.
### 2026-12-01 claude/adapters-9oh706: AI, email and SMS provider adapters (claim)
Claimed by claude-adapters: PL-001, PL-002, FC-029, AI-005, AI-017, AI-018, AGST-002, AGST-003, AGFT-001, AGFT-002, AGFT-003, AGFT-010, AGCM-003 (AI provider), AD-002, AD-023 (email), OP-011 (SMS paging). Migrations 660-669. Codex's codex/adapters was never pushed; nothing to build on.

### 2026-12-01 claude/adapters-9oh706: AI, email and SMS adapters (16 rows to Tested, local)
- **AI (e5275d8).** `lib/providers/ai.ts`: one environment-only switch for every AURA writing path. `catalogModel(institution)` was hard-wired to null; it now returns the priced Anthropic port when `AURA_MODEL_ENABLED`, `ANTHROPIC_API_KEY`, the college in `AURA_MODEL_INSTITUTIONS` and a price for the routine model are set; the deterministic test model with `NEXUS_AI_PROVIDER=fake` on a local or fictional database; otherwise null ("Not configured", shown in Agent studio). The course tutor now reserves and settles spend for a priced model (`study_tutor`); before, a real model would have spent with no reservation and its answer would have been discarded. `lib/aura/provider.ts` now keeps the provider request id (`messages.parse()` dropped it, so reconciliation by request id could not have matched). Rows: PL-001, PL-002, FC-029, AI-005, AI-017, AI-018, AGST-002, AGST-003, AGFT-001, AGFT-002, AGFT-003, AGFT-010, AGCM-003. Tests: `tests/ai-provider.test.ts` (switch, test model, Anthropic client on a stub transport), production-wiring runs added to the agent, tutor, platform, runtime and community suites.
- **Email and SMS (af9d116, subagent, merged 1a8312f).** `lib/email` (console, Resend), `lib/sms` (console, Twilio), `lib/channel-transport.ts`; `db/665_channel_delivery.sql` outbox filled by a trigger on staff notifications; worker step `deliverChannels()` sends outside transactions, backoff 30/60/120/240 s, dead after 5, destination cleared when finished, unknown crashed sends not repeated (except Resend with its idempotency key). Office page `/admin/channels` from Pilot health; both channels start off. Rows: AD-002, AD-023, OP-011. Tests: `tests/channel-providers.test.ts`, `tests/channel-delivery.test.ts`, `tests/channels.e2e.ts` (390 and 1366).
- **Verified.** Fresh PostgreSQL: migrate twice, seed, lint, typecheck, build, node + PostgreSQL 651/651. Browser suite runs in GitHub CI (no local Chromium). The matrix is not regenerated here: the new test files are not in `docs/evidence/test-run.json` until the integrator records a fresh run.
- **Not proven.** No real provider was called: model quality, Resend and Twilio delivery are unmeasured. Safety paging needs phone numbers stored as +country code (a bare 10-digit number is skipped as invalid). Set the office AI spending limits before switching Anthropic on.
- **Env.** `NEXUS_AI_PROVIDER`; `NEXUS_MAIL_PROVIDER`, `RESEND_API_KEY`, `NEXUS_MAIL_FROM`; `NEXUS_SMS_PROVIDER`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` or `TWILIO_MESSAGING_SERVICE_SID`. See docs/AI_AND_MESSAGING_PROVIDERS.md.

### 2026-12-01 cc: claude/adapters-9oh706 80bbd90 merged (AI provider switch, Resend email, Twilio SMS, delivery outbox)
- Fresh-DB run at 334bb11: migrate x2, seed, lint, typecheck, build passed; node 653/653; Playwright 235 passed, 21 skipped (Chromium 390 and 1366); transport-phase browser tests 13 passed, 1 skipped (the WebKit half of transport-iphone.e2e; WebKit is not in this sandbox); tutor 1/1.
- Safety review before merging: AI writing is off unless AURA_MODEL_ENABLED, ANTHROPIC_API_KEY, the college list and prices are all set; email and SMS default to the development mailbox and table, which only work against a local or fictional-pilot database; Resend and Twilio send only when their keys and sender are set. None of these are set in the repository or in CI, and tests use the test model or a stub fetch. db/665_channel_delivery.sql is a new file.
- TR-022 is now tested: the Chromium phone-width test in transport-iphone.e2e.ts runs in the transport phase.
- Matrix (485 rows): 419 functionally tested, 53 partial, 13 blocked.

### 2026-12-01 claude/partials-z4di2g: the 53 partial rows sorted (claim)
Base origin/audit/nexus-engineering-audit 159441f. No codex/ or dot/ branch was pushed after 2026-11-30 18:56 UTC, so nothing below is left to another lane. Migrations for this work use 700–769 (no file in db/ or on any open branch uses 7xx).
- **Built already, label stale (verify and move to Tested):** ID-015 (tests/queue-detail.e2e.ts passed in the recorded run; it lacked a `// covers:` line), FC-014 (codex/faculty-dept added classroom concepts from published practice attempts), FC-023 and FC-030 (their browser journeys passed in the recorded run), TR-011 (transport-phase pickup ETA test passed), DH-020 (codex added club-officer replies, db/441), DH-021 and AGST-013 (no gap left in the row), AD-005 (checked separately).
- **Buildable now, claimed by claude (worktree helpers, merged into this branch):** FC-024 (private attachments, abstract-only release, review turnaround; migrations 700–709), FC-008 (questions and drafts against approved concepts under course outcomes; 710–719), PL-006 (revision scheduled from the student's own assessment evidence as well as goals; 720–729), ID-017 (the tour inside the NEXUS Driver bus-phone app; 730–739).
- **Code path buildable, last step needs outside input (stays partial):** ID-011 (college logo and per-college date locale; Kannada interface text needs the founder's language decision; 740–749), FC-021 and FC-022 (external opportunity feed and publication index adapters, off by default, fixture-tested; calling a real index needs approval; 750–759), PL-016 (per-college agent switch; the prior prototype answered 401; 760–769).
- **Needs outside input, not built here:** ID-010 (hosted backups), ID-016 (APK signing keys and an Android build; WebKit run), PL-005 and PL-010 (prior prototype returns 401), LE-018 (approved fee source), AD-002 and AD-023 (Resend key and sender), OP-011 (Twilio account), AD-014 (income and category data; disbursement is money), TR-006 and TO-009 (iPhone WebKit run), TR-008, TR-010 and TO-005 (a physical bus phone and hosted run), TR-026 (SIT's real emergency contacts), AI-010 (provider billing feed), AI-011 (approved embedding model), AI-012 (approved planning model), AI-013 (hosted worker), AI-015 (real model evaluation), AGST-010 (marks, income, category and residence data NEXUS does not hold), INV-001 to INV-015 (opt-in pilots).

### 2026-12-01 claude/partials-z4di2g: partial rows built (helpers merged into this branch)
Helpers worked in separate worktrees and databases; each lane was merged here. Browser tests below were written in this sandbox, which cannot run Chromium; GitHub CI on this branch and the integrator's fresh run are their first executions.
- **Labels only (already built and browser-tested in the recorded run 334bb11):** FC-014, FC-023, FC-030, DH-020, DH-021, TR-011, AGST-013 moved to Tested with the evidence named in each row.
- **ID-015 (touch targets and focus):** new tests/touch-targets.e2e.ts measures every visible button, form control, summary and stand-alone link on each role's main pages at 390 (at least 44 px; links inside running text exempt) and checks that the first focus stops at 1366 draw a ring. Its first CI run found about 30 targets under 44 px (brand link, timetable Day/Week, card and list links, learning summaries). Fix: `:where(a[href])` and `:where(summary)` get min-height 44 px with align-content: center (no effect on inline links), timetable view switch and AURA chips to 44 px. tests/queue-detail.e2e.ts now carries `// covers: ID-015`. Row moves to Tested only after this test passes in CI.
- **ID-017 (db/730):** first-unlock spotlight tour inside the NEXUS Driver bus-phone app in Kannada or English, shown only while no trip runs so SOS is never covered; saved per driver through the unlocked phone with a membership lock and audit; offline choice kept locally and sent later. tests/guide-driver-phone.test.ts; tests/guide-driver-phone.e2e.ts runs in the transport phase (NEXUS_TRANSPORT_LOCAL_TEST=1).
- **FC-008 (db/710):** course concepts approved, returned or retired by the head of the course's department; question versions tagged with approved concepts of a course the author teaches; composed drafts record marks per approved concept (zero = not assessed) in the creating transaction. Existing concepts start as proposed (practice-quiz tagging still accepts them). tests/assessment-concepts.test.ts, .e2e.ts.
- **PL-006 (db/720):** "Revise from your results" suggests revision from the student's own weak practice-quiz try or low published outcome marks (below 60%), schedules it into the plan with the evidence stored, and marks it "Evidence improved" later. tests/revision-evidence.test.ts, .e2e.ts.
- **FC-024 (db/700):** private PDF or text files on posts and draft revisions (download only for current members, 404 otherwise), full or abstract-only release, and review turnaround for the owner (group-level figures for HOD and office). tests/faculty-community-releases.test.ts, .e2e.ts.
- **PL-016 (db/760):** the office switches a catalog agent off or on for its college with a reason and may lower its daily run limit; the runtime refuses before any reader or model call and re-checks under lock before saving. Stays partial: the prior prototype answers 401. tests/agent-switches.test.ts, tests/agent-studio.e2e.ts.
- **LE-018 (no migration):** fee change scenario on /decisions (principal only, read-only, totals only) from NEXUS's own approved fee records, with stated assumptions and a line that the records are fictional and not reconciled with the college's accounts. tests/fee-scenario.test.ts, .e2e.ts.
- **FC-021, FC-022 (db/750):** OpenAlex index adapter and RSS/Atom opportunity feeds, both off by default (NEXUS_LITERATURE_INDEX, NEXUS_RESEARCH_FEEDS with per-college allow lists; fixture only on local or fictional databases). Only search words leave NEXUS; feeds read by the worker with timeout, size cap, public-address and redirect checks and no entity expansion; suggestions wait for the HOD. Stay partial until an index and feeds are approved. playwright.config.ts now starts the web server with NEXUS_LITERATURE_INDEX=fixture. Known limit: the feed address check resolves then fetches, so DNS rebinding is not fully closed. tests/literature-index.test.ts, tests/research-feeds.test.ts and their .e2e.ts.
- **ID-011 (db/740):** college logo (PNG/JPEG/WebP checked from bytes, 256 KB, SVG refused, served only to the college's signed-in members) and college date/number format (en-IN default, en-GB, en-US, kn-IN); 25 remaining hard-coded en-IN formatters moved to lib/locale-format.ts. account_preference.locale may now be empty (= follow the college); existing en-IN rows were cleared, output unchanged. Stays partial: interface text is English until the founder decides on Kannada. tests/college-branding.test.ts, .e2e.ts.
- **AD-005 (no migration):** lib/student-name.ts gives the approved college-record name on staff rosters (class list, attendance marking, grading, sign-up approvals with the typed name beside it, mentor lists, unteamed students, lab batches); other colleges and waiting corrections keep the account name; the shared sign-in account's name is intentionally unchanged. tests/student-display-name.test.ts, one test added to tests/student-records.e2e.ts.

### 2026-12-01 cc: claude/partials-z4di2g up to fe51b43 merged (partial rows built; touch targets; db/700–760)
- Fresh-DB run at 99c7170: migrate x2, seed, lint, typecheck, build passed; node 685/685; Playwright 248 passed, 22 skipped (Chromium 390 and 1366); transport phase 13 passed, 1 skipped (WebKit); tutor 1/1.
- First browser run of tests/touch-targets.e2e.ts at 88d4aac found real 44 px misses at 390 (logo link, timetable Day/Week, "Do this" and inline links, summaries); the branch's own f8a4eb5 fixed them and the test passes for all four roles.
- Integration fix: credential-verification.e2e looked for "This page changes nothing and runs nothing." on the agent studio; PL-016 added the office's per-college switch there, so it now checks "nothing on this page can turn it on". The builder pushed its own fix later (20f336b, next batch).
- New migrations db/700–760 are new files with free numbers.
- Matrix (485 rows): 432 functionally tested, 40 partial, 13 blocked.
- **ID-010 (no migration):** scripts/backup.ts (custom-format pg_dump of the migration target with a SHA-256 manifest of ledger and per-table counts from one snapshot) and scripts/restore-drill.ts (hash check, restore only into a new scratch database, verify ledger, counts and same-college links, always drop it); docs/BACKUP_AND_RESTORE.md (all private files are bytea in the database; no backup older than 35 days). tests/backup-restore.test.ts runs on a throwaway PostgreSQL that matches the local pg_dump (the sandbox and CI have pg_dump 16 against a PostgreSQL 18 server). Stays partial: scheduled backups, the off-site copy and a hosted restore need the deployment.
- **AD-014, AGST-010 (db/795):** optional minimum percentage of published marks on a scholarship scheme, checked at submission and again when routed: latest published grade of each assignment on the student's current courses over those assignments' maximum marks (lib/published-marks.ts); the scholarship assistant (version 2) checks college schemes and marks percentages named in listings from the student's own published marks. Both stay partial: income, category and residence are not held by NEXUS; disbursement is out. Note: application check labels show the student's marks figure to the office and principal who decide.
- **CI:** run 46565712907 at f8a4eb5 passed (Playwright 242 passed, 22 skipped), the first pass of tests/touch-targets.e2e.ts. Run 46568585563 at fe51b43 (all lanes but ID-010, AD-014 and AGST-010): node suite passed, Playwright 247 passed, 22 skipped, 1 failed: tests/credential-verification.e2e.ts still expected the studio's old "changes nothing" sentence, which PL-016 replaced; the test now checks the new read-only wording for the principal (20f336b). Local fresh database at 9c91a69 + AD-005: migrate x2, seed, lint, typecheck, build, node 685/685 (transport-parked.test.ts needs the database variables exported, as in CI).
- **CI at 20f336b (run 46571355745): passed.** Node 693/693, Playwright 249 passed and 22 skipped (Chromium 390 and 1366), tutor 1/1. Every new browser test in this branch except the transport-phase tests/guide-driver-phone.e2e.ts ran and passed here. Rows that read Tested once the integrator records a run: FC-014, FC-023, FC-030, DH-020, DH-021, TR-011, AGST-013, ID-015, FC-008, PL-006, FC-024, LE-018, AD-005 (13); ID-017 after its transport-phase test passes.

### 2026-12-01 cc: claude/partials-z4di2g up to a97af29 merged (scholarship marks minimum, backup drill, studio test)
- Fresh-DB run at 16970ff: migrate x2, seed, lint, typecheck, build passed; node 693/693; Playwright 249 passed, 22 skipped (Chromium 390 and 1366); transport phase 13 passed, 1 skipped (WebKit); tutor 1/1.
- The builder's agent-studio test (20f336b) replaces the integrator's interim check. db/795_scholarship_marks_minimum.sql is new.
- Matrix: 485 {'Functionally tested (local)': 432, 'Blocked by an actual dependency': 13, 'Partially implemented': 40}

### 2026-12-01 cc: Dec 2 demo made ready (Krishna approved fixing the demo start)
- db/900_worker_sport_notify_grants.sql: the worker could not read sport_team, team_player or team_announcement, so every sport inbox notice failed with 42501 and demo step 8 never showed "You were selected for ECE XI". SELECT only. tests/worker-sport-notices.test.ts runs the same joins as the worker role (fails without the grant, passes with it); other automation tests run jobs through the app role, which is why CI missed it.
- scripts/seed-demo.ts: the demo student is opted into arrival reminders, which the "estimated about N minutes away" line needs since the final transport batch. Phone wake-ups stay off.
- Rehearsal (playwright.demo.config.ts, tests/demo/dec2.rehearsal.ts): 15 s expect timeout (the development server builds each page and action on first use); the per-step width check waits out a step's last navigation; link clicks go through one helper that opens the link's address if the click has not navigated in 20 s, and logs each fallback; browser page errors are logged.
- Observed: scripts/rehearse-demo.ts on fresh fictional demo databases, development server with transport simulation and the loopback LOCAL_TEST flag, worker running: 19 of 19 steps passed at 390 × 844 and 19 of 19 at 1366 × 768. At 1366 one click (Today → class on /timetable) did not navigate within 20 s after many steps in one tab and was opened by address; the same click on a fresh page opens in seconds. The page logs "InvalidStateError: Transition was aborted ... ViewTransition" at both sizes; not tied to the stall, watched.
- docs/DEMO_DEC2.md: demo-day steps a person must do (clean demo database, warm-up of every page, do not start the Cedar trip during warm-up, refresh if a click does not respond, keep codes and PINs off the projector) and the current rehearsal result.
- Fresh-DB run at b26fc84: migrate x2, seed, lint, typecheck, build passed; node 694/694; Playwright 249 passed, 22 skipped; transport phase 13 passed, 1 skipped (WebKit); tutor 1/1. An earlier run had one node failure in tests/literature-index.test.ts (the other-college refusal used the shared demo teacher; another file's temporary membership raced it). The partials builder has since moved that check to a teacher created in the test (c434d08, next batch).
- Matrix: 485 {'Functionally tested (local)': 432, 'Blocked by an actual dependency': 13, 'Partially implemented': 40}
### 2026-12-01 claude/partials-z4di2g: free services (founder: "We will use free ones") and the guardian portal
- **Gemini (db/800):** `NEXUS_AI_PROVIDER=gemini` with GEMINI_API_KEY, GEMINI_INSTITUTIONS and GEMINI_MODEL_ROUTINE (no model id assumed); REST generateContent with fetch, JSON output, no retry, response id and tokens kept for settlement. Free tier (default) runs every prompt through lib/providers/personal-data.ts inside the port: member names to placeholders, IDs, emails and phones removed, personal marks and health sentences dropped, single-person marks or health tasks refused. Per-minute and per-day caps across processes (ai_provider_call, metadata only). Free calls still reserve and settle at US$0 under AI-010 limits. The free-tier note shows on Agent studio, Pilot health and AI spending. Stub-tested only (tests/gemini-provider.test.ts 11/11); no real Gemini call.
- **Free Web Push (db/810):** push_message is now the phone outbox sent by the worker (deliverPush) with retry and backoff; 404/410 removes subscriptions; empty VAPID-signed wake-ups to allowed hosts only. Riders who opted in get delay, cancellation, replacement and all-clear alerts; bus SOS and driver alerts now actually wake phones; an unowned safety report pages office and principal phones (OP-011). Office switch on /admin/channels (on by default; members still opt in per phone); scripts/generate-vapid-keys.ts. SMS stays available but off. tests/push-alerts-channel.test.ts 8/8 with a stub push service.
- **Email limit (db/820):** NEXUS_MAIL_DAILY_CAP 100, NEXUS_MAIL_MONTHLY_CAP 3000 (UTC day as Resend documents; UTC month), 30 a day reserved for sign-in codes; staff email past its share waits and goes oldest first after the reset; locked counters never exceed the cap under parallel workers; office warnings at 80%, paused and reached, and one in-app notice a day. tests/mail-cap.test.ts 11/11. Finding: better-auth swallows errors from sendVerificationOTP, so its per-email "too many codes" error never reaches the page.
- **Free hosting (no migration):** bounded connect retry for a scale-to-zero database, serverless pool sizing, readQuery retries plain reads only; database-target requires Neon's pooled host for the app and the direct host for migrations and backups; /api/cron/worker runs one bounded worker pass as nexus_worker behind CRON_SECRET; .github/workflows/worker-cron.yml (every 15 min) and backup-daily.yml do nothing until their secrets exist; vercel.json daily cron; scripts/storage-budget.ts; docs/DEPLOY_FREE.md. The repository is public, so Actions logs are public: the backup workflow logs sizes only and keeps a dump only GnuPG-encrypted for 3 days. Waking Neon every 15 minutes costs roughly 60 compute hours a month. tests/free-hosting.test.ts 11/11.
- **Guardian portal (db/840):** GU-001 to GU-011 built against docs/GUARDIAN_POLICY_PROPOSAL.md (marked not approved), behind a per-college switch that stays off until the office records who approved the policy, when, the version and a reference. Separate guardian email-code identity; office identity check stores only the outcome; student-confirmed links; record-type grants up to 180 days; every read re-checks switch, link, grant, expiry and membership and audits metadata only. Transport view shows the route and today's trips, never the pickup stop (docs/TRANSPORT_PARENT_VIEW.md). Rows move from Blocked to Tested (…approval pending). tests/guardian-access.test.ts 10/10. GU-012 stays Blocked.
- **AI-005 typed requests on Gemini (no migration):** lib/aura/assistant.ts follows the one AI switch; lib/providers/gemini-structured.ts runs the guard over the typed message and system prompt, a last check over the outgoing text, then the caps and one call; tests/aura-assistant-gemini.test.ts 6/6 on a stub transport.
- **Fixes found by CI:** the Neon pooled-host rule now applies only to a serverless runtime (VERCEL=1 or NEXUS_DB_SERVERLESS=true), so the Render pilot's direct host passes tests/render-pilot.test.ts again; the fee scenario orders fee codes with COLLATE "C" so CI's en_US collation and the local database agree.
- **CI at f29a645 (run 46582645991): passed.** Node 751/751, Playwright 256 passed and 22 skipped (Chromium 390 and 1366), tutor 1/1; local fresh database: migrate x2, seed, lint, typecheck, build, node 751/751. Matrix once the integrator records this run: 432 functionally tested, 51 partial (including GU-001..011, now built behind the unapproved-policy switch), 2 blocked (ID-007, GU-012); ID-017 becomes the 433rd after its transport-phase browser test passes.

### 2026-12-01 cc: claude/partials-z4di2g up to 29711f6 merged (Gemini switch, free hosting, Web Push, mail cap, guardian access)
- Safety review before merging: Gemini needs NEXUS_AI_PROVIDER=gemini, GEMINI_API_KEY, the college list and a model (free tier strips names, IDs, contacts and marks first); the worker-cron and backup workflows run only from the default branch and do nothing without repository secrets; vercel.json matters only on deploy; Web Push wakes phones only with keys set and each channel switched on by the office; guardian access is off for every college until the office records an approved policy (docs/GUARDIAN_POLICY_PROPOSAL.md is marked "proposal, not approved"). Nothing is configured in the repository or CI. db/800, 810, 820, 840 are new files.
- Fresh-DB run at 7d48b4f: migrate x2, seed, lint, typecheck, build passed; node 752/752; Playwright 256 passed, 22 skipped (Chromium 390 and 1366); transport phase 13 passed, 1 skipped (WebKit); tutor 1/1.
- Two earlier runs failed only in tests: literature-index searched for a random hex tag, and about one tag in ten (1,063 per 10,000 sampled) has six digits in a row, which the phone-number filter drops, so the other-college refusal and the sent-words check saw no words; the builder's 29711f6 uses a letters-only tag and a plain word. search.e2e's result click stalled on the development server in the transport phase (the same stall as the demo rehearsal at 1366); the test now checks the result's address and, on the development server only, opens it by address after 30 s and records the fallback (not needed in this run).
- Matrix: 485 {'Functionally tested (local)': 432, 'Blocked by an actual dependency': 2, 'Partially implemented': 51}

### 2026-12-01 cc: demo/dec2-fixes 2e7b7db merged (loopback sign-in, no dev badge, pages kept compiled, Turbopack for the demo)
- Found by a sweep of all remote branches (demo/ was outside the integrator's watch; it is watched now). The check/* branches are one-off checks and stay unmerged.
- Review: lib/auth-origins.ts trusts only http://127.0.0.1:<port> and http://localhost:<port>, and only when BETTER_AUTH_URL is loopback http; none in production or with NEXUS_FICTIONAL_PILOT=true (tests/auth-origins.test.ts). next.config.ts changes (devIndicators off, onDemandEntries kept for 24 h) affect the development server only. The demo moves from --webpack to Turbopack after webpack runs read build manifests mid-rewrite. The default onDemandEntries (pages disposed after 60 s and rebuilt) is the likely cause of the click stalls the integrator saw at 1366 in the rehearsal.
- Fresh-DB run at 1d65378: migrate x2, seed, lint, typecheck, build passed; node 754/754; Playwright 256 passed, 22 skipped (Chromium 390 and 1366); transport phase 13 passed, 1 skipped (WebKit); tutor 1/1.
- An earlier run failed only ventures.e2e: the founder's page reloaded once before the office's milestone was stored (the save helper treats a form leaving the page as saved). The milestone and filed-disclosure checks now reload until the result shows (3 of 3 repeats pass).
- Matrix: 485 {'Functionally tested (local)': 432, 'Blocked by an actual dependency': 2, 'Partially implemented': 51}

### 2026-12-01 cc: GitHub CI now runs the transport and bus browser tests
- .github/workflows/ci.yml: after `npm run test:e2e` (production server, where every transport browser test skips itself), a step runs transport-boarding, transport-driver, transport-design-v2, transport-route-comparison, transport-pickup-eta, transport-real-clock-local, transport-iphone and search.e2e on the development server with fictional values for NEXUS_TRANSPORT_LOCAL_TEST, NEXUS_TRANSPORT_SIMULATION_ENABLED and NEXUS_TRANSPORT_BOARDING_SECRET, set on that step only (never for the pilot).
- tests/discussions.e2e.ts signs in from its own test address (as most browser tests do); without it, it shared the per-address sign-in limit and failed once on GitHub's runner.
- GitHub run 46703485948 on ci/transport-browser (a2d54a1): green; the new step ran 13 passed, 1 skipped (the WebKit iPhone test, which needs WebKit).

### 2026-12-03 design/living-geometry: Living Geometry visual layer on the deployed branch (ID-018, not merged)
- Branched from claude/project-thread-eqa941 a63e40c. The earlier redesign (claude/admiring-allen-lia8oj) was based 837 commits behind, so it was re-applied as token values and an appended styling layer instead of replaying its commits. The shipped hexagon brand mark is kept.
- Scope: shell, student home, teacher roll sheet, principal home. One display-only attribute (data-state on class timeline rows); no route, permission, data or PWA change.
- Results and screenshots: docs/evidence/living-geometry-2026-12-03/README.md. Node 760/760; browser first clean run 251 passed, 22 skipped, 8 failed (7 from this layer, fixed and re-passing; tests/mail-cap.e2e.ts expects older wording and is unrelated); transport phase 13 passed, 1 skipped; tutor 1/1. Run on Node 22, not 24.
- Open: tests/mail-cap.e2e.ts wording mismatch on the deployed branch; repeat browser runs inside one hour hit the AURA agent hourly limit.

### 2026-12-07 cc/batch-A: real subjects per class (live pilot), not merged
- Problem: each pilot class (EEE A–D) had one placeholder course and offering, so attendance was one blended figure; an approved teacher was put on every offering of their sections; "newest term" was picked by random UUID order; two teachers of one section clashed on quick attendance; teachers sharing an offering saw each other's assignment drafts.
- db/920_class_subjects.sql: academic_term.created_at (newest term = latest added, ties by id; existing rows get the migration time), course.code (optional), offering.retired_at/retired_by (retire a class's subject; rosters and records stay), assignment.author_id (nullable; old rows stay shared), class_session.recorded_after (backfilled from the class.recorded_after audit) and the section and room clash rules now skip after-the-fact records; scheduled classes keep both rules.
- lib/class-subjects.ts: managedClasses, classSubjects, addSubject (course reused by name in the class's department, offering in the newest term, teachers from the class's approved teachers), setSubjectTeachers, renameSubject (name history in catalog_name_change), retireSubject/restore, syncSectionRoster (approved students = current student membership plus an unrevoked admission or a current roster in the class; ended rosters are left ended; advisory lock shared with admitStudent so a concurrent approval is not missed), pendingSubjectChoices. Office manages every class; an HOD only classes with a course of their department, and only that department's subjects.
- lib/staff-join.ts: approval rosters a teacher only on the subjects the office ticks (among the current subjects of the classes they asked for); none ticked means none yet. lib/student-admission.ts, lib/roster-import.ts: newest term by created_at; retired subjects take no new students. lib/quick-attendance.ts: subject picker of the teacher's own non-retired subjects; clash only with their own classes; defaults are the hour ending at the last 5-minute mark. lib/assignments.ts, lib/rubrics.ts, lib/faculty.ts: drafts visible, publishable and gradable only by their author.
- UI: app/subjects (office and HOD; classes as cards on phones and a table on laptops, an Add subject sheet with teacher chips, one Manage panel per subject, retired list, three-step first-run guide), subject ticks on app/approvals/staff, a "no subjects assigned yet" explanation on the teacher home, link from Academic setup, "Class subjects" in the menu for HOD and office.
- Observed (fresh local database on port 55441): migrate x2 and seed passed; lint, typecheck, build passed; node 770/770 including tests/class-subjects.test.ts 6/6 (denials: other-department HOD, faculty, other college, ended office membership, teacher outside the class; idempotent sync; withdrawn student not re-added; newest term with a later-added term whose id sorts first) and the updated tests/staff-join.test.ts. tests/class-subjects.e2e.ts written (390 and 1366, screenshots to docs/evidence/class-subjects-2026-12-07), not run here (shared port 3000).
- Open: the pilot's placeholder courses still need the HOD or office to add the real subjects and then retire the placeholder; registry ID not assigned yet (closest: AD-008 course and section management, FC-005 attendance recording).
### 2026-12-07 cc/batch-B: attendance insights (db/930, not merged)
- **College minimum:** attendance_minimum (revisioned, per college); no row means the built-in 75%. Office or principal edits it (lib/attendance-insights.ts saveAttendanceMinimum: Zod, transaction, membership FOR SHARE, stale revision refused, audit `attendance.minimum` metadata only). Each offering is measured against its planning target if set, else the minimum (view attendance_offering_target); attendanceSummary now uses it, so the student's "below" tile is no longer a false green 0 and shows "No classes yet" when nothing is recorded. Counts are present marks over recorded marks in conducted classes' latest revision (same as the student page always counted); formal eligibility (exceptions, excused absences, policy version) is unchanged in lib/policies.ts.
- **Views by role:** student (per-subject ring with the minimum tick and a text flag, classes needed / classes that can be missed, 8-week sparkline with a week-by-week list, gentle warning card); teacher on Today (per class at-risk list and a students-by-last-ten-dates table, ✓/✗/– with screen-reader text); class mentor on /mentoring (section_mentor mentees per subject with small trend lines and shortage flags); HOD on Today (by class, by subject, named shortage list, classes held today with no marks by teacher); principal on Today (department KPIs, college weekly trend, the minimum). Cards on phones, tables from 55rem. Inline SVG/CSS only.
- **Alerts:** worker schedule `attendance-shortage` (hourly) calls the definer function attendance_shortage_scan(): a student notification (kind attendance_shortage) on each change to below per subject, cleared on recovery, sent again on a later fall; a mentor digest (kind attendance_digest) at most once a college-local day after 17:00 when a mentee is below. Like mail_limit_notify (db/820) it writes the metadata-only audit event the notification needs, as the worker role never writes audit_event. In-app only, no email or push. Both kinds can be muted (muted_kinds constraint extended).
- **Observed (local, Node 22, PostgreSQL 18 embedded):** migrate x2, seed, lint, typecheck, build passed; tests/attendance-insights.test.ts 4/4 (maths, default and override target, every role's scope incl. other department, other college and ended membership, alert idempotency and digest); whole node suite 766/768 — the two failures (aura-platform knowledge assistant, indicators cohort board) fail identically with this batch's changes stashed. tests/attendance-insights.e2e.ts written, not run here (shared port); a production-server smoke render confirmed each role's panel shows real figures.
### 2026-12-07 cc/batch-E: per-student internal marks (SA-015, db/960)
- Gap: lib/cie.ts held only the department-approved CIE scheme (components and weights); no per-student marks existed. Built alongside it rather than on cie_component, because approved sets are replaced by new versions (marks would be orphaned) and teachers need to enter IA-1 without waiting for an approval. The approved scheme stays the reference for weights.
- db/960_internal_marks.sql: internal_assessment (teacher-defined name, out of 1–200, optional weight and date, published_at) and internal_mark (marks in halves or absent, revisions; revision 1 editable only while unpublished; later revisions need a reason). Grants to nexus_app only.
- lib/internal-marks.ts: create/delete-draft/save grid/publish (with confirmation), all in transactions locking the teacher's roster place and membership FOR SHARE; marks checked against the maximum; only students rostered now with a current membership; audit metadata only. Reads: teacher grid with correction trail, own published marks, mentees' published marks (low below 40%), department head averages and a five-band histogram, teacher-only CSV sheet (app/marks/export, 404 for everyone else).
- UI: /marks (new files under app/marks); one-line links on the examinations, course and mentoring pages. Grid: Enter/Down/Up move between students, AB for absent; table on laptops, one card per student on phones.
- Observed: migrate x2 + seed on a fresh local database; lint, typecheck, build passed; tests/internal-marks.test.ts 6/6 (denials: wrong role, non-teaching faculty, other college, ended teacher and student memberships, non-rostered student, over-maximum, correction without reason, blanking a published mark); full node suite 770/770. Smoke on a private port: teacher, student and head pages render real records; CSV 200 for the teacher, 404 for student and head. tests/internal-marks.e2e.ts written, not run here (shared port 3000); screenshots go to docs/evidence/internal-marks-2026-12-07.
### 2026-12-07 cc/batch-D: notices reach the audience, day-one navigation (ID-019, ID-020)
- **Notices (db/950):** the principal drafts and publishes to the whole college, one department or one class; the office and a head of department can address one class (a head only a class taught in their department); a teacher still posts only to a course they teach. One audience per notice, checked in lib/connected.ts lockNoticeScope under the author's locked membership and again by a CHECK. Read visibility and alert audience share one SQL fragment (noticeAudience); the office and principal still read every notice but are alerted only when addressed.
- **Alerts:** rule notice-published-notify (from the notice.published audit event) writes one in-app notification per audience member (never the author, never another college, ended or suspended members skipped) as nexus_worker, idempotent through the existing (recipient, event) key. Phone wake-ups are queued only when this server has Web Push keys and only for members with a phone subscription, addressed to the role that put them in the audience; no email. The worker gained read-only SELECT on notice, section_mentor and facility_booking, and still reads no account or e-mail data (tests/channel-delivery.test.ts guards this). Notices cannot be muted (like the mail-limit notice).
- **Reach and unread:** Notices shows an unread badge (count as the link's description, so its name stays "Notices"), "New" on unread notices, and opening Notices reads them. The author sees "sent to N · M opened" (counts only).
- **Navigation:** per-role dock (at most four plus More) and a day-one menu in app/chrome.tsx; everything else under "More pages" in the More sheet and Find a page, routes unchanged. Transport and the bus stop prompt show only once the college has an active published route (lib/transport/catalog.ts transportRoutesPublished). Today: first steps for new staff (until their first published notice) and a welcome for a new student; attendance and results tiles no longer show green before any record exists.
- **Observed (fresh local PostgreSQL on 55444):** migrate x2 (also on a second empty database), seed; lint and typecheck clean; build passed; node 769/769 (tests/notice-reach.test.ts 5/5, including the worker role running the alert job). Two earlier fixes came from the suite: the worker must not read e-mail addresses (that grant was dropped; class audiences use rosters and mentors) and the knowledge-graph prototype keyed on the old audience label "Institution", now "Whole college". Repeated suite runs on one database fail unrelated tests that count shared fixture rows; a fresh database is clean. Browser test tests/notices-nav.e2e.ts written, not run here (shared port); tests/release.e2e.ts and tests/pilot-access.e2e.ts updated for the new dock and the bus prompt rule.
### 2026-12-07 cc/batch-C: weekly timetable grid for the office and the HOD (DH-028, db/940)
- Problem: only the office could create weekly classes, one day and time per form, and only with a booked campus room; EEE A–D had no timetable, so students saw "No upcoming classes".
- Built: /timetable/grid. Office and the HOD of a section's department (the department owning most of the section's subjects) pick a class, tap a Mon–Sat × period cell, choose subject (the section's offerings), teacher (that subject's roster), optional typed room (reused by name or added; blank uses the section's existing "room not recorded" entry, as quick attendance does), optional lab batch, length 1–3 periods, and "also add on" other days. Drafts run 16 weeks (no term end date is recorded anywhere yet). "Publish week" publishes all of one section's drafts in one transaction after a confirmation dialog. Editing a published cell updates only future occurrences in place (revision + "what changed" reason, as room changes do); removing a published cell cancels only future occurrences; a draft cell is deleted. College period times (default P1 09:00–09:55 … P7, short break, lunch) are stored once per college (timetable_period_plan) and editable by the office or any HOD. Teachers and students get a read-only "My week" grid; the home "Today's classes" card and the student "Next class" card now say the timetable hasn't been set up yet and that the HOD or office sets it up.
- Reuse: lib/academic-day.ts now exports scheduleSlots, lockFaculty, lockSchedule, insertDraftSeries, publishSeries and scheduleConflict (extracted from changeClass, behaviour unchanged); the grid calls them, so DST, roster, batch and overlap rules stay in one place. A friendly pre-check names the clash ("Riya Rao already teaches Section A in P1 on Monday"), checking drafts too; the exclusion constraints remain the final guard.
- db/940: timetable_period_plan; UPDATE (offering_id, faculty_id, batch_id, batch_number) and DELETE on class_session for nexus_app, with a trigger refusing app-role deletion of anything but drafts.
- Observed (fresh local database, migrate x2, seed): lint passed; typecheck passed; build passed; node suite 767/767. tests/timetable-grid.test.ts 3/3 (other-department HOD, ended membership, faculty and another college denied; teacher and section clashes with named messages; publish week publishes only that section; edit and removal change only future occurrences; draft removal deletes). The grid tests use their own two classes and delete the notification jobs their published and cancelled classes queue: an earlier run without that left 15 queued jobs that pushed tests/worker-schedules.test.ts's job out of the Automation Centre's 10 active rows. tests/timetable-grid.e2e.ts written (390 and 1366, own class), not run here (Playwright is run by the integrator); it skips on Sundays and after 21:00 college time because it needs three periods still ahead today. Server-rendered smoke check on a local port: HOD grid, student My week and student home render with the new empty states.
- Not done / open: no term end date exists, so series are always 16 weeks; editing a published slot's room does not re-check confirmed room bookings (publication does); the office's older one-off "Draft a weekly series" form is unchanged.
### 2026-12-07 cc/batch-H: ease-of-use pass for the HOD, principal and office Today pages
- Looked at (production build on a private local port, fictional personas hod/principal/admin, 390×844, 1366×768 and 1920×1080, full page): Today and every page reachable from the leaders' menus and Today, plus /subjects, /timetable/grid, /marks and /admin/pilot-health. No page overflowed horizontally. Before/after: docs/evidence/ease-of-use-leaders-2026-12-07/ (before/report.txt has the per-page overflow and small-target check).
- Fixed: (1) HOD and office Today now open with "Needs you today" (app/leadership/needs-you.tsx): students waiting to join (office also staff), HOD classes not marked today, each count with one button, then Weekly timetable, Class subjects and Internal marks (HOD) or Pilot health (office); these pages were not in the leaders' menus or on Today. Counts reuse sectionRequests, pendingStaffCount and the HOD attendance query (shared per request with React cache). (2) Attendance moved from the bottom of Today to directly under the focus slab (HOD and principal); the office's attendance-minimum setting moved inside the board, so panels no longer touch. (3) The welcome "Start here" steps moved below the daily work for leaders, as for teachers. (4) The office slab's "Open my queue" button was lime text on lime (the slab link colour overrode it): fixed. (5) The HOD slab's seven tool chips moved to a "More for your department" row at the bottom; "Innovation lab" moved off the principal and office slabs into their link lists (no link removed). (6) A two-column pair with an empty half (empty inbox) now spans the width. (7) HOD attendance said "every class has attendance" next to "no attendance recorded yet": now "No class held so far today is missing attendance." (8) Board report tables (department activity, course plans, department comparison, quality indicators) become labelled rows on phones instead of a sideways-scrolling box. (9) Leaders' Today uses up to 108rem on screens ≥ 100rem wide. (10) Weekly timetable grid: break columns show only their name (times stay for screen readers), so the header row is no longer ~170 px of run-together vertical text. (11) Attendance minimum input is 12rem wide, not full width. Tours for HOD and office gained a "Needs you today" step.
- Not fixed (reported): the laptop navigation rail cuts off its last items above the account card at 1366×768 (app/chrome.tsx / workspace-navigation, batch F's area); period-times editor repeats Name/Starts/Ends/Type labels on every row; approvals pages could not be judged with data beyond 3 fictional rows; leaders have no notification badge for waiting approvals in the menu (chrome.tsx).
- Observed (local PostgreSQL on 55448, migrate x2, NEXUS_DEMO_SEED=1 seed): lint clean, typecheck clean, build passed, node suite 788/788. Browser test tests/leader-today.e2e.ts written (390/1366/1920, order of panels, 44 px button, visible focus, queue button colour), not run here (integrator runs Playwright). Fictional pending join requests were inserted locally only for the "after" screenshots and deleted before the suite ran.
### 2026-12-07 cc/batch-F: sign-in polish, join links, install banner without layout shift, Internal marks in the menu (AD-002, ID-016)
- **Email code page (/login/code):** "Code sent to a…@college.edu" line; code box keeps autocomplete="one-time-code" and inputMode numeric and now takes a pasted "123 456" or "123-456" (the action strips spaces and dashes); "Send a new code" below the form, disabled with a live "Send again in 42 s" countdown. The minute is enforced on the server too: lib/auth.ts secondsUntilNewCode reads sign_in_code_request (one code a minute per email from the page), checked in requestSignInCode before the hourly limit's code path; the 5-an-hour limit, the auth library's IP limits and the mail allowance are unchanged and still apply. Wrong code, expired code (the library's OTP_EXPIRED) and too many tries now get separate plain messages. No new email path.
- **/login and /login/code:** "Joining as a student? / a teacher? / staff?" links to /join/student, /join/faculty and /join/admin (44 px targets), replacing the one-line student link.
- **Install banner:** now a fixed card (above the phone dock with a gap; bottom-right on laptops); the page gets matching room at its end via :has(), so it no longer pushes content down when it appears after load. "Not now" per visit unchanged.
- **Navigation:** "/marks" is a destination ("Internal marks", chart icon, Learning group) in the menu tier for student, faculty and HOD; /marks now highlights it instead of Examinations.
- **Observed (local PostgreSQL on 55446):** migrate x2 and seed passed; lint and typecheck clean; build passed; node suite 792/792 (tests/sign-in-code-resend.test.ts 4/4; mail-cap + install 12/12). Browser check on a production server (port 3101, own Chromium script, not the test runner): before, the banner moved page content by 132.5 px (390) and 102 px (1366); after, 0 px, banner bottom 662+96 px above the dock at 766 px; no horizontal overflow at 390 and 1366; countdown 60 → 57 after 3 s; wrong, expired and forced-second-code messages shown; second code refused inside the minute and allowed after it; Internal marks present for student, faculty and HOD. tests/login-polish.e2e.ts written, not run (the integrator runs it).
### 2026-12-07 cc/batch-H: ease-of-use pass for the HOD, principal and office Today pages
- Looked at (production build on a private local port, fictional personas hod/principal/admin, 390×844, 1366×768 and 1920×1080, full page): Today and every page reachable from the leaders' menus and Today, plus /subjects, /timetable/grid, /marks and /admin/pilot-health. No page overflowed horizontally. Before/after: docs/evidence/ease-of-use-leaders-2026-12-07/ (before/report.txt has the per-page overflow and small-target check).
- Fixed: (1) HOD and office Today now open with "Needs you today" (app/leadership/needs-you.tsx): students waiting to join (office also staff), HOD classes not marked today, each count with one button, then Weekly timetable, Class subjects and Internal marks (HOD) or Pilot health (office); these pages were not in the leaders' menus or on Today. Counts reuse sectionRequests, pendingStaffCount and the HOD attendance query (shared per request with React cache). (2) Attendance moved from the bottom of Today to directly under the focus slab (HOD and principal); the office's attendance-minimum setting moved inside the board, so panels no longer touch. (3) The welcome "Start here" steps moved below the daily work for leaders, as for teachers. (4) The office slab's "Open my queue" button was lime text on lime (the slab link colour overrode it): fixed. (5) The HOD slab's seven tool chips moved to a "More for your department" row at the bottom; "Innovation lab" moved off the principal and office slabs into their link lists (no link removed). (6) A two-column pair with an empty half (empty inbox) now spans the width. (7) HOD attendance said "every class has attendance" next to "no attendance recorded yet": now "No class held so far today is missing attendance." (8) Board report tables (department activity, course plans, department comparison, quality indicators) become labelled rows on phones instead of a sideways-scrolling box. (9) Leaders' Today uses up to 108rem on screens ≥ 100rem wide. (10) Weekly timetable grid: break columns show only their name (times stay for screen readers), so the header row is no longer ~170 px of run-together vertical text. (11) Attendance minimum input is 12rem wide, not full width. Tours for HOD and office gained a "Needs you today" step.
- Not fixed (reported): the laptop navigation rail cuts off its last items above the account card at 1366×768 (app/chrome.tsx / workspace-navigation, batch F's area); period-times editor repeats Name/Starts/Ends/Type labels on every row; approvals pages could not be judged with data beyond 3 fictional rows; leaders have no notification badge for waiting approvals in the menu (chrome.tsx).
- Observed (local PostgreSQL on 55448, migrate x2, NEXUS_DEMO_SEED=1 seed): lint clean, typecheck clean, build passed, node suite 788/788. Browser test tests/leader-today.e2e.ts written (390/1366/1920, order of panels, 44 px button, visible focus, queue button colour), not run here (integrator runs Playwright). Fictional pending join requests were inserted locally only for the "after" screenshots and deleted before the suite ran.
### 2026-12-07 cc/batch-G: ease-of-use pass for students and teachers (no migration)
- Method: production build on a private port, signed in as the fictional student and faculty personas (plain seed plus the local demo seed for realistic content), every page reachable from their menu and Today captured at 390×844 and 1366×768 by a node Playwright script that also measured page overflow, targets under 44 px and visible internal codes. Before/after pairs: docs/evidence/ease-of-use-student-teacher-2026-12-07.
- Fixed: (1) stat tiles split words mid-letter on phones ("Not starte d", "opportuniti es") — the student "At a glance" numbers are one row each on every screen and tiles wrap only at spaces; (2) "My week" on phones listed every class twice (a laptop-only "Other classes" list was shown because its module CSS overrode .only-laptop); (3) the raw time-zone code "Asia/Kolkata" removed from Today's classes, Timetable, course and assignment deadlines and the calendar subtitle (input labels for staff keep it); (4) campus notices moved from the bottom of student Today to the top of the second column; (5) tick boxes sit beside their words with a 44 px row (Settings, My learning, Sports, quiz options) — one :where() rule so class rules still win; (6) the breadcrumb back link reads "Today" instead of "Workspace" and is a 44 px target without moving the heading; (7) Help steps and .steps lists show their numbers again; (8) the teacher "Class attendance" fold keeps its triangle and no longer squeezes "· 1 below 75%" into a column; (9) students no longer see a meaningless "Published" tag on every course assignment; (10) "4 MiB" reads "4 MB" on teacher and student forms; (11) clearer mentoring empty states that say who assigns mentors; (12) tables inside scrolling regions no longer break words into letters (the course catalog was one letter per line on phones) and .stack grids no longer let a wide child widen the page; (13) unstyled Sports buttons use the house secondary button (44 px).
- Not changed (out of scope or other batches): app/chrome.tsx, navigation, login and the install banner (batch F; the banner still costs ~130 px above every phone page); the teacher Today "Record attendance for a class you held" form is open by default with full-width inputs on laptops; My learning tool links are 19 px tall inline links; phone timetable times are 24-hour while Today uses 12-hour.
- Observed: lint and typecheck clean; build passed; node suite 788/788 on a fresh local database (migrate x2, plain seed); overflow scan 0 px on every crawled page for student (84), faculty (92), admin (92) and HOD (70) page×viewport captures after the change. Browser tests touched: tests/release.e2e.ts (breadcrumb click scoped to the Breadcrumb navigation, link now "Today"), tests/course-delivery.e2e.ts and tests/demo/dec2.rehearsal.ts (file label "4 MB"); not run here (shared port).
- Follow-up after merging cc/batch-F: (1) Laptop menu: the whole rail now scrolls and the account card sits after the list (app/nexus.css: rail overflow-y auto, list no longer its own scroll box, no fade over the bottom items, account card pushed to the bottom with margin-top auto when there is room). Checked in a production build at 1280×720, 1366×768 and 1920×1080 (HOD and office): every menu item, tabbed in order, is inside the window and not under the account card; phones (390) unchanged. (2) Waiting-approvals badge: Student approvals (HOD and office) and Staff approvals (office) carry the waiting count with the Notices pattern (count as the link's description, "N waiting"; name unchanged). lib/student-admission.ts pendingStudentCount uses the approvals list's own rule and now also feeds Today's "Needs you today"; tests/pending-approvals-count.test.ts covers HOD and office equal to the list, principal, student, another college and an ended membership at 0. Screenshots: docs/evidence/ease-of-use-leaders-2026-12-07/rail/. Observed: lint, typecheck and build clean; node suite 793/793 on a freshly migrated and seeded local database (a second run on the reused database fails 7 unrelated tests on rows left by earlier runs, as noted before). tests/leader-today.e2e.ts gained the menu-reach and badge check (not run here).
### 2026-12-07 cc/batch-I: student and teacher polish leftovers (no migration)
- Fixed: (1) Teacher Today's "Class not in the queue? Record attendance for a class you held" fold is open only when the teacher has no class waiting in the attendance queue and no published (not cancelled) class on today's timetable; on laptops (≥ 55rem) its Subject, Date, Started at and Ended at fields sit in one row (subject twice as wide) with the button below; phones keep one column. (2) Times read the same everywhere a student or teacher looks: My week (phone day cards, laptop period headers, "Other classes") now uses the viewer's format like Today ("9:00 am–9:55 am" in the default en-IN) instead of a forced 24-hour clock; My learning study-plan blocks and "In your plan" use the same, via a new lib/locale-format.ts wallClock() for stored "HH:MM" values; a teacher's time-change proposals read "7 Dec 2026, 9:00 am" instead of "2026-12-07 09:00 · Asia/Kolkata". Input values (time and datetime-local), stored data and slot placement (still HH:MM 24-hour internally) are unchanged. (3) The header page name says "Courses" on course, course discussion and quiz pages and "Assignments" on assignment pages (Chrome gained an optional title; the menu highlight is unchanged). (4) Teacher Today's heading is "Good to see you, <first name>." (as for students) under "Good morning/afternoon/evening"; other roles unchanged. (5) My learning's four tool links are full-width 44 px rows (house .queue-detail-link) with the name over a short description.
- Decision: 12-hour am/pm comes from the default format (en-IN). A member who chose English (UK) or Kannada in Settings keeps that choice, consistently on every page; no format was forced over a member's own setting. Transport times (bus pickups, trip departures) still show 24-hour and were left to the transport module.
- Tests changed: tests/learning.e2e.ts ("Done: … at 7:30 pm") and tests/revision-evidence.e2e.ts ("In your plan: … at 7:15 pm"); tests that fill time inputs are unchanged; tests/class-subjects.e2e.ts and tests/launch-day.e2e.ts already open the held-class fold when it is closed.
- Evidence: docs/evidence/polish-i-2026-12-07/ (before-*/after-* for student and teacher Today, My week, a course and an assignment, plus student My learning, at 390×844 and 1366×768; after-faculty-held-class-form-*). Production build on a private port with fictional local records (a room, an assignment, three published classes today) inserted for the screenshots: no horizontal overflow on any capture; header shows Courses/Assignments; teacher h1 "Good to see you, Riya."; held-class fold closed with classes today, fields at x 309/702/904/1107 in one row at 1366 and stacked at 390.
- Observed (local PostgreSQL on 55449, fresh data directory, migrate x2, NEXUS_DEMO_SEED=1 seed): lint clean, typecheck clean, build passed, node suite 793/793. My learning tool rows measure 320×59 px at 390 with a visible focus outline. The open-by-default case (no queue, nothing today) was not exercised in a browser; it is the same condition with the timetable check added. Browser tests not run here (integrator runs Playwright).
### 2026-12-07 cc/batch-J: Start here can be hidden, teachers get the approvals badge, period times as a table (ID-019, DH-028; no migration)
- **Start here (app/experience/first-steps.tsx):** a "Got it, hide this" button hides the card for that member, college and role for good (other roles, members and colleges unaffected). Written by lib/guide.ts hideFirstSteps (Zod, transaction, active membership FOR SHARE, audit). Decision: no new table — the migration runner sorts names as text, so a db/1000_* file would run before db/960 on a fresh database, and guide_walkthrough / account_preference have CHECK constraints that would need a migration (and reusing the walkthrough row would also hide the tour). The choice is therefore the metadata-only audit event `guide.first_steps_hidden` on one of the member's memberships in that role; firstStepsHidden reads it through the audit_event_entity index. Marked as a `shortcut:` in code: move to a column if more per-role "seen" flags appear.
- **Approvals badge for teachers (app/chrome.tsx):** the Student approvals menu link now shows the waiting count for faculty too, using pendingStudentCount (the same rule as the approvals list: sections the teacher teaches or mentors).
- **Period times (app/timetable/grid):** on laptops a table with one header row (Name, Starts, Ends, Type); each field keeps its own label, visually hidden at ≥55rem and shown on the phone cards. The panel moved into the client form and keeps its open state, so after the first save it stays open with "Period times saved." (before, it folded shut and hid the confirmation).
- Tests: tests/first-steps.test.ts (new: hide saved per member and role, metadata-only audit; other college, role not held, bad input and ended membership refused with nothing written); tests/pending-approvals-count.test.ts (faculty count equals the list; other teacher, other college, ended membership); tests/timetable-grid.e2e.ts updated (confirmation visible and panel open after the first save; laptop column headers and labels) — written, not run here.
- Observed (own production server on 127.0.0.1:3105, local PostgreSQL 55450, NEXUS_DEMO_SEED=1, node Chromium script with service workers blocked; screenshots in docs/evidence/polish-j-2026-12-07, before-* and after-* at 390, 1366 and 1920): before, the faculty Student approvals link had no badge while the HOD's showed "1 waiting"; after, both show it. Saving the suggested period times on a phone kept the panel open with "Period times saved." and the summary "Saved for the whole college"; after reload it is folded. Laptop period table: one header row, 9 labelled Starts fields, Remove buttons 44 px, keyboard focus outline solid. Teacher clicked "Got it, hide this" (44 px): the card was gone and stayed gone after reload and at 1366. No horizontal overflow at any size. A first laptop pass squeezed Remove into a vertical word; fixed (no-wrap). lint and typecheck clean, build passed, node suite 796/796 on a fresh local database (migrate x2, seed). tests/first-steps.e2e.ts and tests/timetable-grid.e2e.ts written, not run here (integrator runs Playwright). Environment note: page crashes and "You are offline" pages during the run came from the machine's disk filling up (~15:00Z), not from the app.
### 2026-12-07 cc/batch-K: shared design-system pass (tokens and shared CSS; no migration, no new dependency)
- **Rules taken from reference products** (Stripe Apps empty-state pattern docs; Apple HIG accessibility and type; observed Linear/Stripe Dashboard conventions): (1) one card style everywhere: hairline border, one radius, a barely-there shadow, never a heavy lift; (2) a short type ramp where each size carries its own line height (12/13/15/16/18/22 px for interface text; display sizes only for page titles); (3) tabular figures wherever numbers are compared, numbers right-aligned in tables (`.num`); (4) an empty state says why it is empty in one plain sentence, has one mark and at most one next action whose words match the title, and is quiet (muted, no pattern fill); (5) secondary buttons are a white control on paper, calm, with the primary ink button as the only loud one; (6) the focus ring keeps the element's own shape (outline follows the radius) and is never removed; (7) 44 px minimum targets on laptops too, not only phones; (8) 16 px text in form fields on phones (iOS Safari zooms any field under 16 px on focus), hints in regular weight and muted, errors carry a mark as well as colour; (9) content arrives fast: one short fade, no staggered reveal; (10) every page header looks the same: breadcrumb, title, one readable line of context, a hairline before the content.
- **Changed:** app/tokens.css (type ramp `--text-xs…xl` with `--leading-*`, `--radius-card` = 18 px, softer `--elevation-panel`, `--motion-arrive` 200 ms); app/nexus.css (focus no longer rewrites border-radius, which squared off pill buttons and round avatars on focus; inline links get the outline without the halo; tabular-nums on data/output/badges/counts/number inputs; `.panel`, `.table-scroll`, `.metrics`, `.stat-tile`, `.record-cards`, first steps and the tour card share `--radius-card` and `--elevation-panel`; quieter `.empty-state` that also accepts `<p>` and an action; label hints; `p.error` mark; 16 px fields on phones; calm secondary buttons; `.num`; word values in stat tiles ("None yet") use the body face one size down via `data-kind="word"`; rail theme select, sign-out, workspace switch and the top search are 44 px on laptops; PageHeader (`.hero`) matches ExperienceHeading; a panel followed by a `.stack`/`.grid` keeps the section gap; app-main fade 420 ms + staggered delays → 200 ms); module card radii (attendance insights, marks, timetable, transport, attendance roll, home AURA inset) now use `--radius-card`; student Today and Timetable use the shared `.empty-state` instead of module-only empty styles.
- **Not done:** sticky table headers. Most tables sit inside `.table-scroll` (overflow-x auto), and a sticky `th` with a top offset inside a scroll box that does not scroll vertically is pushed down over the first rows; only a nested vertical scroll would make it work, which is worse on laptops. No page copy changed; no class that tests select on was renamed.
- **Observed (local PostgreSQL on 55451, migrate x2, NEXUS_DEMO_SEED=1 seed; production build on a private port):** lint clean, typecheck clean, build passed, node suite 793/793. Before/after screenshots at 390×844 and 1366×768 for student Today, Help, faculty Internal marks and office Today kept locally (not committed); 0 px horizontal overflow on all 10 checked pages at both sizes; laptop targets under 44 px went from 3 per page (theme select 36, sign out 40, search 42) to 0.
### 2026-12-07 cc/batch-L: student and teacher course flow polish, student To-do (no migration)
- Patterns adopted (from the products' public help pages as known to the team; no web fetch in this run): (1) Google Classroom To-do ("Assigned / Missing / Done", due-date groups with counts) → new student page /assignments "To-do" with Overdue, Due this week (next 7 days), Later and Done, each with a count; (2) Classroom's class page split into Stream / Classwork / People → a "Course sections" bar on the course page jumping to Classwork, People, Materials, Quizzes, Plan, Teams and Delivery log with counts (one page kept, so no deep links break); (3) Classroom's "Your work" card status (Assigned / Turned in / Missing / Graded) → a one-line status on the assignment page (To do + "Due in 3 days" / Submitted / Marked n of m / Missing) and the same tag on the student's course list; (4) Classroom's "+ Create" at the top of Classwork → "New assignment" at the top of the course page's Course assignments for teachers (course preselected); (5) Linear's "My issues" grouping with count badges and a collapsed completed group, plus a short confirmation after every write → Done is a collapsed group; create, publish and submit now redirect with ?done= and show the DoneNotice ("Draft saved…", "Assignment published…", "Work submitted…").
- Also: the assignment page's breadcrumb returns to its course (it pointed to Today labelled "Assignments"); the course page's "My courses" breadcrumb lands on the My courses list on Today; student Today's "My assignments" says how many are open and overdue and links to "Open To-do"; teachers opening /assignments go to the evaluation queue; other roles get 404.
- Data: lib/todo.ts is pure grouping over the existing lib/assignments.ts studentAssignmentSummaries (now also returns offering_id and the college time zone); no new query, no migration. tests/student-todo.test.ts: group boundaries, due phrases in the college time zone, and the source's denial paths (faculty, a student off the roster, another college, an ended membership) plus draft → week → done on submission.
- Observed (local PostgreSQL on 55452, migrate x2, NEXUS_DEMO_SEED=1 seed): lint and typecheck clean; build passed; tests/student-todo.test.ts 3/3; full node suite: see batch report. Walked student (Today, To-do, course, assignment, submit, /marks, attendance) and teacher (Today, course, create + publish from the course page, evaluation queue, /marks) in a production build at 390×844 and 1366×768 with an own Chromium script: no horizontal overflow on any of the 22 captures (docs/evidence/course-flow-polish-2026-12-07/). tests/course-flow-polish.e2e.ts written (both sizes, overflow, 44 px for the new section bar and To-do summary, visible focus, cards on phones/table on laptops, persistence and denial), not run here (integrator runs Playwright).
- Not done: the grading queue and /marks were reviewed and left as they are (status tabs with counts already match the pattern); the Stream (class announcements) has no data source per course yet; no "No due date" group because every assignment has a deadline.
### 2026-12-07 cc/batch-P: proctor diary, section parent–teacher meetings, anti-ragging (FC-031, DH-029, AD-036)
- **Built:** db/986 proctor_meeting and proctor_summary (meeting date, topic, agreed action, parent contact none/call/meeting/message, attendance present/recorded/subjects below and published-marks courses/low saved at save time; no phone numbers). db/988 parent_teacher_meeting and parent_teacher_outcome. db/990 ragging_committee_member, ragging_report, ragging_reporter (app role INSERT only), ragging_note, ragging_reveal, ragging_undertaking, and definer functions ragging_own_reports, ragging_reveal_reporter (checks a current principal, records reason and audit event) and ragging_revealed_reporters. Services lib/proctor-diary.ts, lib/parent-teacher.ts, lib/anti-ragging.ts; action app/actions/student-care.ts; pages /mentoring/diary, /mentoring/diary/[assignment] (print CSS), /mentoring/ptm, /cases/anti-ragging; links from /mentoring, /cases, HOD Today; PTM card on student Today.
- **Decisions:** anti-ragging uses its own tables rather than a case_record kind, because case_record requires opened_by and its readers name the opener; an anonymous report writes no audit event (an audit row names its actor and the office can search audit), the sealed ragging_reporter row is its record, and the committee sees only the date. The HOD reads the diary itself, not only the summary. Undertaking is one status per student (not per academic year).
- **Observed (local PostgreSQL 55456, migrate x2, NEXUS_DEMO_SEED=1 seed):** tests/student-care.test.ts 4/4 (wrong role, other college, ended membership, mentor of another student, teacher who does not mentor the section, HOD of another department, sealed table permission denied for the app role, reveal only by a current principal with a reason). Browser run of a node Playwright script on port 3111 at 390 and 1366 (HOD also 1920): flows completed, no horizontal overflow, no target under 44 px, visible focus; screenshots in docs/evidence/student-care-2026-12-07. tests/student-care.e2e.ts written, not run (integrator runs Playwright).
- Whole suite (batch P, fresh local database, migrate x2, seed): lint clean, typecheck clean, build passed, node 796/797; the one failure (tests/aura-assistant-gemini.test.ts, event draft "failed" instead of "prepared") passes 6/6 when run alone and touches no batch P file. A first run on the database reused after the screenshot run failed 18 tests on the fictional rows that run left (mentor pairing, section mentor, committee, reports); the screenshot data is not seeded anywhere.
### 2026-12-07 cc/batch-M: speed, offline and accessibility plumbing for a low-cost phone on patchy 4G (ID-021, no migration)
- **Method:** production build on a private port with a fictional demo seed; a node Chromium script signed in as the student, faculty and HOD personas at 390×844 with CPU throttling ×4 and DevTools "Slow 4G" (1.6 Mbps down, 150 ms RTT), a fresh browser cache per page (cold) then a repeat visit (warm). Times are wall clock from the tap; database queries were counted with a measurement-only preload that wraps `pg`'s query (not in the app). `/courses` and `/attendance` have no page of their own on this branch, so My learning (`/learning`), a course page (`/courses/[id]`) and `/timetable` (which holds My attendance) were measured.
- **Database queries per page load (deterministic), before → after:** student Today 32 → 25, /learning 21 → 18, /courses/[id] 21 → 18, /marks 15 → 12, /timetable 21 → 17, faculty Today 29 → 25, HOD Today 31 → 26. Cause: the session was read twice, the workspace list three times, preferences and the bus-route check twice per page. Fix: React `cache()` on `account`, `workspaces`, `localeChoice`, `transportRoutesPublished`, `pendingStudentCount` (one read per request; a no-op outside page renders, so node tests and server actions are unchanged). Chrome's consent check now joins its other reads (one database round trip fewer before any page shows) and student Today asks whether the walkthrough is due alongside its own reads.
- **Browser numbers (cold, before → after):** JS transferred 150–154 KB gzip on every page both times (about 113 KB is React and the Next.js router; the app's own shared code is about 35 KB; the offline plumbing adds under 2 KB); total transfer 377–415 KB. FCP 1.3–1.8 s before and 1.3–2.2 s after, LCP 1.7–2.2 s before and 1.7–2.6 s after, server TTFB 95–196 ms before and 100–281 ms after. The time differences are not attributable to the change: the after-runs ran with the shared 4-core machine at load average 16–23 while other batches built, and repeat runs moved by several hundred ms. In production each saved query is one database round trip, so the query cut is the reliable gain. Raw JSON in the batch's local evidence folder (not committed).
- **Not changed, reported:** no `loading.tsx` was added — every page renders its own Chrome (menu), so a route-level skeleton would blank the menu on each tap; instead a thin progress line shows from a link tap until the next page opens (appears only after 200 ms, static under reduced motion). The display font file is 128 KB because Bricolage is loaded with both `opsz` and `wdth` axes and is preloaded on every page; dropping an axis changes the headline look (batch K's area / founder decision).
- **Offline (public/sw.js, public/offline-copy.js, app/experience/offline-copies.tsx):** the worker still fetches every page from the network first. It now keeps the last copy of signed-in pages (never /login, /join, /consent, /api, /driver, any address with a file extension, or any export/download/files path) and hashed styles and fonts. Offline, a kept page opens read-only with "You're offline — showing what you saw at <time>"; its scripts are removed, so nothing in it runs against stale data, and a form in it shows "Nothing was sent". Pages opened inside the app send the worker a snapshot after they finish loading. Copies are wiped when the sign-in page opens (every sign-out and expired session lands there) and when Sign out or "End sessions on all devices" is pressed, even offline; a copy being written during a wipe is dropped. On a live page that loses its connection a calm note appears, and any form is stopped before it is sent (nothing typed is lost). The worker is registered with `updateViaCache: "none"` so it and its imported rules always update; cache names are kept across worker updates. Privacy decision recorded: this replaces the earlier rule "the worker never stores responses"; copies stay only on the signed-in person's own device and are wiped at every sign-out.
- **Accessibility:** axe-core (wcag2a/aa, wcag21a/aa and best-practice) on /login, /login/code, student Today, Timetable, Internal marks, My learning, Notices, faculty Today and Evaluation queue, HOD Today, at 390 and 1366, light and dark, reduced motion: 0 violations, no horizontal overflow. Skip link, one main landmark per page, heading order and status-chip contrast already pass; nothing needed fixing. New notes use role status (alert when a form was stopped) and never take a tap.
- **Observed:** lint clean; typecheck clean; build passed; tests/offline-copy.test.ts 4/4; node suite 797/797 on a fresh local database (migrate ×2, NEXUS_DEMO_SEED=1 seed; a first database was stopped mid-run by the shared machine and its leftover rows failed 4 unrelated tests, identically with this batch's lib changes reverted). The offline flow was checked with a Chromium script at 390 and 1366 (copy with dated note after a full load and after an in-app navigation; form in a copy and on a live page stopped with the message; a page never opened gets the plain offline page; sign-out online and offline leaves no copies; after sign-out the old page gives the plain offline page). Browser tests written, not run here: tests/offline-speed.e2e.ts (390 and 1366, plus the progress line) and tests/app-shell.e2e.ts updated for the new cache rules.
- **Risks / open:** a copy is a snapshot of what that person saw and can be up to the age shown in its note; a shared phone that is never signed out keeps the last person's copies (as it keeps their live session). Copies of a page with menus that need scripts (More sheet, search) are read-only. Search-only changes inside the app (for example the timetable's day arrows) are kept only when a link changed the address.
### 2026-12-07 cc/batch-O: staff leave, class cover and term end (DH-032, DH-033, DH-034, db/977)
- Problem (gap audit): no staff leave beyond a letter draft; classes could only be moved in time, never handed to another teacher; every weekly series ran a fixed 16 weeks and holidays never cancelled classes.
- Built: /leave (menu "Leave", Services group, for faculty, HOD and principal). A teacher asks for leave (kind from the college's list, first and last day, half day, reason) and sees each request with the classes in those dates and who covers them. The HOD of the teacher's department (owning most of their subjects) approves or declines with a note; leave over the college's threshold then goes to the principal. The office or principal edits kinds and threshold (built-in casual / on duty / earned / other and "more than 3 days", shown as unconfirmed suggestions until saved). HOD sees the department's week (cards on phones, teacher × day table on laptops), can record a single absence, and picks substitutes on /leave/cover: only department teachers free at that time (no class of their own by the timetable grid's clash query, now exported as firstClash; no other cover; not on leave). The substitute gets an in-app notice (kind "cover", always on), sees the class on Today and the timetable ("You are covering for …") and may record attendance for that class only while the cover stands; the class's students see "Taken by …". Term end per term on the weekly timetable page (office or HOD); new weekly classes run to the term end and skip holidays (16 weeks only while no term end is recorded); saving a term end or publishing a holiday cancels classes without attendance after it / on it (drafts removed), audited as class.calendar_cancelled with no per-class alert; classes with attendance are never touched; cancelled classes have no marks, so attendance percentages (attendance_standing views) are unchanged.
- db/977: academic_term.ends_on; staff_leave_policy; staff_leave; class_substitution (one active per class).
- Test change: tests/work-closing.test.ts now publishes an event, not a holiday, for "today": a holiday today would now cancel every class today that has no attendance.
- Observed (local PostgreSQL on 55455, migrate x2, seed): lint and typecheck clean; build passed; node suite 798/798 (tests/staff-leave.test.ts 5/5: wrong role, other college, ended HOD seat, another department's HOD, substitute denied for an uncovered class, after the cover ends and from another college; term end and holiday cancellations keep the held class and attendance_standing counts only it). The browser flow of tests/staff-leave.e2e.ts was run with a node Chromium script against a production server on port 3110 at 390×844 and 1366×768 (request, approve, week, cover, substitute timetable, student "Taken by", no horizontal overflow): passed; screenshots in docs/evidence/staff-leave-2026-12-07/. The e2e file itself is for the integrator.
- Open / founder decisions: leave kinds, the principal threshold (3 days) and whether HODs may set term ends are unconfirmed defaults; no leave balances or entitlements; half day does not say morning or afternoon (all classes that day are listed); a teacher's department is inferred from their subjects (a teacher with none cannot ask yet); withdrawing a holiday does not restore cancelled classes; one term end per term (no academic-year date); a substitute's cover is not seen by the timetable grid's clash check when new classes are drafted later.
### 2026-12-07 cc/batch-N: SEE eligibility, attendance condonation and fee due reminders (migrations 970, 971)
- Built: /eligibility (linked from /exams, /marks, student and principal attendance, HOD Needs you today). Read model per offering: published internal marks (weighted when every assessment has a weight) as a share and scaled to the scheme's CIE maximum; attendance after approved exceptions and excused bus delays (shared SQL now exported from lib/attendance-exceptions.ts); verdict eligible / not eligible / condonation possible with a plain reason and next step. Values per scheme in db/970, seeded only for the fictional scheme as CIE 40% of 50, attendance 85%, band 75–85%, unconfirmed. Condonation request (student or mentor), HOD recommend/decline, principal approve/decline, all with reasons. HOD freeze: transactional, audited, snapshot kept, students still waiting on condonation frozen as not eligible, not-eligible students written to the course's published external sittings via lib/exams.ts writeRegistrations (recordRegistration now uses the same writer and refuses to register a frozen not-eligible student). Private CSV for the HOD and the class's teachers. Fee due reminders (db/971): definer function run hourly by nexus_worker; approved, not fully reconciled fees; 3 days before and on the day; inbox kind "fee" and phone kind "fee", both mutable; status only, link to /fees.
- Observed (local PostgreSQL, migrate x2, NEXUS_DEMO_SEED=1 seed): lint clean, typecheck clean, build passed; tests/see-eligibility.test.ts 6/6, tests/worker-fee-reminders.test.ts 2/2; full node suite 801/801 on a fresh local database (port 55494, migrate x2, seed) after adding the fee schedule to tests/worker-schedules.test.ts and the fee phone kind to tests/notification-delivery.test.ts. A reused database left rows from interrupted runs that failed unrelated tests; a fresh one is the reliable baseline. Browser check on a production server (port 3109, own Chromium script): student, HOD, principal and teacher pages at 390×844 and 1366×768 with no horizontal overflow (scrollWidth equals viewport on all 14 captures); CSV 200 private no-store for the HOD, 404 for a student. Screenshots: docs/evidence/see-eligibility-2026-12-07. tests/see-eligibility.e2e.ts written, not run here.
- Open founder/college decisions: the CIE maximum and minimum share, the attendance minimum and condonation band per scheme (unconfirmed); whether a condonation needs a fee or form; the 3-day fee reminder window (fixed in db/971); whether a frozen list may ever be reopened (no unfreeze exists); whether a student with no internal marks or attendance yet should be frozen as not eligible (today: yes, with that reason).
### 2026-12-07 cc/batch-R: follow-up fixes (ID-016, ID-019, DH-029, DH-033, DH-034; db/994, db/996)
- **Start here (ID-019):** the hidden choice moved from reading `guide.first_steps_hidden` audit events into its own table `guide_first_steps` (institution, account, role; SELECT/INSERT for nexus_app), with a backfill from the existing audit events so nobody sees the card again. The audit event is still written, once (hiding twice is a no-op). tests/first-steps.test.ts and tests/first-steps.e2e.ts cleanup updated.
- **Parent–teacher meetings (DH-029):** db/996 adds changed_at, cancelled_at/by and cancel_reason. editParentMeeting and cancelParentMeeting (same class mentor / HOD rule as scheduling, membership FOR SHARE, meeting FOR UPDATE) work only before the start and not after a cancel; audits ptm.changed / ptm.cancelled with no content. Students see "Time changed" or "Cancelled" with the reason on Today and /mentoring/ptm; outcomes cannot be recorded on a cancelled meeting. Cancel confirms with ?done=cancelled.
- **Class cover (DH-033):** while a cover stands, the absent teacher's attendance write is refused ("Another teacher is covering this class…") and the timetable hides their form; once the cover ends they can correct it again. firstClash counts a teacher's active cover as their busy time (also tightens the cover plan's "free teachers").
- **Print:** the install banner and the offline note/progress line are hidden under `@media print` in their own CSS modules.
- **Withdrawn holiday (DH-034):** the office page shows, for 30 days after a holiday is withdrawn, the future classes it cancelled that are still cancelled (skipping days inside another published holiday), with a plain "add them back on the timetable" note. Read only.
- **Observed (local PostgreSQL on 55458, migrate x2, NEXUS_DEMO_SEED=1 seed):** lint clean, typecheck clean, build passed. tests/first-steps.test.ts 2/2, tests/student-care.test.ts 5/5 (new: wrong role, other college, ended membership, teacher not mentoring the section, another section's meeting, past time, after start, after cancel), tests/staff-leave.test.ts 5/5 (new: absent teacher refused during cover; firstClash finds the cover, fails without the fix; withdrawn-holiday list shown to the office only). Full node suite 820/821: the one failure, tests/worker-schedules.test.ts "an admin cancels a running job", is order-sensitive on a reused database (24 earlier queued jobs left by other suites push its job out of the overview's LIMIT 10); it touches no batch R file. Chromium script on a production build (port 3113) at 390×844 and 1366×768: change then cancel a PTM, student sees Time changed then Cancelled with reason, no horizontal overflow, install banner `display:none` in print media; screenshots in docs/evidence/batch-r-2026-12-07. tests/ptm-changes.e2e.ts written (not run); tests/student-care.e2e.ts now scopes the schedule form (the new collapsed change forms reuse its labels).
- **Open:** no screenshot of the withdrawn-holiday note (no data in the seed); the 30-day window for that note is a product choice.
### 2026-12-07 cc/batch-Q: lab records and the course file (db/991, db/992)
- Problem (gap audit): lab batches and a `lab` CIE kind existed but no experiment-wise lab record; lesson plan, delivery, materials, outcomes, the CIE plan and internal marks sat on separate pages with no single course file or HOD sign-off.
- Built: /marks/lab (linked from /marks and the course page). A current teacher of an offering lists numbered experiments, sets conduct/record/viva maximums per offering (until saved, an unconfirmed default 10/10/5 is shown with the label "Default, not confirmed by the college"), picks an experiment and a lab batch (or the whole class) and marks each student (halves, AB for absent; cards with large inputs on phones, a table on laptops, Enter moves to the next box). A students × experiments record shows per-student totals (marked experiments only, absent = 0). "Copy totals into internal marks" scales each total to the approved CIE plan's Lab work component and saves it as a draft internal assessment of that name through lib/internal-marks (createAssessment + saveMarks, no edits to that module); publishing stays on /marks. Students see their own experiment-wise record. /courses/[id]/file: read-only, printable (print CSS hides the app chrome and prints real tables) course file of the plan with coverage, delivery log, materials, approved outcomes with mapping and attainment, the approved CIE plan, internal marks summary (teachers: drafts too; HOD: published only), lab experiments and HOD sign-offs. Only the offering's current teachers and the head of its department can open it (404 for everyone else); the HOD adds dated sign-off notes (kept as history, audited as course_file.signed_off with metadata only). HOD finds all department course files in a new "Course files" panel on /marks.
- db/991: lab_record_scheme, lab_experiment, lab_experiment_mark. db/992: course_file_signoff.
- Observed (local PostgreSQL on 55457, migrate x2, seed): lint and typecheck clean; build passed; tests/lab-records.test.ts 4/4 and tests/course-file.test.ts 2/2 (wrong role, other college, ended membership, a teacher not on the offering, another department's offering, student denied); full node suite 825/826, the one failure is tests/worker-schedules.test.ts "an admin cancels a running job", which also fails on this database with none of this batch's uncommitted changes and touches no code from this batch. Browser flow run with a node Chromium script against a production server on port 3112 at 390×844 and 1366×768: add experiment, save marks, student record, course file as teacher, 404 for a student, HOD sign-off, print media; no horizontal overflow on any capture. Screenshots in docs/evidence/batch-q-2026-12-07/. tests/lab-records.e2e.ts and tests/course-file.e2e.ts are for the integrator.
- Open / founder decisions: the 10/10/5 lab maximums; whether lab totals should average over marked experiments (today) or count unmarked ones as 0; rounding to the nearest half mark when scaling into CIE; whether lab marks need a correction trail after copying (today they are overwritten in place; the copied internal assessment keeps its own revision trail once published); no registry ID was assigned (no matching entry found).

### 2026-12-07 cc/int-wave4: integration of batches I–R (CC-A)
- Merged I, J, K, L, M, N, O, P (wave 3) and Q, R on top of cc/int-wave2. Conflicts resolved by hand: app/chrome.tsx (M consent check + J teacher badge), app/timetable/grid/page.tsx (O term-end panel + J periods form), notification kinds (N fee + O cover), dependencies doc. Batch O's registry IDs renumbered DH-029..031 → DH-032..034 (DH-029 is P's PTM row).
- Fix found in integration: the Automation Centre listed only the 10 oldest queued/running jobs, so a running job could disappear behind queued ones; running jobs now list first (lib/automation.ts).
- Full fresh-database CI (migrate twice + seed, lint, typecheck, build, node 827/827, Playwright 293 passed / 24 skipped with 2 failures, transport 13/13, tutor 1/1). The 2 failures were test-order assumptions (lab-records alert locator collided with the route announcer; first-steps assumed the demo teacher had no published notice). Both fixed and passing 2/2 on the post-run database.
- Migrations added in this wave (all add-only): 970, 971, 977, 986, 988, 990, 991, 992, 994, 996. Nothing pushed, deployed or migrated on the hosted database.
