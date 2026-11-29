# NEXUS master feature registry

This register preserves founder requirements across releases. Each ID identifies one capability. Keep IDs stable when names, waves or owners change. A row inherits its domain, intended users, problem, permission, data, related modules, workflow, dependencies, AURA family, wave, priority, uncertainty and source from the block above it unless the row specifies an override. The action column defines what the user must actually accomplish. The accountable engineering owner is unassigned unless explicitly recorded. Obsidian Labs owns the product vision.

Status vocabulary: Proposed, Researching, Designed, In development, Implemented, Tested, Hosted, User-validated, Production-ready, Blocked, Explicitly deprecated. “Tested” applies only to the scope described and the named revision. Hosted acceptance, institutional validation and production readiness each require separate evidence. Proposed rows have founder requirement evidence only. Designed rows have the cited specification. No SIT participation, approved policy or external integration is inferred.

Evidence keys: **R** = Release 1 at e5d507d, app/, lib/, db/000–006, tests/workflow.test.ts and the Release 1 cases in tests/release.e2e.ts. **X** = experience at f9a24f5, app/chrome.tsx, app/workspace-navigation.tsx and browser workspace tests. **C** = CLUBVERSE at cd872a5, db/007–008, lib/clubverse.ts, tests/clubverse.test.ts and Chromium club journey. **A** = deterministic AURA at 605b3c3, db/009, lib/aura/tasks.ts, tests/aura.test.ts and Chromium confirmation journey. **T** = TRANSPORT_PRODUCT_SPEC.md and companion transport designs, with no operational fleet evidence. **S** = CLUBVERSE_NEXT_SLICES.md, proposed slice designs. **L** = INNOVATION_LAB.md, hypotheses only. **P** = founder-reported prior prototype, port suitability and source availability unverified. **F** = founder directive, no implementation evidence. Experience, CLUBVERSE and deterministic AURA are cumulative on integration. **W2** = separate feature/academic-course-workspaces commit 584c31c, app/courses/[id]/page.tsx, lib/assignments.ts, roster-revocation and Chromium course tests. **FQ** = separate feature/faculty-command-center branch, lib/faculty.ts, app/faculty/, app/grading/page.tsx, tests/faculty.test.ts and tests/faculty.e2e.ts, verified with fictional and labelled synthetic records only. A status on a feature branch does not imply inclusion on integration or main.

Priority notation: P0 hosted acceptance, P1 connected daily workflows, P2 specializations and experiments. Wave numbers refer to [delivery dependencies](NEXUS_IMPLEMENTATION_DEPENDENCIES.md). Default decision for all proposed work: validate the institutional owner, data provenance and success criteria before deployment. AI is optional for ordinary workflows. Human authority governs grades, credentials, spending and access changes.

### Acceptance and measurement

Each row’s action specifies its expected outcome. Verify positive completion and relevant denial, stale state, rollback, retry and mobile behavior using the domain workflow and data in its block. Compare task completion, elapsed time, error/rework and authorization failures with the current workflow where measurable. Pilot baselines remain unmeasured unless the linked evidence says otherwise. Proposed capabilities have acceptance criteria awaiting refinement with the domain owner. Locally tested, CI verified, hosted verified, user-validated and production-approved are distinct evidence levels.

**B** = feature/campus-resource-booking, db/010_resource_booking.sql, lib/resource-booking.ts, tests/resource-booking.test.ts and tests/resource-booking.e2e.ts. See [booking behavior and verification measures](RESOURCE_BOOKING.md). No booking is represented as deployed.

## Identity, delivery and trust

