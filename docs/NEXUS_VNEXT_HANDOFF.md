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
