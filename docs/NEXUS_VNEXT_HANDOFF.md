# NEXUS VNext — reliability-first handoff (2026-12-14)

## Baseline and limits
Candidate: claude/project-thread-xd3qn5 at d0349ae6262dcb54f8f1129a22ddb852b8d342ff; main c0902ae is older. Confirm active deployment SHA and branch ownership before any merge. No production access, credentials, real student data, or provider calls used here. Registry at candidate: 497 capabilities; registry testing statuses are claims scoped to the listed evidence, not production certification.

## First increment
- Page discovery matches label, hint and group, with exact label priority; only supplied role-scoped items can appear. This is not a replacement for server authorization.
- Secondary menu copy no longer promises that every page opens or works. It does not yet gate individual capabilities.
- Plain-language crawler excludes explicit download links and notice download endpoints. Notice download authorization and content behavior are unchanged. This is a test harness repair, not evidence of product readiness.
- Unit tests for discovery added. Run Node 24, npm ci, double migrations, fictional seed, lint, typecheck, build, npm test and relevant Playwright before declaring verified.

## Release blockers
[Dec 12 CI](https://github.com/obsidianlabsglobal-code/College-os-SIT/actions/runs/48923927406), SHA 4faa427 (parent of candidate): ordinary e2e 301 pass, 5 fail, 23 skip. Separate transport 13 pass/1 skip; live transport 1 pass; tutor 1 pass.
1. attendance-insights.e2e.ts:58 — expected Below 75% not found. Inspect current policy, test data and rendering; never hardcode policy.
2. course-delivery.e2e.ts:44 — material upload locator timed out. Verify accessible label and actual file persistence/download; distinguish copy mismatch from broken workflow.
3. plain-language.e2e.ts:38 — HOD/principal crawler followed notice attachment and browser began download. Candidate repair here, rerun both roles; do not skip valid HTML routes.
4. ventures.e2e.ts:94 — incubation application action not found after save and reload. Check approval, eligibility, state transition and permissions.
Reproduce on the pinned candidate before assigning root causes. No test results for this increment yet.

## Next work in Codex
P0: confirm deployment baseline; run focused failing cases on fresh fictional DB. Build a feature evidence matrix: ID, role, action, route, service, persisted outcome, authorization denial, error/retry, configuration, live provider, hosted evidence, owner approval. Distinguish hidden, unavailable, simulated, configured, verified and approved. Never infer readiness from route existence. Do not weaken server-side scope.
P1: fix critical daily journeys, consolidate student and faculty navigation, design and test flagship vertical slice at 390 and 1366 px; preserve existing paths and roles. Apply M1–M10 (first principles, JTBD, Pareto, cognitive load, systems, failure analysis, benchmarking, heuristics, experiments, optimization). Use real outcomes and screenshots with fictional data.
P2: integrations: inventory existing AI and messaging adapters before adding anything. Candidate already has Anthropic/Gemini/test providers, Resend/console mail, transport adapters and phone alert infrastructure; real availability not established. Consider calendar export/read-only import, Drive file linking, approved opportunity feeds and AION continuity only after approval, minimum scope, data handling review, quotas, revocation, fallback and integration tests. Separate personal dev connectors from institutional production credentials. Keep external transfers off by default; no paid services or real data without authorization.
No production deploy, no merge to main, no migration edits, no real records. Preserve a reviewable branch and report all blockers.

## Institution-wide scope
Read [NEXUS_INSTITUTION_WORKSPACES.md](NEXUS_INSTITUTION_WORKSPACES.md) for the founder's expanded specialist, management, office, laboratory, library, sports and other campus requirements. Reconcile existing domain grants and preserve scope; prioritize verified workflows over new screens. This is a requirements roadmap, not evidence of implementation.

## December 14 checkpoint from 14541510 — verification pending
- 497 registry rows represented 496 unique IDs. Kept the DH-028 entry covering term end, holidays and the 16-week fallback (see seriesWeeks and usableSlots). All original IDs remain.
- Student Today (SA-001/011/018) showed “You’re caught up” with missed coursework. Fictional baseline captures at [390](evidence/vnext-20261214/before-missed-390.png) and [1366](evidence/vnext-20261214/before-missed-1366.png). Revised the mobile header, added a direct overdue link and relative deadlines, and bounded materials to four in SQL. AURA due answers now link to To-do. Assignment capability uses the institution time zone. No new dependencies, grants, model calls or migrations.
- Node 24, PostgreSQL 18, fictional seed, migrations twice and production npm audit passed. First build failed on single-link $eval. After $$eval the baseline production build passed. Browser reproduction before remaining fixes showed 85% rather than assumed 75%, expanded file label and private sharing after premature reload. Mentoring passed. Student crawl interrupted, other roles pending.
- Test changes set an explicit fixture override, check current file label and accept list, and wait for the sharing state. Keep the independent default policy tests. No change to policy or publication authority.
- Founder requested immediate checkpoint. Rerun lint, typecheck, build, npm test, then Playwright academic-day, attendance-insights, course-delivery, ask-aura, ventures, plain-language and the student home release test on clean fictional data. Compare phone and desktop with the baseline before accepting. No hosted or user validation.

### Verification follow-up to 69e090ba

- Fixed the CI TypeScript failure by checking the AURA tool actually has a runnable method before calling it. Student and HOD attendance screenshots initially matched multiple panels. Exact accessible names now select the intended regions without changing assertions or policy.
- Production build, lint and typecheck passed locally. After the final locator edits, repeated typecheck and lint on both edited tests successfully. On a fresh fictional PostgreSQL 18 database after two migration passes and seed, all 12 focused tests passed (ask-aura, study-materials, attendance-insights and ventures). Earlier broader run had 909 passes, five skips and zero failures. Backup and restore remain unverified.
- Compare missed work at [320](evidence/vnext-20261214/after-missed-320.png), [390](evidence/vnext-20261214/after-missed-390.png) and [1366](evidence/vnext-20261214/after-missed-1366.png) with the baseline above. The overdue action is visible. The install prompt can overlap lower content until dismissed. See also [attendance](evidence/vnext-20261214/attendance-student-390.png) and [course materials](evidence/vnext-20261214/course-student-390.png).
- Final production Chromium run passed 9/9 in 3.7 minutes. Covered timetable and attendance correction, missed work, sourced AURA answers, six-role attendance, course publication, HOD and principal language checks, responsive keyboard and reduced-motion navigation, and [incubation and disclosure](evidence/vnext-20261214/venture-student.png). This is targeted local evidence only. Full hosted CI, deployment and user validation are separate gates.