Domain: shared foundation. Users: all institutional participants and authorized operators. Problem: fragmented identities and unsafe access. Resolve account → institution → active post → scoped operation and audit. Data: session, membership, roster, institution, grant, policy, migration ledger. Depends on PostgreSQL and authorized identity provisioning. All modules consume these controls. W1/P0, founder §§1–2, 14 and release directives.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| ID-001 | Authentication and sessions | Sign in and sign out with Better Auth and restricted runtime credentials. | Tested | R |
| ID-002 | Multiple institutional roles | Select a currently held workspace; identify a person independently of post. | Tested | R/X |
| ID-003 | Persistent workspace preference | Return to a still-authorized prior selection. | Tested | X |
| ID-004 | Institutional isolation | Deny unrelated tenant and section records on server reads and writes. | Tested | R/C |
| ID-005 | Accessible navigation | Navigate by role at desktop and mobile widths with keyboard and reduced motion. | Tested | X |
| ID-006 | Transactional audit | Record consequential changes and roll back writes on audit failure. | Tested | R/C/A |
| ID-007 | Hosted staging acceptance | Exercise five roles, redeploy, verify previous work and recover from backup on authorized hosts. | Blocked | DEPLOYMENT.md; provider access missing |
| ID-008 | Scoped specialist posts | Delegate class coordinator, academic mentor, specialist office and resource custodian duties for a defined scope. | Tested | lib/delegation.ts; tests/delegation-certificates.test.ts, tests/delegation-certificates.e2e.ts; posts: class coordinator = section mentor who approves the section's students (lib/student-admission.ts, tests/pilot-access.test.ts), academic mentor (FC-016), specialist office duties by delegation (lib/delegation.ts), resource custodian with an end date (lib/resource-booking.ts, tests/resource-booking.test.ts) |
| ID-009 | Account lifecycle | Provision, suspend and offboard accounts with traceable effects on grants. | Tested (import, approval, office offboard and a scheduled end of access the worker carries out; no temporary suspension) | db/070, lib/roster-import.ts, lib/student-admission.ts, lib/auth.ts, lib/email, lib/consent.ts, app/admin/roster-import, app/join/student, app/approvals/students, app/login/code, app/consent; tests/pilot-access.test.ts, tests/pilot-access.e2e.ts, db/103, lib/lifecycle.ts (scheduled end of access run by the worker), tests/lifecycle.test.ts |
| ID-010 | Privacy and retention | Define access, deletion, backups and retention per record class and institution. | Tested (versioned privacy notice an institution can require, with acceptance records; hourly worker clean-up of short-lived personal data with periods in docs/PRIVACY_RETENTION.md; no backups or per-college periods) | db/070, lib/roster-import.ts, lib/student-admission.ts, lib/auth.ts, lib/email, lib/consent.ts, app/admin/roster-import, app/join/student, app/approvals/students, app/login/code, app/consent; tests/pilot-access.test.ts, tests/pilot-access.e2e.ts, db/102, lib/retention.ts, tests/retention.test.ts |
| ID-011 | Institution and campus configuration | Configure campuses, departments, branding, program, scheme, locale and academic year per tenant. | Tested (campuses, short name and academic year by the office, alongside the existing departments, schemes and terms; English only; no logo) | db/101, lib/institution-profile.ts, app/admin; tests/institution-profile.test.ts, tests/institution-profile.e2e.ts |
| ID-012 | Approved imports and exports | Validate source authority, preview changes and reconcile batch outcomes across systems. | Tested (teacher and student CSV imports with a stored dry run and per-row errors; audited office exports of students and attendance; no reconciliation with outside systems) | db/070, lib/roster-import.ts, lib/student-admission.ts, lib/auth.ts, lib/email, lib/consent.ts, app/admin/roster-import, app/join/student, app/approvals/students, app/login/code, app/consent; tests/pilot-access.test.ts, tests/pilot-access.e2e.ts, lib/exports.ts officeExport, tests/office-export.test.ts, tests/office-export.e2e.ts |
| ID-013 | Institution adoption and onboarding | Assess replacement, integration and overlay options with institutional owners; train and support staff. | Tested (an eight-step setup checklist on Pilot health, each step read from the college's records; the adoption assessment and staff training are human work) | lib/pilot-health.ts, app/admin/pilot-health; tests/pilot-health.test.ts |
| ID-014 | Universal search | One search bar on every page, with typo tolerance, an office-editable synonym list, intent shortcuts, grouped results, "Did you mean" and recent searches; every result re-checked by its access rule (founder ask via coordinator, 2026-11-28). | Tested | db/082, lib/search.ts, app/search, app/experience/global-search.tsx; tests/search.test.ts, tests/search.e2e.ts; bus routes through the transport catalog's access rule (lib/search.ts, tests/search-transport.test.ts) |
| ID-015 | Phone and laptop layouts | Mobile-first and laptop first-class: 390 px and 1366×768 (1920 for office and HOD dashboards) without overflow, cards on phones, tables, side navigation and visible focus on laptops, 44 px touch targets (founder rule via coordinator, 2026-11-28). | Tested (no sideways scroll and every page answers for each role's main pages at 390 px and 1366×768, office and HOD also at 1920; side navigation and full-width header on laptop; two-column queue/detail views not built yet) | app/styles.css; tests/layout-sweep.e2e.ts, tests/search.e2e.ts, tests/install.e2e.ts |
| ID-016 | App install | Android APK as a Trusted Web Activity (assetlinks from an env var), iPhone Add to Home Screen with web push, a Get-the-app page by device, and an install banner shown on each browser visit until installed; free tools only (founder ask via coordinator, 2026-11-28). | Tested (assetlinks from env, Get-the-app page by device, per-visit banner hidden in the installed app, APK steps documented; WebKit runs configured but not run in the sandbox; no APK built yet) | app/.well-known/assetlinks.json, app/get-app, app/experience/install-banner.tsx, docs/DEPLOYMENT.md; tests/install.test.ts, tests/install.e2e.ts |

## Student Life · academics

Students locate authoritative course work and deadlines for their enrollment. Start at workspace → select course or record → act → inspect result. Only current tenant and roster grant reads. Personal assessments remain student-specific. Data: academic catalog, scheme, term, section, roster, assessments and teaching materials. Related faculty and exam services. W2/P1 except Release 1 evidence (W1/P0). Student learning assistant optional. Founder §3 and assignment milestone.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| SA-001 | Student dashboard | Open the earliest outstanding assignment, own published feedback, or active courses from the student workspace. Navigate directly to eligible notices, community and service workflows. | Tested | R/X and [Student Today evidence](evidence/student-today/README.md) |
| SA-002 | Course directory | Browse institution-published catalog entries with visibility rules. | Tested | lib/catalog.ts courseCatalog, app/catalog; tests/learning-records.test.ts, tests/learning-records.e2e.ts, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| SA-003 | Enrolled course workspaces | Open a roster-scoped offering and its assigned coursework. | Tested | W2 |
| SA-004 | Academic schemes and terms | Read the offering’s current scheme and term. Cohort-specific eligibility policy remains a separate requirement. | Tested | W2 |
| SA-005 | Attendance records | Read own recorded marks and request a correction of an absent mark (SA-021). | Tested | [Academic day](ACADEMIC_DAY.md), tests/learning-records.test.ts, tests/learning-records.e2e.ts |
| SA-006 | Attendance percentage | Calculate from own present and recorded marks, with the approved attendance policy and HOD-approved leave exceptions. | Tested | [Academic day](ACADEMIC_DAY.md), db/086, lib/attendance-exceptions.ts, app/attendance-exceptions; tests/academic-day.test.ts, tests/attendance-exceptions.test.ts, tests/attendance-exceptions.e2e.ts |
| SA-007 | Attendance eligibility | Explain eligibility with verified scheme and policy version. | Tested | lib/policies.ts attendanceEligibility, lib/attendance-exceptions.ts, app/timetable, app/attendance-exceptions; tests/policies-cases.test.ts, tests/attendance-exceptions.test.ts, tests/attendance-exceptions.e2e.ts; scheme minimums: db/106, app/policies, tests/attendance-scheme-rules.test.ts, tests/attendance-scheme-rules.e2e.ts |
| SA-008 | Attendance what-if planning | Compare recorded marks and hypothetical future counts with the offering’s optional, sourced advisory target. | Tested | [Academic day](ACADEMIC_DAY.md) |
| SA-009 | Timetable | View published whole-section sessions by day or week. Lab subgroup scheduling remains planned. | Tested | [Academic day](ACADEMIC_DAY.md); lab batches: db/108, lib/lab-batches.ts, app/timetable/lab-batches.tsx; tests/lab-batches.test.ts, tests/lab-batches.e2e.ts |
| SA-010 | Academic calendar | Filter institution and course dates and deadlines. | Tested | lib/calendar.ts, app/calendar; tests/learning-records.test.ts, tests/learning-records.e2e.ts, lib/calendar.ts calendarEntries, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| SA-011 | Assignments | Open a published assignment from an enrolled offering. | Tested | R |
| SA-012 | Submissions | Submit on time once, with an allowed private attachment or text. | Tested | R |
| SA-013 | Grades | Read own published score and authorized corrections. | Tested | R |
| SA-014 | Feedback | Read own published feedback while draft grades remain private. | Tested | R |
| SA-015 | Internal examinations | Find CIE dates, components, eligibility and approved information. | Tested (published internal sittings with room and invigilator, and the student's attendance standing against the approved policy beside each; no assessment components) | db/023, lib/exams.ts, app/exams; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts |
| SA-016 | External examinations | Find authorized SEE schedule, registration and official sources. | Tested | db/023, lib/exams.ts, app/exams; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts, db/104 registration recorded by the exam cell and shown to the student |
| SA-017 | Assessment history | Inspect a chronological cross-course assessment record. | Tested | lib/assignments.ts assessmentHistory, app/history; tests/history.test.ts, tests/operations.e2e.ts |
| SA-018 | Course resources | Retrieve current authorized course material and versions. | Tested | db/021, lib/course-delivery.ts, app/resources; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts |
| SA-019 | Learning progress | Inspect concept-level evidence and its limitations. | Tested (the student's own per-outcome evidence with its limits stated) | db/034, lib/outcomes.ts, app/outcomes; tests/outcomes.test.ts, tests/outcomes.e2e.ts |
| SA-020 | Academic announcements | Read published notices in the eligible audience. | Tested | R |
| SA-021 | Attendance correction workflow | Challenge a record and receive a traceable authorized decision. | Tested | db/020_attendance_correction.sql, lib/corrections.ts, app/timetable; tests/learning-records.test.ts, tests/learning-records.e2e.ts |
| SA-022 | Academic reports and exports | Download an authorized, scheme-aware record with source references. | Tested | lib/exports.ts studentRecord, app/records/export; tests/learning-records.test.ts, tests/learning-records.e2e.ts, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| SA-023 | Academic integrity appeals | Student opens a confidential case tied to a published policy and record. An authorized human reviews and records a reason. Measure review time and verify that outsiders cannot read the case. | Tested | db/025, lib/cases.ts, app/cases; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |

## Student Life · personal learning

Students control private study activity. Choose a goal or concept → work with authorized materials → review and revise. Data: preferences, goals, approved course resources, opt-in learning history. Depends on course context, resource permissions and grounded AURA for generated content. W2/P1 personal tools, W5/P2 AI, W6/P2 research. Founder §3 and prior prototype disclosure.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| PL-001 | AURA learning assistant | Ask a learning question against permissioned course material. | Proposed | F |
| PL-002 | Course-aware explanations | Receive a concept explanation with approved sources. | Proposed | F |
| PL-003 | Socratic tutoring | Respond to guiding questions and inspect reasoning gaps. | Proposed | F |
| PL-004 | Study planning | Create a learner-controlled study schedule. | Tested (private two-week study plan in My learning; no calendar sync) | db/085, lib/learning.ts, app/learning; tests/learning.test.ts, tests/learning.e2e.ts |
| PL-005 | Focus Planner and Focus Mode timer | Start, pause and review a timed study session; evaluate prototype portability. | Tested (Focus Mode timer and weekly total; the prior prototype was not evaluated) | db/083, lib/learning.ts, app/learning; tests/learning.test.ts, tests/learning.e2e.ts |
| PL-006 | Personalized revision plans | Schedule revision against goals and evidence. | Tested (goal-linked revision in study planner) | F |
| PL-007 | Flashcards | Create, review and revise a personal deck. | Tested (personal decks with Leitner review) | db/083, lib/learning.ts, app/learning; tests/learning.test.ts, tests/learning.e2e.ts |
| PL-008 | Quizzes | Attempt practice questions and review explanations. | Tested (teacher-written multiple-choice practice per course; scores private, never marks; no AI-generated questions) | db/084, lib/quizzes.ts, app/courses/[id]/quizzes; tests/quizzes.test.ts, tests/quizzes.e2e.ts |
| PL-009 | Concept maps | Link concepts to source materials and learning goals. | Proposed | F |
| PL-010 | Knowledge hub | Organize learner-accessible references; evaluate prior prototype. | Proposed | P |
| PL-011 | Saved learning materials | Bookmark and retrieve sources subject to current permissions. | Tested | db/083, lib/learning.ts, app/learning; tests/learning.test.ts, tests/learning.e2e.ts |
| PL-012 | Learning recommendations | Inspect reasons for suggested resources and correct inputs. | Proposed | F |
| PL-013 | Learning recovery | Select a concept gap, practice and reassess with new evidence; see INV-003. | Proposed | F |
| PL-014 | Progress reflection | Keep private reflections and optionally share selected entries. | Tested (shared only with the current mentor) | db/083, lib/learning.ts, app/learning; tests/learning.test.ts, tests/learning.e2e.ts |
| PL-015 | Academic goals | Set and review personal learning goals. | Tested | db/083, lib/learning.ts, app/learning; tests/learning.test.ts, tests/learning.e2e.ts |
| PL-016 | AI Agent Studio | Evaluate the prior prototype for reusable, governed agent configuration; no arbitrary execution. | Proposed | P |

## Student Life · campus and growth

Students need a single route from discovery to action. From a student workspace choose an eligible service → inspect terms → apply or follow up. Data: opportunities, user preferences, community records, eligibility, notices and outcomes. Related career, sports, transport and CLUBVERSE records are defined in their blocks. Personal grants and opt-in sharing apply. W3–4/P1. Founder §3.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| SL-001 | CLUBVERSE discovery | Discover recognized communities and review joining policy. | Tested | C |
| SL-002 | Sports participation | Find eligible teams and trials; see sports specialization. | Tested (sports teams with the student's eligibility and trial requests) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SL-003 | Cultural events | Find productions, rehearsals and participation opportunities. | Tested (upcoming club events on CLUBVERSE and in search; no separate cultural-production records) | lib/club-views.ts, app/clubverse; tests/club-events.test.ts, tests/club-events.e2e.ts |
| SL-004 | Academic societies | Discover recognized subject communities and join. | Proposed | F |
| SL-005 | Volunteering | Discover service activities and track verified contributions. | Proposed | F |
| SL-006 | Campus transport | Find eligible bus, stop and service status. | Designed | T |
| SL-007 | College services | Find available offices, requirements and service channels. | Tested (approved office service policies; no office directory or channels) | db/025, lib/policies.ts, app/policies; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |
| SL-008 | Administrative requests | Submit an enrollment-letter request and inspect recorded outcome. | Tested | R |
| SL-009 | Student profile | Manage authorized profile fields and visibility. | Tested | lib/student-life.ts, app/profile; tests/delegation-certificates.test.ts, tests/delegation-certificates.e2e.ts |
| SL-010 | Preferences | Control interests, accessibility, locale and discovery settings. | Tested (larger text, reduced motion, study-group discovery and notification muting; interests live on the profile; no locale, the interface is English only) | db/030, lib/preferences.ts, app/settings; tests/letters-preferences.test.ts, tests/letters-preferences.e2e.ts |
| SL-011 | Notifications | Inspect relevant delivery history and manage subscriptions. | Tested (in-app only; subscriptions are per-kind mutes in Settings) | Student "For you" inbox from assignment and result events with read state; lib/preferences.ts muting; tests/letters-preferences.test.ts |
| SL-012 | Personal AURA activity history | Review owned event-planning tasks, state and output references. | Tested | A |
| SL-013 | Student development portfolio | Curate verified achievements, skills and projects with sharing controls. | Tested (certificates, accepted milestones and published results; no skills or club achievements) | lib/student-life.ts portfolio, app/profile; tests/meetings-portfolio.test.ts, tests/meetings-portfolio.e2e.ts |
| SL-014 | Mentor and study groups | Request mentorship or join opt-in study groups. | Tested (opt-in study groups; mentorship is assigned by the office, not requested) | lib/student-life.ts, app/groups; tests/delegation-certificates.test.ts, tests/delegation-certificates.e2e.ts |
| SL-015 | Support service discovery | Find approved accessibility and support services. | Tested | db/030, lib/support-services.ts, app/support; tests/letters-preferences.test.ts, tests/letters-preferences.e2e.ts |
| SL-016 | Student representation | Raise and track representative issues under institution policy. | Tested (raise, support and office outcome; no elected representatives) | db/029, lib/cases.ts, app/cases; tests/meetings-portfolio.test.ts, tests/meetings-portfolio.e2e.ts |
| SL-017 | Community discussions | Participate in scoped and moderated discussions. | Tested (course discussions on the active roster with teacher hiding and a kept reason; no club or campus-wide discussions, no reporting by students) | db/125, lib/discussions.ts, app/courses/[id]/discussion; tests/discussions.test.ts, tests/discussions.e2e.ts |

## Faculty Intelligence OS

Faculty need to organize teaching and evaluation by assigned offering. Select assignment, learner support, teaching or research task → prepare work → inspect evidence → publish or share with permission. Data: teaching allocations, course, section, student submissions, curriculum, rubric and faculty materials. Academic authority stays with current faculty. W2/P1, W4 research and W5 assistants. Founder §4.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| FC-001 | Faculty mission control | Find assigned courses, deadlines, evaluation queue and unpublished feedback. | Tested | FQ; no faculty user validation |
| FC-002 | Assigned courses | Choose an authorized offering for assignment creation. | Tested | R |
| FC-003 | Class management | Organize classes, sections and session activity. | Tested | lib/class-roster.ts, app/courses/[id]; tests/class-roster.test.ts, tests/layout-sweep.e2e.ts; subgroup editing: a current teacher of the course moves its enrolled students between the section's lab batches from the class list (the office creates batches): lib/lab-batches.ts changeBatch, classBatches; tests/class-batches.test.ts, tests/class-batches.e2e.ts |
| FC-004 | Faculty timetable | See assigned classes. Faculty change proposals remain planned. | Tested (assigned schedule) | [Academic day](ACADEMIC_DAY.md) |
| FC-005 | Attendance recording | Record present or absent in bulk for an ended assigned session and save a reasoned revision. | Tested | [Academic day](ACADEMIC_DAY.md) |
| FC-006 | Teaching records | Log class delivery and coverage against the curriculum. | Tested | lib/course-delivery.ts, app/courses/[id], app/leadership/boards.tsx; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts |
| FC-007 | Assignment drafting and publication | Create private draft, attach instructions and publish to assigned offering. | Tested | R |
| FC-008 | Assessment creation | Prepare assessment instruments against approved concepts. | Tested (each question version aligned to approved course outcomes; the composed draft is tagged with them and states marks per outcome; no concept list finer than course outcomes) | db/025, lib/question-bank.ts, app/questions; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts; outcome alignment: db/107, tests/question-outcomes.test.ts, tests/question-outcomes.e2e.ts |
| FC-009 | Question bank | Version reusable questions with controlled visibility. | Tested | db/025, lib/question-bank.ts, app/questions; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |
| FC-010 | Rubrics | Define criteria, score dimensions and feedback; existing free-text rubric is narrower. | Tested | db/074, lib/rubrics.ts, lib/assignments.ts gradeIn, app/assignments/[id]; tests/rubrics.test.ts, tests/rubrics.e2e.ts |
| FC-011 | Evaluation queues | Find ungraded work across assigned courses and prioritize review. | Tested | FQ; ordering by age or deadline only, no priority model |
| FC-012 | Grade publication and corrections | Save draft, explicitly publish, then revise with reason and history. | Tested | R |
| FC-013 | Feedback drafting | Prepare and save human-authored feedback before publication. | Tested | R |
| FC-014 | Classroom concept analysis | Identify concepts needing support using appropriate assessment evidence. | Tested (outcome-level attainment from tagged assessments, with outcomes needing support listed; no item-level concepts) | db/034, lib/outcomes.ts, app/outcomes; tests/outcomes.test.ts, tests/outcomes.e2e.ts |
| FC-015 | Academic intervention | Coordinate support with authorized staff and measure resolution. | Tested | db/022, lib/cases.ts, app/cases; tests/cases.test.ts, tests/cases.e2e.ts |
| FC-016 | Student mentorship | Agree mentoring goals and record appropriate follow-ups. | Tested | lib/mentoring.ts, app/mentoring; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts |
| FC-017 | Project supervision | Review assigned milestones and evidence. | Tested | db/024, lib/teams.ts, app/courses/[id]; tests/allocation-teams.test.ts, tests/allocation-teams.e2e.ts |
| FC-018 | Student team management | Form and oversee authorized project teams. | Tested | db/024, lib/teams.ts, app/courses/[id]; tests/allocation-teams.test.ts, tests/allocation-teams.e2e.ts |
| FC-019 | Faculty workload | Inspect teaching, assessment and mentoring commitments. | Tested | lib/department.ts facultyWorkload; tests/department.test.ts, tests/exams-improvement.test.ts, tests/leadership.e2e.ts |
| FC-020 | Teaching resources | Organize authorized learning materials and versions. | Tested | db/021, lib/course-delivery.ts, app/courses/[id]; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts |
| FC-021 | Research support | Track research activity and relevant opportunities. | Tested (departmental project tracking, and opportunities the department head shares with its teachers, who note plans to apply; no external opportunity feeds) | db/026, lib/faculty-records.ts, app/growth; tests/growth-operations.test.ts, tests/growth-operations.e2e.ts; opportunities: db/109, lib/research-calls.ts, app/growth/research-calls.tsx; tests/research-calls.test.ts, tests/research-calls.e2e.ts |
| FC-022 | Literature search | Find and cite accessible publications with provenance. | Tested (department publication library with provenance, literal keyword, author and year search, IEEE and APA citations; searches only the college's own library, no external indexes; browser journey written, not yet run) | db/202, lib/publications.ts, app/publications; tests/publications.test.ts, tests/publications.e2e.ts |
| FC-023 | Faculty collaboration | Share selected work with approved collaborators. | Tested (share a led research project, own course material or one bank question with a named colleague; head of department approves shares outside the item's department; revocable at once; browser journey written, not yet run) | db/203, lib/faculty-collaboration.ts, app/collaboration; tests/faculty-collaboration.test.ts, tests/faculty-collaboration.e2e.ts |
| FC-024 | Faculty communities | Collaborate in restricted groups and review draft releases. | Tested (restricted groups by invitation, posts, draft revisions with review and owner release of immutable numbered versions; private attachments, abstract-only release and review-turnaround metrics not built; browser journey written, not yet run) | db/204, db/205, lib/faculty-communities.ts, app/communities; tests/faculty-communities.test.ts, tests/faculty-communities.e2e.ts |
| FC-025 | Professional development | Plan and record authorized development activities. | Tested | db/026, lib/faculty-records.ts, app/growth; tests/growth-operations.test.ts, tests/growth-operations.e2e.ts, db/105 plans with target dates, recorded as done or dropped, seen by the HOD (tests/development-plan.test.ts) |
| FC-026 | Faculty notices | Publish notices to assigned academic audiences. | Tested | R |
| FC-027 | Meetings | Coordinate participants, schedules and follow-up actions. | Tested | db/029, lib/meetings.ts, app/meetings; tests/meetings-portfolio.test.ts, tests/meetings-portfolio.e2e.ts |
| FC-028 | Faculty reports | Produce scoped teaching and workload reports from records. | Tested | lib/exports.ts facultyReport, app/records/export; tests/learning-records.test.ts, tests/learning-records.e2e.ts, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| FC-029 | Faculty AURA assistants | Use approved preparation, communication and reporting tools; see agent catalog. | Tested (preparation, assessment, feedback, intervention, scheduling, mentoring, supervision, research, reporting and notice agents for faculty in the AURA catalog; generated writing needs an approved AI model) | lib/aura/catalog/faculty.ts, /aura/agents; tests/aura-catalog-faculty.test.ts |
| FC-030 | Bus-delay attendance context | Show a teacher which students' recorded boarding was on a delayed inbound college bus before their first class that day, as context only; marks and teacher decisions are unchanged (contract: dot/transport docs/TRANSPORT_DISRUPTIONS_5B.md, 2026-11-28). | Tested (computed note on the class's attendance view, and the bus-delayed days of the last two weeks on the mentor's page; no late status) | lib/bus-delay.ts, app/timetable; tests/bus-delay.test.ts, tests/bus-delay.e2e.ts |

## Department OS

HODs and explicitly delegated coordinators need department-scoped oversight. Select department → inspect source records and metric definitions → coordinate authorized action. Data: department assignments, course delivery, rosters, outcomes, workload and operational evidence. Depends on current department grant and source modules. W2/P1 academics, W3–4 operations, W5–6 intelligence. Founder §5.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| DH-001 | Department dashboard | View department-scoped academic activity and average turnaround. | Tested | R |
| DH-002 | Department faculty | Find current faculty and responsibilities. | Tested | lib/department.ts departmentFaculty, app/leadership/boards.tsx; tests/department.test.ts, tests/leadership.e2e.ts |
| DH-003 | Students and sections | Inspect authorized rosters by section. | Tested | lib/department.ts departmentSections; tests/department.test.ts, tests/leadership.e2e.ts |
| DH-004 | Department academic schemes | Review applicable scheme and cohort mappings. | Tested | db/024, lib/allocation.ts, app/leadership/boards.tsx; tests/allocation-teams.test.ts, tests/allocation-teams.e2e.ts |
| DH-005 | Course delivery | Compare delivered sessions against approved course plan. | Tested | lib/course-delivery.ts, app/courses/[id], app/leadership/boards.tsx; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts |
| DH-006 | Teaching workload | Review teaching and evaluation allocations. | Tested | Shared workload definition with FC-019; tests/department.test.ts, tests/leadership.e2e.ts |
| DH-007 | Faculty allocation | Propose or approve department teaching assignments. | Tested | db/024, lib/allocation.ts, app/leadership/boards.tsx; tests/allocation-teams.test.ts, tests/allocation-teams.e2e.ts |
| DH-008 | Timetable planning | Resolve scheduling constraints before publication. | Tested | lib/academic-day.ts, lib/timetable-planning.ts, app/timetable (HOD drafts with section, teacher, room and booking clashes); tests/academic-day.test.ts, tests/timetable-planning.test.ts |
| DH-009 | Attendance reporting | Aggregate verified attendance with scheme definitions. | Tested | lib/department.ts sectionCompliance, tests/department.test.ts, tests/work-closing.test.ts, tests/work-closing.e2e.ts; counted as SA-007 eligibility counts it (policy in force, scheme minimum, approved exceptions, rounding): lib/policies.ts attendancePolicyInForce, tests/attendance-reporting.test.ts, tests/attendance-reporting.e2e.ts |
| DH-010 | Assessment and results reporting | Count published assignments, submissions and published results from records. | Tested | R |
| DH-011 | Curriculum progress | Review course coverage with source evidence. | Tested | lib/course-delivery.ts, app/courses/[id], app/leadership/boards.tsx; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts |
| DH-012 | CO/PO/PSO evidence | Map assessments to applicable approved outcome definitions. | Tested | db/034, lib/outcomes.ts, app/outcomes; tests/outcomes.test.ts, tests/outcomes.e2e.ts |
| DH-013 | Outcome-based education workflows | Review mappings, attainment measures and corrective actions. | Tested | db/034, lib/outcomes.ts, app/outcomes; tests/outcomes.test.ts, tests/outcomes.e2e.ts; corrective actions tied to attainment: db/129, the course's HOD raises a department improvement action on an outcome below level 2, owned by a teacher of the course or the HOD, recording the level when raised; the owner reports and closes it on Improvement actions (lib/outcomes.ts raiseCorrectiveAction, correctiveActions; tests/outcome-corrective-actions.test.ts, tests/outcome-corrective-actions.e2e.ts) |
| DH-014 | Student support coordination | Assign and follow up appropriate academic support. | Tested | db/022, lib/cases.ts, app/cases; tests/cases.test.ts, tests/cases.e2e.ts |
| DH-015 | Department notices | Publish and retrieve notices within department scope. | Tested | R; tests/notices.test.ts |
| DH-016 | Faculty development | Coordinate training and evidence. | Tested | db/026, lib/faculty-records.ts, app/growth; tests/growth-operations.test.ts, tests/growth-operations.e2e.ts; training coordination: db/128, the HOD nominates current department teachers for a training activity (as development plans on their behalf), and follows each training from not yet done to awaiting verification, verified, returned or dropped (lib/faculty-records.ts nominateTraining, trainingCoordination, app/actions/training.ts; tests/training-coordination.test.ts, tests/training-coordination.e2e.ts) |
| DH-017 | Research projects | Track approved departmental projects and milestones. | Tested | db/026, lib/faculty-records.ts, app/growth; tests/growth-operations.test.ts, tests/growth-operations.e2e.ts |
| DH-018 | Laboratory resources | Review availability and request allocation. | Tested (room-use totals on /facilities; requests use the facility booking flow) | lib/operations.ts, app/facilities; tests/campus-operations.test.ts |
| DH-019 | Equipment status | See authorized inventory and maintenance state. | Tested | lib/operations.ts, app/facilities (state, due date and last condition; no borrower names); db/113, lib/equipment-maintenance.ts, app/facilities/maintenance.tsx (office schedules one open service per item and records its result; HOD reads the schedule, overdue services flagged); tests/campus-operations.test.ts, tests/equipment-maintenance.test.ts, tests/equipment-maintenance.e2e.ts |
| DH-020 | Department clubs | Coordinate recognized departmental associations. | Tested (office links a club to a department; its current HOD names a faculty coordinator who teaches in the department, endorses or returns an upcoming event with a reason beside the club's own approvals, and sends notes or requests that the club leads, the coordinator and the office read on the club page; refused for unlinked clubs and other roles; all audited; club leads cannot reply on the record) | db/081, db/212, lib/club-departments.ts, app/department-clubs, app/actions/department-oversight.ts, app/clubverse/[id], app/leadership/boards.tsx; tests/club-departments.test.ts, tests/club-events.e2e.ts, tests/department-clubs.e2e.ts |
| DH-021 | Sports and activity oversight | Review assigned activities within delegated scope. | Tested (for department teams and open teams with the department's students selected, the HOD sees the department's players and upcoming fixtures and training with class and exam clashes, marks each reviewed or flags a concern with a reason that the office, coaches and official see, and lists the department's students away for a match or approved travel on a chosen day with the classes they miss; refused outside scope; reviews do not change or block a fixture; teaching staff see the away list only through the HOD) | lib/sports.ts, db/213, lib/sport-oversight.ts, app/sports, app/sports/department, app/actions/department-oversight.ts; tests/sports.test.ts, tests/sport-oversight.test.ts, tests/sport-oversight.e2e.ts |
| DH-022 | Department approvals | Review and record a department decision with reason. | Tested | lib/course-delivery.ts, app/courses/[id], app/leadership/boards.tsx; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts |
| DH-023 | Department service requests | Route requests to accountable staff and track resolution. | Tested | db/025, lib/cases.ts, app/cases; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |
| DH-024 | Accreditation evidence | Trace approved evidence back to records. | Tested | db/114, lib/accreditation.ts, app/accreditation, app/actions/leadership.ts (HOD cites one approved course outcome, verified development record, approved research project or completed improvement action of their department; the principal approves or returns with a reason; the cited record, its verifier and whether it is still approved are re-read on every view); tests/accreditation.test.ts, tests/accreditation.e2e.ts |
| DH-025 | Improvement tracking | Assign, measure and close department improvement actions. | Tested | db/023, lib/improvement.ts, app/improvement; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts |
| DH-026 | Institutional Dependency Graph | Inspect verified dependencies affecting the department; see INV-009. | Proposed | F |
| DH-027 | HOD AURA assistant | Request a source-linked department briefing. | Proposed | F |

## Institutional Leadership OS

Principal and authorized leaders need defensible institution-level decisions. Review a scoped indicator → inspect definition and underlying evidence → authorize follow-up. Data: published departmental indicators, approved operational, financial and quality records. Domain-specific access applies independently of general leadership role. W1/P0 counted reports, W3–6/P2 expansion. Founder §6.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| LE-001 | Institution dashboard | See stored counts of published assignments, submissions, published results and open requests. | Tested | R |
| LE-002 | Department information | Review department profiles and defined comparisons. | Tested | lib/department.ts departmentComparison; tests/department.test.ts, tests/leadership.e2e.ts |
| LE-003 | Academic progress | Track approved academic indicators by cohort. | Tested (results, average score and attendance per term and section) | lib/department.ts cohortProgress, app/leadership/boards.tsx; tests/cases.test.ts, tests/cases.e2e.ts |
| LE-004 | Quality indicators | Inspect defined quality measures and limitations. | Tested | lib/reporting.ts qualityIndicators, app/leadership/boards.tsx; tests/allocation-teams.test.ts, tests/allocation-teams.e2e.ts |
| LE-005 | Resource planning | Compare available resources to documented demand. | Tested | lib/reporting.ts resourcePlanning, app/leadership/boards.tsx; tests/growth-operations.test.ts, tests/growth-operations.e2e.ts |
| LE-006 | Financial oversight | Inspect explicitly authorized budget and expenditure reports. | Proposed | F |
| LE-007 | Institutional notices | Read published authorized notices. | Tested | R; tests/notices.test.ts |
| LE-008 | Examination operations | Review approved schedules and unresolved operational issues. | Tested | db/023, lib/exams.ts, app/exams; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts |
| LE-009 | Departmental requests | Review authorized escalations and decisions. | Tested | lib/department.ts escalatedRequests; tests/department.test.ts, tests/leadership.e2e.ts, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| LE-010 | Strategic priorities | Assign owners and milestones to institutional priorities. | Tested | db/023, db/112 (dated milestones set by the creator or owner; only the owner marks one met), lib/improvement.ts addActionMilestone/completeActionMilestone, app/improvement, app/actions/leadership.ts; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts, tests/improvement-milestones.test.ts, tests/improvement-milestones.e2e.ts |
| LE-011 | Institutional improvement planning | Measure progress and actions against approved plans. | Tested (open, overdue and on-time measures over actions and their milestones; no separately approved plan document) | db/023, db/112, lib/improvement.ts actionMeasures, app/improvement; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts, tests/improvement-milestones.test.ts, tests/improvement-milestones.e2e.ts |
| LE-012 | Research and innovation overview | Review disclosure-approved activity and outcomes. | Tested | db/026, lib/faculty-records.ts, app/growth; tests/growth-operations.test.ts, tests/growth-operations.e2e.ts |
| LE-013 | Industry partnerships | Track approved agreements and responsibilities. | Tested (office records, principal approves or returns with a reason, office assigns dated commitments to current staff who close their own; no agreement document upload or renewal reminders) | db/115, lib/partnerships.ts, app/partnerships, app/actions/leadership.ts; tests/partnerships.test.ts, tests/partnerships.e2e.ts |
| LE-014 | Placement performance | Review verified and appropriately aggregated outcomes. | Tested | db/032, lib/careers.ts placementOutcomes, app/careers; tests/careers.test.ts, tests/careers.e2e.ts |
| LE-015 | Campus operations | Inspect critical issues and verified resolutions. | Tested | lib/reporting.ts campusOperations, app/leadership/boards.tsx; tests/growth-operations.test.ts, tests/growth-operations.e2e.ts |
| LE-016 | Transport oversight | Review authorized aggregate service health. | Proposed | F |
| LE-017 | Accreditation evidence | Review approved evidence and provenance for applicable criteria. | Tested (principal reviews and decides evidence grouped by criterion with the cited record and verifier; criteria are free text, no approved criteria catalogue) | db/114, lib/accreditation.ts, app/accreditation; tests/accreditation.test.ts, tests/accreditation.e2e.ts |
| LE-018 | Decision simulation | Compare proposed changes under explicit assumptions. | Tested (attendance-minimum scenario on the eligibility rule with scheme minimums, and an extra-support cut-off on published results; other decisions such as fees or timetable changes are not modelled) | lib/department.ts thresholdScenario, supportCutoffScenario, app/decisions; tests/meetings-portfolio.test.ts, tests/meetings-portfolio.e2e.ts, tests/attendance-reporting.test.ts, tests/attendance-reporting.e2e.ts |
| LE-019 | Executive reports | Trace summary claims to approved records and time windows. | Tested | lib/exports.ts executiveReport, app/records/export; tests/course-delivery.test.ts, tests/course-delivery.e2e.ts, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| LE-020 | Leadership AURA | Prepare authorized briefings and decision-support drafts. | Proposed | F |

## Guardian experience

Verified guardians and authorizing students need narrowly scoped communications. Establish relationship → grant purpose, scope and expiry → check current authorization on every read → revoke. Data: verified relationship, lawful authority, consent history. Depends on approved institutional and legal policy, separate identity and revocation. W3/P2, timing contingent on authorization. Founder §7.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| GU-001 | Guardian identity | Verify claimant identity with an approved process. | Blocked | F; relationship and access policy pending |
| GU-002 | Relationship verification | Establish evidence linking guardian and student. | Blocked | F; relationship and access policy pending |
| GU-003 | Explicit grants | Select permitted record types, purpose and duration. | Blocked | F; relationship and access policy pending |
| GU-004 | Revocable consent | Revoke a grant and immediately stop future disclosures. | Blocked | F; relationship and access policy pending |
| GU-005 | Academic progress | View only the explicitly permitted progress summary. | Blocked | F; relationship and access policy pending |
| GU-006 | Attendance updates | Receive only authorized attendance records. | Blocked | F; relationship and access policy pending |
| GU-007 | Official notices | Read guardian-audience notices. | Blocked | F; relationship and access policy pending |
| GU-008 | Parent–faculty communication | Contact authorized faculty through approved channels. | Blocked | F; relationship and access policy pending |
| GU-009 | Service requests | Initiate only delegated guardian service requests. | Blocked | F; relationship and access policy pending |
| GU-010 | Transport information | Access only explicitly authorized transport information. | Blocked | F; relationship and access policy pending |
| GU-011 | Meeting coordination | Coordinate approved meetings and attendance. | Blocked | F; relationship and access policy pending |
| GU-012 | School safeguarding model | An authorized safeguarding owner defines age-appropriate access and review rules before any school pilot. Verify revocation and restricted record access. | Blocked | Master plan §21 and legal review |

## Administration and specialist staff

Institution administrators, academic office and designated specialists manage accountable changes. Select scope → verify authority → transact and audit → return status or evidence. Data: membership, catalog, roster, workflow state, approvals and audit. Institution role never grants unrelated specialist duties. W1/P0 existing foundation, W2–3/P1 connected offices. Founder §8.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AD-001 | Institutional setup | Set up core departments, schemes and terms for an existing institution. | Tested | R |
| AD-002 | Account onboarding | Invite, verify, provision and recover accounts through authorized office. | Tested (office teacher import, email-code sign-in and recovery, student sign-up approved by section teachers; email goes to the console adapter until a provider is approved) | db/070, lib/roster-import.ts, lib/student-admission.ts, lib/auth.ts, lib/email, lib/consent.ts, app/admin/roster-import, app/join/student, app/approvals/students, app/login/code, app/consent; tests/pilot-access.test.ts, tests/pilot-access.e2e.ts |
| AD-003 | Role grants | Grant and end permitted institutional roles to existing people. | Tested | R |
| AD-004 | Membership lifecycle | Activate and end memberships; retain history and revoke live access. | Tested | R |
| AD-005 | Student records | Govern student identity details, corrections and authorized record access. | Tested (office search and USN, semester and phone corrections with reason and history; names stay with the sign-in account) | db/075, lib/student-records.ts, app/admin/students, app/profile; tests/student-records.test.ts, tests/student-records.e2e.ts |
| AD-006 | Academic catalog | Create schemes, terms, courses, sections and offerings. | Tested | R |
| AD-007 | Enrollments | Enroll or end student and faculty roster assignments. | Tested | R |
| AD-008 | Course and section management | Maintain existing offerings, corrections, retirement and history beyond creation. | Tested | db/026, db/120, lib/academics.ts (renameCatalog, retireCatalog, catalogRetirements), app/admin, app/actions/catalog-retirement.ts; tests/growth-operations.test.ts, tests/catalog-retirement.test.ts, tests/growth-operations.e2e.ts, tests/catalog-retirement.e2e.ts |
| AD-009 | Examination management | Schedule examinations, invigilation and authorized publication. | Tested | db/023, lib/exams.ts, app/exams; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts |
| AD-010 | Document requests | Process enrollment-letter request from submission to recorded outcome. | Tested | R |
| AD-011 | Certificate preparation | Draft official documents from validated records. | Tested | db/028, lib/certificates.ts, app/certificates; tests/delegation-certificates.test.ts, tests/delegation-certificates.e2e.ts |
| AD-012 | Credential issuance | Authorized human issues and verifies an official credential. | Tested | lib/certificates.ts issue/verify, app/verify; tests/delegation-certificates.test.ts, tests/delegation-certificates.e2e.ts |
| AD-013 | Fee workflows | Reconcile approved fee-system transactions and student visibility. | Proposed | F |
| AD-014 | Scholarship administration | Check eligibility and route applications for authorized decisions. | Tested (office-posted schemes with a semester range; checks against the college record at submission and again when routed; the principal awards or declines with a reason; no income or category criteria and no disbursement) | F; db/116, lib/scholarships.ts, app/scholarships, app/actions/scholarships.ts; tests/scholarships.test.ts, tests/scholarships.e2e.ts |
| AD-015 | Procurement | Request goods, compare proposals and record human authorization. | Tested (teacher or HOD requests for a department; the office records and compares at least two vendor proposals and recommends; the principal authorizes one proposal or declines with a reason; no orders, payments or budget checks) | F; db/117, lib/procurement.ts, app/procurement, app/actions/procurement.ts; tests/procurement.test.ts, tests/procurement.e2e.ts |
| AD-016 | Administrative approvals | Route delegated decisions and record reasons. | Tested (principal policy approval, HOD plan approval and office allocation approval, each with reasons; scholarship and purchase decisions routed by the office to the principal with a note and decided with a reason; no general delegation rules) | db/025, lib/policies.ts, app/policies; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts; db/116, db/117, lib/scholarships.ts, lib/procurement.ts; tests/scholarships.test.ts, tests/procurement.test.ts |
| AD-017 | Complaints and grievances | Confidential intake, assignment, escalation and resolution. | Tested | db/022, lib/cases.ts, app/cases; tests/cases.test.ts, tests/cases.e2e.ts |
| AD-018 | Staff work queues | Show actionable records only for the assigned office. | Tested | db/019, lib/connected.ts assignRequest; tests/operations.test.ts, tests/operations.e2e.ts, lib/work.ts, app/work, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| AD-019 | Delegated responsibilities | Assign bounded responsibilities with expiry and revocation. | Tested (exam-cell and institution-calendar duties with expiry and revocation) | db/028, lib/delegation.ts, app/admin; tests/delegation-certificates.test.ts, tests/delegation-certificates.e2e.ts |
| AD-020 | Reusable workflow engine | Extract proven shared transitions, ownership and audit rules. | Tested (one case engine for seven kinds including submitted leave and permission letters; fee review keeps its own workflow) | db/022, db/025, db/030, lib/cases.ts, app/cases, app/letters; tests/cases.test.ts, tests/policies-cases.test.ts, tests/letters-preferences.test.ts, tests/letters-preferences.e2e.ts |
| AD-021 | Institutional knowledge base | Publish approved, versioned, permission-scoped policies. | Tested | db/025, lib/policies.ts, app/policies; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |
| AD-022 | Audit viewer | Search authorized event metadata without exposing private payloads. | Tested | lib/reporting.ts auditEvents, app/audit; tests/operations.test.ts, tests/operations.e2e.ts |
| AD-023 | Staff notifications | Deliver scoped work updates with retry and acknowledgement. | Tested (in-app only) | Request routing to active admins via outbox job; retry, dedupe, read acknowledgement. tests/automation.test.ts, tests/automation.e2e.ts. No email/WhatsApp channel. |
| AD-024 | Operational reporting | Measure queue age, service resolution, rework and reopenings. | Tested | lib/reporting.ts operationsReport latestDigest, lib/automation.ts deliverDigests; tests/operations.test.ts, tests/operations.e2e.ts, tests/cases.test.ts, tests/cases.e2e.ts, tests/work-closing.test.ts, tests/work-closing.e2e.ts |
| AD-025 | Library desk | Authorize circulation, search and external library integration. | Tested (holdings, circulation and returns with condition; no external library integration) | db/033, lib/operations.ts, app/facilities; tests/campus-operations.test.ts, tests/campus-operations.e2e.ts |
| AD-026 | Laboratory staff | Manage inventory, access, maintenance and equipment issues. | Tested (equipment custody, lab booking approval and repairs through cases; no separate lab-staff role) | db/033, lib/operations.ts, app/facilities; tests/campus-operations.test.ts, tests/campus-operations.e2e.ts |
| AD-027 | Research administration | Track grants, approved disclosures and project milestones. | Proposed | F |
| AD-028 | Placement office | Manage drives, employers, eligibility and graduate outcomes. | Tested (placement drives as verified listings with department eligibility, applicants and recorded outcomes; no employer records) | db/032, lib/careers.ts, app/careers; tests/careers.test.ts, tests/careers.e2e.ts |
| AD-029 | Examination cell | Allocate rooms and authorized invigilators. | Tested | db/023, lib/exams.ts, app/exams; tests/exams-improvement.test.ts, tests/exams-improvement.e2e.ts |
| AD-030 | Finance office | Review authorized invoices, approvals and reconciliation. | Proposed | F |
| AD-031 | Facilities office | Assign and verify estate service requests. | Tested | db/025, lib/cases.ts, app/cases; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |
| AD-032 | Maintenance staff | Record repair evidence and reopen unresolved work. | Tested | db/025, lib/cases.ts, app/cases; tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |
| AD-033 | Sports coordination | Coordinate trials, venues, teams and travel approvals. | Tested | db/031, db/121, lib/sports.ts, lib/sports-travel.ts, app/sports, app/actions/sports-travel.ts; tests/sports.test.ts, tests/sports-travel.test.ts, tests/sports.e2e.ts, tests/sports-travel.e2e.ts |
| AD-034 | Transport administration | Assign routes, operators and service responsibilities. | Designed | T |
| AD-035 | Controlled announcements | Draft and publish notices scoped to the allowed institutional audience. | Tested | R; tests/notices.test.ts |

## CLUBVERSE · organizations and governance

Founders, eligible members, officers, faculty advisors and independent institutional reviewers need governed community access. Propose → recognize → join → operate → transfer or archive. Data: categories, templates, club proposal, member and term grants. Requires active institutional membership and separate club authority. W3/P1. Founder §9 plus CLUBVERSE master §5. Categories are configurable design targets, not evidence any organization exists at SIT.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| CL-001 | Student clubs | Create and recognize a campus or student-audience organization. | Tested | C |
| CL-002 | Technical societies | Classify a technical community and use a technical-society template. | Implemented | C |
| CL-003 | Faculty clubs | Limit organization eligibility to faculty. | Implemented | C |
| CL-004 | Academic communities | Classify a subject society as academic and research. | Implemented | C |
| CL-005 | Research circles | Use restricted groups with confidential manuscript review. | Designed | S |
| CL-006 | Entrepreneurship cells | Support enterprise and incubation communities. | Proposed | F |
| CL-007 | Professional chapters | Represent approved professional affiliations. | Proposed | F |
| CL-008 | Sports clubs | Represent a sports category or team template. | Implemented | C |
| CL-009 | Cultural societies | Represent cultural organizations and performance activity. | Proposed | F |
| CL-010 | Creative clubs | Support creative collaboration and productions. | Proposed | F |
| CL-011 | Volunteering organizations | Manage verified service activities and members. | Proposed | F |
| CL-012 | Leadership organizations | Support governance and student representation. | Proposed | F |
| CL-013 | Department associations | Associate recognized communities with department scope. | Proposed | F |
| CL-014 | Staff communities | Support staff eligibility independently of faculty. | Proposed | F |
| CL-015 | Alumni communities | Verify alumni affiliation and authorize access. | Proposed | F |
| CL-016 | Temporary project and event teams | Assign time-limited teams and archive responsibilities. | Proposed | F |
| CL-017 | Club discovery | Search and filter recognized eligible clubs. | Tested | C |
| CL-018 | Club proposals | Draft, submit and revise a recognition request. | Tested | C |
| CL-019 | Institutional recognition | Independent reviewer approves, rejects or requests changes. | Tested | C |
| CL-020 | Community templates | Select seeded category-compatible templates during proposal creation. | Implemented | C |
| CL-021 | Member applications | Request, invite or approve joining under club policy. | Tested | C |
| CL-022 | Membership management | Maintain current membership and restrict member-only activities. | Tested | C |
| CL-023 | Officer assignments | Grant and revoke club-scoped authority. | Tested | C |
| CL-024 | Faculty advisorship | Bind a faculty advisor to a specific club. | Implemented | C |
| CL-025 | Officer terms | Schedule access start and expiry with a succession policy. | Designed | S |
| CL-026 | Club elections | Conduct elections only under an approved governance policy. | Proposed | F |
| CL-027 | Governance records | Retain recognition decisions, effective rules and accountable officers. | Proposed | F |
| CL-028 | Club notices | Publish to defined club audiences and expire notices. | Tested | db/077, lib/club-notices.ts, app/clubverse/[id]; tests/club-notices.test.ts, tests/club-events.e2e.ts |
| CL-029 | Club event lifecycle | Draft, submit, approve, publish, open/close, start and complete or cancel. | Tested | C |
| CL-030 | Registrations | Enforce eligibility, duplicate prevention and final-seat capacity. | Tested | C |
| CL-031 | Attendance verification | Authorized organizer independently verifies participation and evidence. | Tested | C |
| CL-032 | Club projects | Form scoped teams and review milestones. | Designed | S |
| CL-033 | Club budgets | Prepare budgets and route financial authorization. | Proposed | F |
| CL-034 | Sponsorship proposals | Draft sponsor proposals with approval before external communication. | Proposed | F |
| CL-035 | Venue booking | An active club officer requests a room for an event. A scoped custodian decides and the organizer reads the recorded status. | Tested | B |
| CL-036 | Equipment requests | Request, assign, return and reconcile equipment. | Proposed | F |
| CL-037 | Club collaboration | Agree shared duties without sharing unrelated club records. | Designed | S |
| CL-038 | Participation evidence | Record written evidence on verified attendance. | Tested | C |
| CL-039 | Verified achievements | Verify claims against participation or project evidence. | Designed | S |
| CL-040 | Club analytics | Inspect defined event and community outcomes beyond registration counts. | Proposed | F |
| CL-041 | Leadership handover | Approve lead transfer atomically and retain handover notes. | Tested | C |
| CL-042 | Community archives | Retain approved decisions, documents, custody and institutional memory. | Proposed | F |
| CL-043 | AURA club agents | Prepare and confirm one private event draft deterministically. | Tested | A |
| CL-044 | Event waitlist | Promote eligible participants in order as capacity opens. | Tested | db/076, lib/club-events.ts, app/clubverse/[id]; tests/club-events.test.ts, tests/club-events.e2e.ts |
| CL-045 | Event volunteers | Assign shifts and duties without publishing unnecessary personal data. | Proposed | F |
| CL-046 | Event feedback and outcomes | Collect feedback and publish an evidence-backed outcome report. | Tested (one rating and comment per registered student; anonymous summary for officers; no published outcome report) | db/076, lib/club-events.ts, app/clubverse/[id]; tests/club-events.test.ts |
| CL-047 | Club meetings and tasks | Coordinate meeting decisions, owners and due dates. | Tested (decisions recorded as tasks with an owner and due date; no meeting scheduling or minutes for clubs) | db/079, lib/club-tasks.ts, app/clubverse/[id]; tests/club-tasks.test.ts, tests/club-events.e2e.ts |
| CL-048 | Configurable recognition rules | Authorized staff version local recognition requirements. | Proposed | F |
| CL-049 | Founding members | Record multiple founders and policy-compliant initial officer grants. | Proposed | F |
| CL-050 | Approved expenditures | Link authorized spending evidence to budget decisions. | Proposed | F |
| CL-051 | Event schedules and marketing | Maintain a published running order and approved promotional materials. | Designed | S |

## Sports specialization

Players, coaches, officials, sports coordinators and venue custodians need reliable competition records. Build team → schedule fixture → verify outcome → publish standings. Data: season roster, venue bookings, fixtures, results and revisions. Scope by institution, team and official assignment; private medical records excluded. Depends on club grants and venue authority. W3/P1, agent W5. Founder §10 and sports pack.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| SP-001 | Sports discovery | Find sports and currently eligible teams. | Tested (teams with trial status and the student's eligibility) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-002 | Player profiles | Share approved sporting information under player controls. | Proposed | F |
| SP-003 | Teams | Form season rosters from verified members. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-004 | Selection and trials | Request a tryout, record an authorized selection and notify the player. | Tested | db/031, db/035, lib/sports.ts, lib/automation.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-005 | Coaches | Assign a coach for a team and term. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-006 | Training schedules | Publish confirmed training sessions to eligible members. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-007 | Fixtures | Assign opponents, time and venue per match. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-008 | Tournaments | Define competition format, entrants and progression. | Tested (league format only; no knockout progression) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-009 | Match scheduling | Check academic, venue and team conflicts. | Tested (venue, team and selected players' class clashes) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-010 | Match results | Assigned official records and revises verified scores. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-011 | Standings | Derive standings from verified results and applicable rules. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-012 | Venue availability | Query bookable slots without disclosing private reservations. | Tested (taken times per room and date from classes and approved bookings; sports grounds only if listed as rooms) | lib/operations.ts, app/facilities; tests/campus-operations.test.ts, tests/campus-operations.e2e.ts |
| SP-013 | Equipment | Reserve and return team equipment. | Proposed | F |
| SP-014 | Travel coordination | Request authorized transport for competitions. | Proposed | F |
| SP-015 | Competition eligibility | Evaluate approved rules and show correctable evidence. | Tested (department enrolment rule only) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-016 | Participation verification | Verify who competed separately from roster membership. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-017 | Sporting achievements | Attach verified results to consented portfolios. | Tested (portfolio entry from verified participation) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-018 | Sports calendars | Publish authorized season dates. | Tested (fixtures and training listed; no season calendar entries) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-019 | Team announcements | Deliver relevant updates to team members. | Tested | db/031, db/087, lib/sports.ts, lib/automation.ts (in-app inbox), app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-020 | Interdepartmental competitions | Schedule department teams under approved rules. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-021 | Intercollege competitions | Validate external opponents and cross-institution sharing. | Tested (office-validated external opponents; no cross-institution sharing) | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-022 | Sports planning agents | Draft fixtures and plans for human review. | Proposed | F |
| SP-023 | Match officials | Assign officials and restrict result changes to authorized roles. | Tested | db/031, lib/sports.ts, app/sports; tests/sports.test.ts, tests/sports.e2e.ts |
| SP-024 | Tournament brackets | Advance teams according to event-specific verified outcomes. | Proposed | F |

## Smart Campus · student mobility

Eligible riders need trustworthy journey information. Open assigned trip → select boarding stop → inspect schedule or recent observations → act on verified alert. Data: eligibility, route, stops, direction, schedule, trip, vehicle, aggregate observations. Requires transport office and scoped feeds. W3/P1 scheduled service, live systems after authorization. Founder §11 and transport E1–16. AURA status reads only scoped data.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| TR-001 | Assigned route | Resolve eligible route and direction. | Tested | T |
| TR-002 | Bus identifier | Identify the vehicle assigned to the current trip. | Designed | T |
| TR-003 | Boarding stop | Select a stop on the eligible route. | Tested | T |
| TR-004 | Bus pass | Issue and present a scoped boarding entitlement. | Proposed | F |
| TR-005 | Pass validity | Check current dates, status and revocation. | Proposed | F |
| TR-006 | QR boarding | Verify a short-lived boarding credential with replay protection. | Tested (Chromium; the iPhone WebKit run is separate) | F |
| TR-007 | Trip schedule | Show scheduled stop and campus arrival with service date. | Designed | T |
| TR-008 | Live GPS | Show only authorized active-trip telemetry with freshness. | Tested (simulated fictional positions; no live device in a hosted run) | T |
| TR-009 | Route map | Display geometry, ordered stops and an accessible text equivalent. | Designed | T |
| TR-010 | Current bus position | Distinguish recent, stale and unavailable position. | Tested (simulated fictional positions; no live device in a hosted run) | T |
| TR-011 | Pickup ETA | Estimate time to the selected upcoming stop. | Tested | T |
| TR-012 | College ETA | Estimate arrival at campus with uncertainty. | Designed | T |
| TR-013 | Stop arrival predictions | Compute central estimates over ordered upcoming stops. | Designed | T |
| TR-014 | Actual stop events | Record authorized arrivals and departures. | Designed | T |
| TR-015 | Passed-stop status | Mark passed stops and suppress future ETA for them. | Designed | T |
| TR-016 | Bus occupancy | Show aggregate manual or approved sensor observation and source. | Designed | T |
| TR-017 | Available capacity | Distinguish permitted capacity, seat availability and unknown counts. | Designed | T |
| TR-018 | Delay alerts | Issue effective and expiring route-specific delay updates. | Designed | T |
| TR-019 | Cancellation alerts | Communicate cancellation and remove active estimates. | Designed | T |
| TR-020 | Diversion notices | Communicate confirmed route diversions. | Tested | T |
| TR-021 | Replacement vehicle notices | Identify a verified replacement and its capacity. | Tested | T |
| TR-022 | Arrival reminders | Opt in to timely, scoped notifications. | Designed | T |
| TR-023 | Alternative services | Show alternatives only when eligibility and availability are confirmed. | Proposed | F |
| TR-024 | Lost and found | Submit, privately match and resolve an item report. | Tested (private report resolved by the transport office; no item matching) | db/036, lib/cases.ts, app/cases; tests/pilot-foundation.test.ts, tests/pilot-foundation.e2e.ts |
| TR-025 | Transport incidents | Report an issue to an authorized responder. | Tested | db/036, lib/cases.ts, app/cases; tests/pilot-foundation.test.ts, tests/pilot-foundation.e2e.ts |
| TR-026 | Emergency information | Show institution-approved emergency procedures and channels. | Proposed | F |

## Smart Campus · transport operations

Dispatchers, transport managers, assigned conductors and stationary operators coordinate service. Configure → assign → operate → record evidence → review service. Data: routes, vehicles, devices, trips, alerts and aggregate counts. Access ends when assignment or trip ends; retain location only under approved policy. Depends on the operator and source authorization. W3/P1 schedule, W5–6 predictions and optimization. Founder §11 and transport mission.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| TO-001 | Route management | Version routes, directions and geometry. | Tested | T |
| TO-002 | Stop management | Maintain ordered stops and coordinates. | Tested | T |
| TO-003 | Vehicle management | Record vehicle identity and permitted capacity. | Tested | T |
| TO-004 | Operator assignments | Assign drivers and conductors to specific trips. | Tested (a driver bound to an assigned bus; no conductor assignment) | T |
| TO-005 | Device integration | Authenticate trip-bound devices, reject replay, invalid coordinates and stale updates. | Tested (simulated fictional positions and the bound driver phone; no live device in a hosted run) | T |
| TO-006 | Service schedules | Create trip instances and enforce lifecycle transitions. | Tested | T |
| TO-007 | Capacity management | Differentiate seated and total permitted capacity. | Designed | T |
| TO-008 | Pass administration | Issue, revoke and audit student transport passes. | Proposed | F |
| TO-009 | QR boarding verification | Reject duplicate, expired and revoked boarding proofs. | Tested (Chromium; the iPhone WebKit run is separate) | F |
| TO-010 | Authorized counts | Record count, source, correction and observation time. | Designed | T |
| TO-011 | Disruption management | Publish scoped alerts with effective and expiry times. | Designed | T |
| TO-012 | Incident response | Assign responders, record action and verify resolution. | Tested (assign, record outcome; the reporter reads the outcome, no reporter confirmation step) | db/036, lib/cases.ts, app/cases; tests/pilot-foundation.test.ts, tests/pilot-foundation.e2e.ts |
| TO-013 | Vehicle maintenance | Track faults, service dates and clearance before operation. | Proposed | F |
| TO-014 | Operational analytics | Review freshness, service performance and ETA errors. | Designed | T |
| TO-015 | Route optimization | Evaluate alternatives under cost, demand and privacy constraints. | Proposed | F |
| TO-016 | Transport command center | Monitor authorized active trips, disruptions and stale trackers. | Designed | T |
| TO-017 | Fictional simulation | Isolate labeled demo routes and telemetry from live operation. | Designed | T |
| TO-018 | Realtime delivery | Poll or subscribe securely with reconnect and stale-state handling. | Designed | T |
| TO-019 | Trip progression | Track scheduled, preparing, active, delayed, paused, completed and cancelled. | Designed | T |
| TO-020 | Operator safety | Provide safe stationary or conductor reporting and explicit tracking state. | Designed | T |

## Careers, research and opportunities

Students, placement and research offices, opted-in mentors, approved alumni and industry partners need verified pathways. Discover → explain eligibility → prepare → apply or join → track verified outcome. Data: source/expiry, skill evidence, requirements, consent and outcome. Depends on legitimate providers and accountable reviewers; no undisclosed profiling. W4/P1, recommendations W5. Founder §§3 and 12.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| CR-001 | Internship search | Discover active verified internships. | Tested | Staff-reviewed directory, lib/opportunities.ts and tests/opportunities.*. Eligibility is displayed for manual review. |
| CR-002 | Jobs and placement opportunities | Search roles and approved placement drives. | Tested | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-003 | Course discovery | Compare relevant courses with prerequisites and source links. | Proposed | F |
| CR-004 | NPTEL and SWAYAM discovery | Discover verified listings through permitted interfaces. | Proposed | F |
| CR-005 | Scholarships | Find applicable funding and application deadlines. | Tested | Staff-reviewed directory, lib/opportunities.ts and tests/opportunities.*. Eligibility is displayed for manual review. |
| CR-006 | Competitions | Compare verified competition requirements. | Tested | Staff-reviewed directory, lib/opportunities.ts and tests/opportunities.*. Eligibility is displayed for manual review. |
| CR-007 | Hackathons | Find challenges, deadlines and team eligibility. | Tested (verified listings; no team eligibility) | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-008 | Research opportunities | Find approved programs and openings. | Tested (verified research listings) | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-009 | Fellowships | Compare eligibility and funding terms. | Tested (verified listings; funding terms in the eligibility text) | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-010 | Eligibility matching | Explain requirements met, missing evidence and correction paths. | Tested (department enrolment requirement with a correction path) | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-011 | Skills and skill gaps | Compare evidenced skills with a selected goal. | Proposed | F |
| CR-012 | Career pathways | Map user-selected goals to courses, projects and opportunities. | Proposed | F |
| CR-013 | Résumé preparation | Draft and review a résumé using authorized portfolio data. | Tested (plain-text draft from profile and chosen portfolio records) | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-014 | Portfolios | Select and share evidence with revocable visibility. | Tested (the student portfolio, shared by profile visibility) | lib/student-life.ts, app/profile; tests/meetings-portfolio.test.ts, tests/sports.test.ts |
| CR-015 | Application drafts | Prepare required materials for applicant review. | Tested (statement draft) | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-016 | Application tracking | Track submission, status, deadlines and verified outcome. | Tested | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-017 | Mentor discovery | Find available mentors by approved expertise and request contact. | Tested | db/090, lib/mentor-discovery.ts, app/mentoring; tests/mentor-discovery.test.ts, tests/mentor-discovery.e2e.ts |
| CR-018 | Faculty research projects | Publish approved projects and scoped openings. | Tested | db/091, lib/research-openings.ts, tests/research-openings.test.ts, tests/research-openings.e2e.ts |
| CR-019 | Student research teams | Form opt-in teams and manage role-specific access. | Tested | db/092, lib/research-teams.ts, tests/research-teams.test.ts, tests/research-teams.e2e.ts |
| CR-020 | Laboratory access requests | Request facility access under safety and supervision rules. | Tested (students must name a current teacher as supervisor and the office decides; no safety-induction record) | lib/operations.ts, app/facilities; tests/campus-operations.test.ts, tests/campus-operations.e2e.ts |
| CR-021 | Industry challenges | Receive approved problem briefs and propose solutions. | Proposed | F |
| CR-022 | Startup ideas | Capture ideas and validate ownership and disclosure choices. | Proposed | F |
| CR-023 | Incubation | Track applications, reviews and milestones. | Proposed | F |
| CR-024 | Research milestones | Review authorized project and experiment outputs. | Proposed | F |
| CR-025 | Credential verification | Check authorized evidence and issuer provenance. | Proposed | F |
| CR-026 | Alumni collaboration | Coordinate approved alumni mentoring and projects. | Proposed | F |
| CR-027 | Industry collaboration | Manage approved participation without disclosing protected records. | Proposed | F |
| CR-028 | Certifications | Track learning credentials and verification status. | Proposed | F |
| CR-029 | Project discovery | Find eligible projects, mentors and resources. | Proposed | F |
| CR-030 | Team formation | Invite opted-in collaborators and track membership. | Proposed | F |
| CR-031 | Opportunity tracking | Save relevant opportunities and track decisions. | Tested | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-032 | Placement drives | Register eligible students and track authorized outcomes. | Tested | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-033 | Graduate outcomes | Aggregate verified outcomes with appropriate definitions. | Tested (office-recorded placement offers per department) | db/032, lib/careers.ts, lib/opportunities.ts, app/careers, app/opportunities; tests/careers.test.ts, tests/careers.e2e.ts |
| CR-034 | Grant applications | Track calls, budgets, approvals and decisions. | Proposed | F |
| CR-035 | Intellectual property disclosure | Route private disclosure to authorized reviewers. | Proposed | F |
| CR-036 | Experiment documentation | Record scoped experimental methods, evidence and revisions. | Proposed | F |
| CR-037 | Verified individual project contributions | A project participant submits an artifact with consent to share. A named reviewer verifies the contribution before it appears in a portfolio. Track reviewed artifacts and test withdrawal. | Proposed | Master plan §20 |

## Campus operations

Resource custodians, library/lab staff, facilities teams, requesters and approvers need verified availability and resolution. Request → validate → assign → record outcome → confirm or reopen. Data: resource, interval, custodian grant, service history and evidence. Depends on shared tenant identity, approval/audit and scheduling constraints. W3/P1. Founder §13.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| OP-001 | Classroom scheduling | Assign sections to rooms without overlapping confirmed use. | Tested (room, teacher and section clashes refused at publication) | lib/academic-day.ts; tests/academic-day.test.ts |
| OP-002 | Laboratory booking | Select authorized lab slots and obtain clearance. | Tested | db/033, lib/operations.ts, app/facilities; tests/campus-operations.test.ts, tests/campus-operations.e2e.ts |
| OP-003 | Equipment reservations | Request equipment, confirm custody, return and inspect condition. | Tested (office-issued custody with due date, return and condition) | db/033, lib/operations.ts, app/facilities; tests/campus-operations.test.ts, tests/campus-operations.e2e.ts |
| OP-004 | Library services | Search approved holdings and request institution-permitted services. | Tested | db/033, db/118, lib/operations.ts (placeHold, cancelHold, renewLoan, holds), app/facilities; tests/campus-operations.test.ts, tests/library-holds.test.ts, tests/campus-operations.e2e.ts, tests/library-holds.e2e.ts |
| OP-005 | Asset tracking | Record current location, custodian and equipment lifecycle. | Tested (current custodian, loan history, return condition and location moves with reasons; no retirement or disposal) | db/033, db/119, lib/operations.ts (moveEquipment, equipmentMoves), app/facilities; tests/campus-operations.test.ts, tests/equipment-moves.test.ts, tests/campus-operations.e2e.ts, tests/equipment-moves.e2e.ts |
| OP-006 | Maintenance | Assign repairs and verify completion. | Tested (repairs on the case engine: owner assignment, recorded outcome, and the reporter confirms the fix or reopens it) | db/025, db/110, lib/cases.ts, app/cases (facility kind); tests/policies-cases.test.ts, tests/policies-cases.e2e.ts, tests/facility-service.test.ts, tests/facility-service.e2e.ts |
| OP-007 | Facility issue reporting | Report a fault, attach evidence and track status. | Tested (any member reports a repair and tracks its state; no file evidence) | db/025, lib/cases.ts, app/cases (facility kind); tests/policies-cases.test.ts, tests/policies-cases.e2e.ts |
| OP-008 | Event venues | Confirm a conflict-free event reservation with a traceable responsible party and decision. | Tested | B |
| OP-009 | Resource allocation | Compare demand and assign available resources under policy. | Tested (seven-day room use from classes and approved bookings; no automatic allocation) | db/033, lib/operations.ts, app/facilities; tests/campus-operations.test.ts, tests/campus-operations.e2e.ts |
| OP-010 | Operational notices | Publish scoped maintenance and closure notices. | Tested (maintenance-or-closure kind and end date on college, department and class notices; the office can address one building, reaching people with a class or approved booking there in the next 14 days, the office and the principal) | db/078, db/111, lib/connected.ts, app/notices; tests/notices.test.ts, tests/building-notices.test.ts, tests/building-notices.e2e.ts |
| OP-011 | Incident management | Escalate incidents through approved response policies. | Tested (safety incidents to the office, readable by the principal; the office proposes the response window and the principal approves it; a report unassigned past it is flagged and the office and principal get an in-app alert; no phone or SMS paging) | db/080, db/110, lib/cases.ts, lib/automation.ts (safety-escalate), app/cases; tests/policies-cases.test.ts, tests/facility-service.test.ts, tests/facility-service.e2e.ts |
| OP-012 | Administrative workflows | Route campus requests to the responsible office. | Tested (service requests routed to the office queue) | db/019, lib/connected.ts; tests/operations.test.ts, tests/operations.e2e.ts |
| OP-013 | Staff assignment | Assign tasks to currently authorized staff. | Tested (office assigns repairs to current office staff; an owner whose staff membership ends cannot act, and the case is flagged for reassignment) | db/025, lib/cases.ts, app/cases (facility kind); tests/policies-cases.test.ts, tests/policies-cases.e2e.ts, tests/facility-service.test.ts |
| OP-014 | Approval management | Collect required approvals with reason and version. | Tested | db/033, db/122, lib/operations.ts (endorseBooking, decideBooking), app/facilities; tests/campus-operations.test.ts, tests/booking-approvals.test.ts, tests/campus-operations.e2e.ts, tests/booking-approvals.e2e.ts |
| OP-015 | Verified service completion | Record resolution evidence and allow confirmation or reopening. | Tested (outcome recorded; the reporter confirms it is fixed, which closes it for good, or reopens it within 14 days) | db/025, db/110, lib/cases.ts, app/cases (facility kind); tests/policies-cases.test.ts, tests/policies-cases.e2e.ts, tests/facility-service.test.ts, tests/facility-service.e2e.ts |
| OP-016 | Operational history | Inspect authorized events and decisions. | Tested (office audit viewer over event metadata, and a step history on each repair and safety report for the people who can read it; other record types have no per-record history) | lib/reporting.ts auditEvents, app/audit, db/110, lib/cases.ts, app/cases; tests/operations.test.ts, tests/operations.e2e.ts, tests/facility-service.test.ts, tests/facility-service.e2e.ts |
| OP-017 | Sustainability reporting | Measure resource use with documented provenance. | Proposed | F |

## AURA · shared agent platform

Authenticated user and accountable tool owners. Route task from session → scoped retrieval → bounded provider → exact proposal → human approval when needed → deterministic action → verified result. Data: agent/tool version, task, source references, approvals, usage, evidence. Depends on reliable authorized domain services. No implicit cross-role grants. W5/P1, advanced coordination W6. Founder §§14–15 and agent master §§6–10.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AI-001 | Agent gateway | Resolve user, tenant, active role and current club grant per tool. | Tested | A |
| AI-002 | Agent registry | Declare planner and read tool versions, scopes, domain services, limits and confirmation boundaries. | Tested | A; lib/aura/capabilities.ts, lib/aura/registry.ts; tests/aura-registry-limits.test.ts |
| AI-003 | Typed tool contracts | Validate event planning contracts and scoped read results, including timetable and pending work. | Tested | A; tests/aura-runtime.test.ts and tests/academic-day.e2e.ts |
| AI-004 | Provider interface | Invoke a deterministic provider behind a bounded interface. | Tested | A |
| AI-005 | Model-powered event suggestions | Generate grounded, editable suggestions with approved model, evaluation and spend caps. | In development | Structured event proposals exercised with a test provider. Live pilot pending. See AURA_ARCHITECTURE.md |
| AI-006 | Agent activity center | Inspect own event plan states, tools and saved draft references. | Tested | A |
| AI-007 | Explicit approvals | Confirm or cancel an expiring owned proposal and recheck grants. | Tested | A |
| AI-008 | Execution evidence | Return one private persisted draft on replay-safe confirmation. | Tested | A |
| AI-009 | Rate limits | Bound preview admission by account and institution. | Tested | A; event previews 20 per account and 200 per institution, requests 20 and 300, per rolling hour; lib/aura/registry.ts limits, lib/aura/tasks.ts, lib/aura/assistant.ts; tests/aura-registry-limits.test.ts |
| AI-010 | Cost management | Reserve and reconcile provider usage and spend per institution and feature. | In development | Tutor reservations and token estimates tested with injected transport. Billing reconciliation pending. See AURA_ARCHITECTURE.md |
| AI-011 | Context and knowledge | Retrieve only approved versions with document-level access and citations. | Tested (approved policy versions by audience, quoted with version citations; keyword matching, no model) | lib/aura/ask.ts, app/aura/ask; tests/ask-aura.test.ts, tests/ask-aura.e2e.ts |
| AI-012 | Agent orchestration | Bound planning and dependent tools with failure handling. | Tested (deterministic declared plans of up to five read tools with dependencies, step timeouts and skip-on-failure; no model planning) | lib/aura/orchestrator.ts (plans, checkPlan, executePlan), lib/aura/router.ts (“Brief me”), lib/aura/assistant.ts (persists step metadata, re-reads records through current grants), app/aura/page.tsx. tests/aura-orchestration.test.ts, tests/aura-orchestration.e2e.ts |
| AI-013 | Durable tasks and workers | Resume eligible long-running work with actual scheduler, cancellation and idempotent retries. | Tested (database schedules claimed once per interval across workers, failed runs retry within five minutes; admins cancel waiting, running or failed jobs and the worker is fenced; no hosted worker) | db/016_automation.sql + lib/automation.ts + scripts/worker.ts: transactional enqueue, leased SKIP LOCKED claims, fencing, backoff, dead-letter, admin retry, pause. db/123_worker_schedules.sql + lib/schedules.ts: retention and scheduled access ends run from worker_schedule; cancellation of running jobs; Automation Centre lists schedules and waiting or running work. tests/automation.test.ts, tests/worker-schedules.test.ts, tests/worker-schedules.e2e.ts |
| AI-014 | Agent execution logs | Persist task/tool metadata and outcomes for the deterministic planner. | Tested | A |
| AI-015 | Agent evaluation | Evaluate groundedness, prompt injection, model cost, tool selection and failure recovery. | Proposed | F |
| AI-016 | Authority levels L0–L4 | Enforce read, draft, confirmation, pre-authorized low-risk action and human-only sensitive decisions. | Tested | lib/aura/registry.ts (levels, allowance, human-only decisions for grades, credentials, money and permissions), lib/aura/capabilities.ts (each tool declares its level; lookup filters by allowance), lib/aura/router.ts (L4 requests refused before any tool or model), lib/aura/assistant.ts, lib/aura/tasks.ts; db/016_automation.sql keeps automation rules at L0–L3. tests/aura-authority.test.ts, tests/aura-runtime.test.ts |
| AI-017 | Institutional Knowledge Assistant | Explain enrollment-letter process from approved source and offer scoped next action. | Tested (local, no model) | lib/aura/ask.ts, app/aura/ask; tests/ask-aura.test.ts, tests/ask-aura.e2e.ts |
| AI-018 | Faculty Workflow Assistant | Prepare editable course assignment draft under current faculty authority. | Proposed | F |
| AI-019 | Policy and prompt versioning | Pin tool, prompt, model and source policy versions per run. | Tested (tool versions per request, prompt version and model per model call, planner version per event preview; Ask AURA answers cite policy versions but are not stored as runs) | db/126, lib/aura/assistant.ts promptVersion and pins, app/aura; tests/aura-runtime.test.ts, tests/aura.e2e.ts |
| AI-020 | Approval activity and retry | Inspect failed and pending work, with safe cancellation and retry where supported. | Tested (attention summary of open, closed and failed work; cancel and one-time retry of expired or cancelled event previews; failed chat requests are retried by asking again) | db/124, lib/aura/tasks.ts retryEventPlan and auraAttention, app/aura; tests/aura-retry.test.ts, tests/aura-retry.e2e.ts |

## AURA catalog · student and personal

Domain: AURA / student and personal. Intended users: authorized student and personal participants in the matching domain record above. Problem: repetitive retrieval, preparation and coordination. Select task → retrieve minimum authorized domain records → preview cited answer or draft → confirm allowed writes → return recorded evidence. Data, tools and grants follow that domain; no direct database or independent high-impact decisions. Requires tested domain tools, approved data sources, cost limit and evaluation. W5/P2. Origin: founder §14 and agent catalog §§7.1–7.7. Agents are proposed configurations, except the separate deterministic AI-008 path.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AGST-001 | Daily planner | organize current tasks and deadlines | Tested | lib/aura/catalog/student.ts, /aura/agents/daily-planner; tests/aura-catalog-runtime.test.ts |
| AGST-002 | Learning assistant | explain concepts from approved materials | Tested (approved course materials and approved course topics found and listed for the student's own course; explanations need an approved AI model) | lib/aura/catalog/student-learning.ts, /aura/agents/learning-assistant; tests/aura-catalog-student-learning.test.ts |
| AGST-003 | Assignment preparation | clarify instructions and review drafts | Tested (checklist from instructions, rubric criteria, deadline, submission rules, own submission state and a keyword check of a pasted draft; draft reviews need an approved AI model; never submits) | lib/aura/catalog/student-learning.ts, /aura/agents/assignment-preparation; tests/aura-catalog-student-learning.test.ts |
| AGST-004 | Exam preparation | prepare revision plans and practice | Tested (revision plan from published exams, approved course topics, practice quizzes, flashcards, attendance and open work; first session saved to the study plan on confirmation; question banks are teacher-only and not used) | lib/aura/catalog/student-learning.ts, /aura/agents/exam-preparation; tests/aura-catalog-student-learning.test.ts |
| AGST-005 | Course discovery | compare courses against goals | Tested (ranks catalog courses by fit with a typed goal or learning goals, with department, term, sections and teachers; credits and prerequisites are not recorded in the catalog) | lib/aura/catalog/student-learning.ts, /aura/agents/course-discovery; tests/aura-catalog-student-learning.test.ts |
| AGST-006 | Internship discovery | compare verified openings | Tested | lib/aura/catalog/student-learning.ts, /aura/agents/internship-discovery; tests/aura-catalog-student-learning.test.ts |
| AGST-007 | Career pathway | map goals to evidence | Tested | lib/aura/catalog/student-learning.ts, /aura/agents/career-pathway; tests/aura-catalog-student-learning.test.ts |
| AGST-008 | Application preparation | prepare an applicant-reviewed packet | Tested | lib/aura/catalog/student-learning.ts, /aura/agents/application-preparation; tests/aura-catalog-student-learning.test.ts |
| AGST-009 | Opportunity radar | find competitions and hackathons | Tested | lib/aura/catalog/student-campus.ts, /aura/agents/opportunity-radar; tests/aura-catalog-student-campus.test.ts |
| AGST-010 | Scholarship assistant | check scholarship requirements | Tested (checks enrolment, attendance, year or semester, seat number and bonafide certificate against own records for open scholarship listings, falling back to approved policies; marks, income, category and residence criteria are shown as cannot be checked, because NEXUS holds no such data) | lib/aura/catalog/student-campus.ts, /aura/agents/scholarship-assistant; tests/aura-catalog-student-campus.test.ts |
| AGST-011 | Project discovery | find opt-in teams and mentors | Tested (research openings, open research teams and published mentor listings, ranked by interest; read-only, no join or mentor request from the agent; course project teams are formed by teachers, not opt-in, so not listed) | lib/aura/catalog/student-campus.ts, /aura/agents/project-discovery; tests/aura-catalog-student-campus.test.ts |
| AGST-012 | Student services | prepare and track service requests | Tested | lib/aura/catalog/student.ts, /aura/agents/student-services, lib/connected.ts createRequest; tests/aura-catalog-runtime.test.ts |
| AGST-013 | Campus transport | read assigned service status | Tested (own route and stop, today's departures, active trip with ETA and signal, delay notices from the last 7 days and replacement buses, through rider-scoped readers) | lib/aura/catalog/student-campus.ts, /aura/agents/campus-transport; tests/aura-catalog-student-campus.test.ts |
| AGST-014 | Club discovery | find recognized communities | Tested | lib/aura/catalog/student-campus.ts, /aura/agents/club-discovery, lib/club-views.ts ownClubMemberships, lib/club-departments.ts visibleClubDepartments; tests/aura-catalog-student-campus.test.ts |
| AGST-015 | Personal portfolio | organize verified achievements | Tested (groups verified certificates, accepted milestones, published results, sports fixtures and attained course outcomes; adds one record to the portfolio after confirmation; portfolio order is not saved, portfolio_item has no order column) | lib/aura/catalog/student-campus.ts, /aura/agents/personal-portfolio; tests/aura-catalog-student-campus.test.ts |

## AURA catalog · faculty

Domain: AURA / faculty. Intended users: authorized faculty participants in the matching domain record above. Problem: repetitive retrieval, preparation and coordination. Select task → retrieve minimum authorized domain records → preview cited answer or draft → confirm allowed writes → return recorded evidence. Data, tools and grants follow that domain; no direct database or independent high-impact decisions. Requires tested domain tools, approved data sources, cost limit and evaluation. W5/P2. Origin: founder §14 and agent catalog §§7.1–7.7. Agents are proposed configurations, except the separate deterministic AI-008 path.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AGFT-001 | Teaching preparation | draft lesson plans | Tested (lesson outline from the next classes, course plan, materials and coming assessments; plan topics saved as the draft course plan on confirmation; the written teaching narrative needs an approved AI model) | lib/aura/catalog/faculty.ts, /aura/agents/teaching-preparation; tests/aura-catalog-faculty.test.ts |
| AGFT-002 | Assessment creation | prepare aligned questions | Tested (bank questions picked by topic and marks, saved as an unpublished assignment on confirmation; the bank records no difficulty, so marks are used; writing new questions needs an approved AI model) | lib/aura/catalog/faculty.ts, /aura/agents/assessment-creation; tests/aura-catalog-faculty.test.ts |
| AGFT-003 | Rubric assistant | propose rubric-based evaluation | Tested (rubric criteria and a scoring sheet with saved scores; never saves a grade; judging the work against the rubric needs an approved AI model) | lib/aura/catalog/faculty.ts, /aura/agents/rubric-assistant; tests/aura-catalog-faculty.test.ts |
| AGFT-004 | Feedback drafting | draft editable feedback | Tested | lib/aura/catalog/faculty.ts, /aura/agents/feedback-drafting; tests/aura-catalog-faculty.test.ts |
| AGFT-005 | Classroom understanding | analyze concept-level evidence | Tested (first-try correct counts per practice-quiz question, course outcome attainment and attendance per class, weakest concepts flagged; question-bank topics are not linked to quiz results) | lib/aura/catalog/faculty.ts, /aura/agents/classroom-understanding; tests/aura-catalog-faculty.test.ts, lib/quizzes.ts quizQuestionResults, lib/class-roster.ts sessionAttendance |
| AGFT-006 | Academic intervention | propose support activities | Tested | lib/aura/catalog/faculty.ts, /aura/agents/academic-intervention; tests/aura-catalog-faculty.test.ts, lib/faculty.ts missingWork, lib/cases.ts openCase |
| AGFT-007 | Faculty scheduling | propose changes to commitments | Tested (read-only: clashes and free weekday slots between 9 AM and 5 PM; no service creates a change request, since class changes are office-only and meetings invite people) | lib/aura/catalog/faculty.ts, /aura/agents/faculty-scheduling; tests/aura-catalog-faculty.test.ts |
| AGFT-008 | Student mentorship | coordinate follow-ups | Tested | lib/aura/catalog/faculty.ts, /aura/agents/student-mentorship; tests/aura-catalog-faculty.test.ts |
| AGFT-009 | Project supervision | review milestones | Tested | lib/aura/catalog/faculty.ts, /aura/agents/project-supervision; tests/aura-catalog-faculty.test.ts |
| AGFT-010 | Faculty research | synthesize accessible literature | Tested (readable research projects with their milestone evidence; no reference list is stored and faculty have no reader for research openings; the written synthesis needs an approved AI model) | lib/aura/catalog/faculty.ts, /aura/agents/faculty-research; tests/aura-catalog-faculty.test.ts |
| AGFT-011 | Faculty reporting | prepare course reports | Tested | lib/aura/catalog/faculty.ts, /aura/agents/faculty-reporting; tests/aura-catalog-faculty.test.ts |
| AGFT-012 | Faculty communication | draft scoped notices | Tested | lib/aura/catalog/faculty.ts, /aura/agents/faculty-communication; tests/aura-catalog-faculty.test.ts, lib/connected.ts draftNotice |

## AURA catalog · department

Domain: AURA / department. Intended users: authorized department participants in the matching domain record above. Problem: repetitive retrieval, preparation and coordination. Select task → retrieve minimum authorized domain records → preview cited answer or draft → confirm allowed writes → return recorded evidence. Data, tools and grants follow that domain; no direct database or independent high-impact decisions. Requires tested domain tools, approved data sources, cost limit and evaluation. W5/P2. Origin: founder §14 and agent catalog §§7.1–7.7. Agents are proposed configurations, except the separate deterministic AI-008 path.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AGHD-001 | Department briefing | summarize department records | Tested | lib/aura/catalog/department.ts, /aura/agents/department-briefing; tests/aura-catalog-department.test.ts |
| AGHD-002 | Workload planning | propose teaching allocations | Tested (current load, balanced proposal for offerings without a teacher, sent to the office as an allocation proposal after confirmation; no teaching-hour limit is recorded, so load compares offerings and scheduled classes with the department average) | lib/aura/catalog/department.ts, /aura/agents/workload-planning; tests/aura-catalog-department.test.ts |
| AGHD-003 | Timetable optimization | compare feasible timetables | Tested (compares the office's draft timetable week by week, with clashes, room use and teacher hours; does not generate alternative timetables, the office publishes) | lib/aura/catalog/department.ts, /aura/agents/timetable-optimization; tests/aura-catalog-department.test.ts |
| AGHD-004 | Academic quality | organize verified evidence | Tested | lib/aura/catalog/department.ts, /aura/agents/academic-quality; tests/aura-catalog-department.test.ts |
| AGHD-005 | Department workflow | identify approvals and bottlenecks | Tested (exceptions, outcome, research, development, plan and allocation approvals, cases and correction counts, oldest first, with bottlenecks; student sign-up approvals are decided by teachers and not visible to the HOD) | lib/aura/catalog/department.ts, /aura/agents/department-workflow, lib/corrections.ts departmentCorrections; tests/aura-catalog-department.test.ts |
| AGHD-006 | Research coordination | summarize approved projects | Tested (approved and completed projects, milestones, overdue work, openings and proposals; research team membership is not readable by the HOD) | lib/aura/catalog/department.ts, /aura/agents/research-coordination; tests/aura-catalog-department.test.ts |
| AGHD-007 | Resource planning | compare lab and room demand | Tested | lib/aura/catalog/department.ts, /aura/agents/resource-planning, lib/reporting.ts departmentResourceDemand; tests/aura-catalog-department.test.ts |
| AGHD-008 | Department communication | draft department updates | Tested | lib/aura/catalog/department.ts, /aura/agents/department-communication, lib/connected.ts draftNotice; tests/aura-catalog-department.test.ts |
| AGHD-009 | Department improvement | track improvement actions | Tested | lib/aura/catalog/department.ts, /aura/agents/department-improvement; tests/aura-catalog-department.test.ts |

## AURA catalog · leadership

Domain: AURA / leadership. Intended users: authorized leadership participants in the matching domain record above. Problem: repetitive retrieval, preparation and coordination. Select task → retrieve minimum authorized domain records → preview cited answer or draft → confirm allowed writes → return recorded evidence. Data, tools and grants follow that domain; no direct database or independent high-impact decisions. Requires tested domain tools, approved data sources, cost limit and evaluation. W5/P2. Origin: founder §14 and agent catalog §§7.1–7.7. Agents are proposed configurations, except the separate deterministic AI-008 path.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AGEX-001 | Executive briefing | prepare factual executive reports | Tested | lib/aura/agents/leadership.ts (executive briefing); tests/aura-agents-leadership.test.ts; reads institutionSummary, operationsReport, qualityIndicators, campusOperations, improvementActions, latestDigest; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGEX-002 | Strategic planning | compare institutional options | Tested | lib/aura/agents/leadership.ts (strategic planning: weighted ranking and ±20% weight sensitivity of typed options); tests/aura-agents-leadership.test.ts; reads qualityIndicators, improvementActions; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGEX-003 | Resource simulation | evaluate scenarios and assumptions | Tested | lib/aura/agents/leadership.ts (resource simulation, simulateRooms); tests/aura-agents-leadership.test.ts; reads resourcePlanning; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGEX-004 | Accreditation evidence | organize approved documents | Tested | lib/aura/agents/leadership.ts (accreditation evidence pack from approved records only); tests/aura-agents-leadership.test.ts; reads publishedPolicies, programme and course outcomes, offeringAttainment, improvementActions, qualityIndicators; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGEX-005 | Institutional operations | identify unresolved issues | Tested | lib/aura/agents/leadership.ts (unresolved issues); tests/aura-agents-leadership.test.ts; reads operationsReport, campusOperations, improvementActions; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGEX-006 | Institutional opportunity | identify partnership or grant options | Tested | lib/aura/agents/leadership.ts (institutional opportunity); tests/aura-agents-leadership.test.ts; reads institutionOpportunities, institutionOpenings (new, principal/admin only), researchProjects; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGEX-007 | Leadership follow-up | prepare reminders for approved work | Tested | lib/aura/agents/leadership.ts (leadership follow-up reminders by owner); tests/aura-agents-leadership.test.ts; reads improvementActions, meetings; writes createAction (a follow-up action owned by the principal) after confirmation; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
## AURA catalog · administration

Domain: AURA / administration. Intended users: authorized administration participants in the matching domain record above. Problem: repetitive retrieval, preparation and coordination. Select task → retrieve minimum authorized domain records → preview cited answer or draft → confirm allowed writes → return recorded evidence. Data, tools and grants follow that domain; no direct database or independent high-impact decisions. Requires tested domain tools, approved data sources, cost limit and evaluation. W5/P2. Origin: founder §14 and agent catalog §§7.1–7.7. Agents are proposed configurations, except the separate deterministic AI-008 path.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AGOF-001 | Document preparation | prepare editable documents | Tested | lib/aura/agents/administration.ts (document preparation); tests/aura-agents-administration.test.ts; reads certificatePreview (new), certificates; writes draftCertificate after confirmation; issuing stays with the office; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-002 | Application verification | flag missing evidence | Tested | lib/aura/agents/administration.ts (application verification: draft certificates, placement applications, leave letters); tests/aura-agents-administration.test.ts; reads certificates, placementApplicants, cases, studentRecords (new); read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-003 | Request routing | recommend responsible office | Tested | lib/aura/agents/administration.ts (request routing by fixed rules and workload); tests/aura-agents-administration.test.ts; reads requests, requestStaff, cases; writes assignRequest or assignCase for the one chosen item after confirmation; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-004 | Records assistant | locate permitted records | Tested | lib/aura/agents/administration.ts (records assistant); tests/aura-agents-administration.test.ts; reads findStudents, certificates, requests, cases; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-005 | Account lifecycle | prepare access-change requests | Tested | lib/aura/agents/administration.ts (account lifecycle checklist and access-change request text); tests/aura-agents-administration.test.ts; reads scheduledEnds, institutionCatalog, requests, cases, requestStaff; read-only, changes no access; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-006 | Procurement | prepare purchase comparisons | Tested | lib/aura/agents/administration-services.ts (procurement comparison of typed quotes: totals, lowest compliant, weighted ranking); tests/aura-agents-administration-services.test.ts; reads equipmentStatus; read-only, nothing is bought; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-007 | Examination planning | draft invigilation and room plans | Tested | lib/aura/agents/administration-services.ts (examination room and invigilator plan); tests/aura-agents-administration-services.test.ts; reads examOptions, exams, activeFaculty, examSlotContext (new, exam cell only); writes draftExam after confirmation; publishing stays with the exam cell; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-008 | Knowledge assistant | answer from approved policies | Tested | lib/aura/agents/administration-services.ts (cited passages from approved policies, keyword retrieval, no model); tests/aura-agents-administration-services.test.ts; reads publishedPolicies; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-009 | Workflow design | draft forms and transition policies | Tested | lib/aura/agents/administration-services.ts (workflow design checks, transition and form tables); tests/aura-agents-administration-services.test.ts; reads policyVersions; writes draftPolicy after confirmation; approval stays with the principal; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGOF-010 | Library assistant | locate permitted holdings and circulation workflows | Tested | lib/aura/agents/administration-services.ts (library holdings, availability and own or overdue loans); tests/aura-agents-administration-services.test.ts; reads holdings, loans; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
## AURA catalog · community

Domain: AURA / community. Intended users: authorized community participants in the matching domain record above. Problem: repetitive retrieval, preparation and coordination. Select task → retrieve minimum authorized domain records → preview cited answer or draft → confirm allowed writes → return recorded evidence. Data, tools and grants follow that domain; no direct database or independent high-impact decisions. Requires tested domain tools, approved data sources, cost limit and evaluation. W5/P2. Origin: founder §14 and agent catalog §§7.1–7.7. Agents are proposed configurations, except the separate deterministic AI-008 path.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AGCM-001 | Club creation | prepare recognition proposals | Tested | lib/aura/agents/community.ts (club proposal); tests/aura-agents-community.test.ts; reads catalogOptions, clubs; writes changeClub draft after confirmation; submission stays a human step; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-002 | Club administration | organize members and tasks | Tested | lib/aura/agents/community.ts (club administration); tests/aura-agents-community.test.ts; reads clubView, clubTasks with an officer grant; writes addClubTask after confirmation; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-003 | Event planning | prepare model-assisted event proposals after organizer review | In development | lib/aura/agents/community.ts (event planning: schedule, clashes, capacity, checklist deterministic; wording needs an approved model, tested with a fixture model only); tests/aura-agents-community.test.ts; writes a private event draft after confirmation. Partially implemented (needs approved model); runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-004 | Event promotion | draft event communications | Tested | lib/aura/agents/community.ts (event announcement text from the event record); tests/aura-agents-community.test.ts; reads clubView; read-only (club notices publish at once, so nothing is posted); runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-005 | Volunteer coordination | prepare shifts | Tested | lib/aura/agents/community.ts (volunteer shifts from active members); tests/aura-agents-community.test.ts; reads clubView; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-006 | Budget proposal | prepare budget estimates | Tested | lib/aura/agents/community.ts (budget estimate with contingency and cost per attendee); tests/aura-agents-community.test.ts; reads clubView; read-only, no money moves; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-007 | Sponsorship preparation | draft outreach for separate external approval | Tested | lib/aura/agents/community.ts (sponsorship letter draft); tests/aura-agents-community.test.ts; reads clubView; read-only, nothing is sent; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-008 | Team formation | suggest opted-in collaborators | Tested | lib/aura/agents/community.ts (team formation from people who chose to share); tests/aura-agents-community.test.ts; reads discoverableProfiles (new), mentorDiscovery, researchTeams; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-009 | Competition assistant | organize entry checklists | Tested | lib/aura/agents/community-programs.ts (competition entry checklists); tests/aura-agents-community-programs.test.ts; reads opportunities, myApplications, eligibility; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-010 | Sports tournament | prepare fixtures and standings | Tested | lib/aura/agents/community-programs.ts (round-robin fixtures and standings); tests/aura-agents-community-programs.test.ts; reads sportsOverview; read-only (scheduling fixtures stays with the sports workflow); runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-011 | Sports training planner | prepare coach-reviewed sessions | Tested | lib/aura/agents/community-programs.ts (weekly training plan for coach review); tests/aura-agents-community-programs.test.ts; reads sportsOverview; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-012 | Club project | track technical milestones | Tested | lib/aura/agents/community-programs.ts (club milestones from meeting decisions and tasks); tests/aura-agents-community-programs.test.ts; reads officerClubs, clubTasks; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-013 | Club achievement | prepare evidence for verification | Tested | lib/aura/agents/community-programs.ts (club achievement evidence marked not verified, for staff); tests/aura-agents-community-programs.test.ts; reads clubView, clubTasks, eventExtras; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-014 | Leadership handover | prepare transition documentation | Tested | lib/aura/agents/community-programs.ts (leadership handover document for the club lead); tests/aura-agents-community-programs.test.ts; reads clubView, clubTasks, clubNotices; read-only, no role moves; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCM-015 | Cross-club collaboration | propose explicitly shared work | Tested | lib/aura/agents/community-programs.ts (cross-club collaboration proposal); tests/aura-agents-community-programs.test.ts; reads clubView, clubs, clubDepartment, upcomingEvents; writes one private event draft in the caller's club after confirmation; the partner club is not contacted; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
## AURA catalog · campus operations

Domain: AURA / campus operations. Intended users: authorized campus operations participants in the matching domain record above. Problem: repetitive retrieval, preparation and coordination. Select task → retrieve minimum authorized domain records → preview cited answer or draft → confirm allowed writes → return recorded evidence. Data, tools and grants follow that domain; no direct database or independent high-impact decisions. Requires tested domain tools, approved data sources, cost limit and evaluation. W5/P2. Origin: founder §14 and agent catalog §§7.1–7.7. Agents are proposed configurations, except the separate deterministic AI-008 path.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| AGCP-001 | Route planning | propose route and stop changes | Tested | lib/aura/agents/campus-transport.ts (route and stop change proposals with evidence); tests/aura-agents-transport.test.ts; reads transportCatalog, routeStopDemand, officeTripLoads (new, transport office only), transportOversight; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-002 | Transport status | summarize verified trip state | Tested | lib/aura/agents/campus-transport.ts (verified trip state for a day); tests/aura-agents-transport.test.ts; reads officeTripStatus (new, transport office only); read-only, unknown positions stay unknown; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-003 | Delay communication | draft alerts from confirmed events | Tested | lib/aura/agents/campus-transport.ts (rider update text in English and Kannada from a recorded disruption); tests/aura-agents-transport.test.ts; reads officeDisruptions, renderDisruption; read-only, nothing is sent; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-004 | ETA analysis | measure prediction error | Tested | lib/aura/agents/campus-transport.ts (ETA error by route and stop, replayed from accepted positions); tests/aura-agents-transport.test.ts; reads officeTrackHistory (new), officeEtaFeedback, computeTransportEta; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-005 | Capacity monitoring | summarize aggregate occupancy | Tested | lib/aura/agents/campus-transport.ts (aggregate occupancy against seats and permitted capacity); tests/aura-agents-transport.test.ts; reads officeTripLoads (new, counts only); read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-006 | Maintenance coordination | coordinate faults and repair evidence | Tested | lib/aura/agents/campus-transport.ts (faults, missing repair records and service due by bus); tests/aura-agents-transport.test.ts; reads maintenanceCoordination (new); writes one open maintenance record through changeMaintenance after confirmation; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-007 | Laboratory resource | find authorized equipment and booking options | Tested | lib/aura/agents/campus.ts (laboratory resource: earliest free slot); tests/aura-agents-campus.test.ts; reads bookableRooms (new), busyTimes, bookings, equipmentStatus; writes requestBooking (a room request for the office) after confirmation; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-008 | Campus resource | identify allocation conflicts | Tested | lib/aura/agents/campus.ts (allocation conflicts); tests/aura-agents-campus.test.ts; reads allocationConflicts (new, office/principal only), resourcePlanning; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-009 | Facilities reporting | summarize service backlogs | Tested | lib/aura/agents/campus.ts (service backlog); tests/aura-agents-campus.test.ts; reads campusOperations, cases, caseSummary, operationsReport; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
| AGCP-010 | Industry collaboration | prepare scoped research and partnership coordination | Tested | lib/aura/agents/campus.ts (research and partnership coordination plan); tests/aura-agents-campus.test.ts; reads researchProjects, departmentOpenings, researchTeams, opportunities; read-only; runs on lib/aura/catalog/catalog-b.ts (shared catalog runtime, db/180) |
## Research and invention portfolio

Researchers and authorized design partners investigate mechanisms against existing alternatives. Define problem and baseline → test opt-in prototype → measure outcomes and guardrails → retain or revise hypothesis. Requires curated, authorized evidence and appropriate pilot policy; private data access is purpose-specific. W6/P2. Founder §15 and innovation directives. No novelty or performance claims.

| ID | Capability | Functional workflow or acceptance outcome | Status | Evidence |
| --- | --- | --- | --- | --- |
| INV-001 | Institutional Outcome Graph | Test explicit relationships from learning and opportunities to verified outcomes. | Tested (prototype and baseline measurement from records; the hypothesis needs an opt-in student pilot that rates suggestions to evaluate) | lib/innovation/graphs.ts, /innovation/outcome-graph; tests/innovation-graphs.test.ts |
| INV-002 | Institutional Knowledge Graph | Compare linked authorized institutional sources with scoped text search. | Tested (prototype and baseline measurement from records; result relevance needs a pilot where people rate linked sources; course materials are linked by title and note only) | lib/innovation/graphs.ts, /innovation/knowledge-graph; tests/innovation-graphs.test.ts |
| INV-003 | Learning Recovery Engine | Compare approved targeted practice and reassessment with usual learning support. | Tested (prototype and baseline measurement from records; targeted re-practice of missed questions and later outcome attainment compared for opted-in students; the hypothesis needs an opt-in pilot with at least 5 students per group to evaluate learning gains) | lib/innovation/learning.ts, /innovation/learning-recovery; tests/innovation-learning.test.ts |
| INV-004 | Socratic Blind-Spot Navigator | Test whether guided questioning reveals correctable concept gaps. | Tested (prototype and baseline measurement from records; topic-grouped weak spots and question ladders from approved outcomes and released bank questions; the guided Socratic dialogue needs an approved AI model, and whether it corrects gaps needs an opt-in pilot) | lib/innovation/learning.ts, /innovation/blind-spot-navigator; tests/innovation-learning.test.ts |
| INV-005 | Knowledge Compression and Learning Studio | Evaluate concise representations for comprehension and fidelity. | Tested (prototype and baseline measurement from records; extractive outlines of current text materials with word counts and coverage of outcome terms and plan topics as a fidelity check; generated summaries need an approved AI model, PDFs are not read, and comprehension needs an opt-in pilot) | lib/innovation/learning.ts, /innovation/knowledge-compression; tests/innovation-learning.test.ts |
| INV-006 | Opportunity Equity Engine | Compare eligible reach and outcomes with existing channels. | Tested (prototype and baseline measurement from records; the effect on applications and on the gap between groups needs a pilot that sends the targeted list) | lib/innovation/graphs.ts, /innovation/opportunity-equity; tests/innovation-graphs.test.ts |
| INV-007 | Campus Execution Engine | Prove reusable workflows across multiple verified services. | Tested (prototype and baseline measurement from records; the rule-routing share is projected, so the hypothesis needs a pilot that routes by rule to evaluate) | lib/innovation/operations.ts, /innovation/campus-execution-engine; tests/innovation-operations.test.ts |
| INV-008 | Institutional Friction Map | Compare wait, rework and resolution before and after simplification. | Tested (prototype and baseline measurement from records; before and after is not causal and accessibility needs user feedback, so the hypothesis needs a recorded simplification in a pilot) | lib/innovation/operations.ts, /innovation/institutional-friction-map; tests/innovation-operations.test.ts |
| INV-009 | Institutional Dependency Graph | Map validated cross-unit dependencies and investigate delays. | Tested (prototype and baseline measurement from records; links show where time passed, not why, so the hypothesis needs a pilot investigation of real delays) | lib/innovation/operations.ts, /innovation/institutional-dependency-graph; tests/innovation-operations.test.ts |
| INV-010 | Campus Decision Simulator | Compare feasible resource or timetable alternatives with explicit assumptions. | Tested (prototype and baseline measurement from records; placement is greedy and ignores teacher preferences, so the hypothesis needs office review of simulated alternatives in a pilot) | lib/innovation/operations.ts, /innovation/campus-decision-simulator; tests/innovation-operations.test.ts |
| INV-011 | Club Collaboration Graph | Test whether opt-in links produce useful shared projects. | Tested (prototype and baseline measurement from records; whether links produce useful shared projects needs a pilot with club officers) | lib/innovation/graphs.ts, /innovation/club-collaboration; tests/innovation-graphs.test.ts |
| INV-012 | Verified Skill and Achievement Passport | Test portable, revocable evidence under issuer and learner control. | Tested (students issue revocable, expiring passport links of chosen verified records; a public page re-checks each record with its issuer; the experiment compares passports with office letter requests; the hypothesis needs an opt-in pilot with employers; browser journey written, not yet run) | db/201, lib/passport.ts, lib/innovation/passport.ts, app/passport, app/passport/[token], /innovation/skill-passport; tests/passport.test.ts, tests/passport.e2e.ts |
| INV-013 | Faculty Teaching Improvement Loop | Evaluate source-linked instructional changes and learning outcomes. | Tested (prototype and baseline measurement from records; source-linked material versions, approved plan revisions and rubric changes with first-try practice and outcome attainment before and after each course's first change; the hypothesis needs a multi-term pilot) | lib/innovation/learning.ts, /innovation/teaching-improvement; tests/innovation-learning.test.ts |
| INV-014 | Student-to-Research-to-Industry Network | Test whether authorized mentoring and project links yield verified collaborations. | Tested (prototype and baseline measurement from records; the comparison is associative and needs an opt-in pilot offering linked suggestions to evaluate) | lib/innovation/graphs.ts, /innovation/research-industry-network; tests/innovation-graphs.test.ts |
| INV-015 | Governed Agent Execution Network | Evaluate bounded multi-step execution with approval and verifiable outcomes. | Tested (prototype and baseline measurement from records; chains are replayed over drafts made one after another, so the hypothesis needs an opt-in pilot in which chains actually run) | lib/innovation/operations.ts, /innovation/governed-agent-execution; tests/innovation-operations.test.ts |
