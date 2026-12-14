# NEXUS VNext: institution-wide workspace expansion
Founder request, 14 Dec 2026. Requirements and research hypotheses, not implementation or authorization.

## Architecture
Keep the existing seven primary roles and specialist/domain grants where possible. Inspect ID-008, AD-019 and current permission code before proposing a migration. Define authority by institution, department, resource, assigned post, operation and effective dates; do not grant generic admin access to specialists. A user with several duties gets a scoped task inbox and contextual workspace switching. Management/trustees are not automatically principals or entitled to individual academic records. Guardians are consent-bound. Preserve all existing stable IDs. Registry audit found DH-028 repeated; investigate distinct semantics and fix traceability without silently renumbering historic IDs. Recalculate unique vs row counts.

## Workspace / outcome matrix
P0 = daily pilot and safety blockers; P1 = next validated specialist workflows; P2 = optional, research/approval first. Priority depends on actual institution and current capability readiness.

| Workspace | Deliverable journeys (not extra menus) | Registry anchors / gap candidates | Priority |
| --- | --- | --- | --- |
| Student | next class, materials, submissions, attendance corrections, marks, academic plan, requests, activities and career | SA, PL, SL, CR | P0 |
| Faculty | roster attendance and correction, teaching plans, materials, rubrics, evaluation, mentoring, substitution | FC, DH-032/033 | P0 |
| HOD | course coverage, allocation, exceptions, approvals, lab resources, outcome evidence | DH | P0 |
| Principal | institution exceptions, decisions, academic and operational aggregates, improvement ownership | LE | P0 |
| College office | onboarding, roster, document requests, dispatch, staff work queues, record correction, audit | AD-001–024 | P0 |
| Management/governance | approved budget, aggregate performance, policy versions, resolutions and follow-up; no indiscriminate student record access | LE, AD-019/021; validate new authority | P1 |
| Examination cell | schedule and clashes, approved eligibility, seating/hall allocation, invigilation, confidential publication, corrections | AD-009/029, LE-008 | P1 |
| Finance | approved dues, receipts/reconciliation, scholarships, budgets, purchase approvals, exports to accounting; no fake settlement | AD-013–016/030, LE-006 | P1 |
| HR | staff records, onboarding/offboarding, leave, substitutions, workload, training; payroll integration only after approval | AD-002–004, DH-032/033 | P1/P2 |
| Laboratory | equipment inventory, booking with qualification, check-out/return, faults, consumables, preventive maintenance, experiment preparation and approved assessment | DH-018/019, AD-026, OP-002/003/005/006 | P1 |
| Library | catalogue and availability, hold, issue/renew/return, overdue policy, stock reconciliation, acquisition request; integrate existing ILS where present | AD-025, OP-004 | P1 |
| Sports | trials, team roster, fixtures, brackets, venues, results approval, equipment issue, participation evidence, travel coordination | SP, AD-033 | P1 |
| Placement | employer verification, eligible drives, applications, interview rounds, approved placement outcomes and aggregate reports | CR, AD-028, LE-014 | P1 |
| Research | project and mentor matching, ethical approval status, grants, publication records, shared facility use | CR, DH-017, AD-027 | P1 |
| Clubs | events, membership, officer terms, approval, resources, budgets, participation and handover | CL | P1 |
| Transport office and driver | route publishing, assigned trips, disruptions, boarding, safe stationary actions and stale-data labels | TR, TO | P0 for enabled pilot |
| Facilities | room booking, issue reporting, assignment, repair evidence, assets, procurement and maintenance | OP, AD-031/032 | P1 |
| Hostel | allocation, room inventory, maintenance, approved visitor/leave processes; collect only necessary data | discovery, no assumed coverage | P2 |
| Student support | confidential assistance, grievance/anti-ragging routing, case-specific authorized access, escalation and resolution; no medical diagnosis | AD-017/036, DH-014 | P0 safety paths if enabled |
| Accreditation | approved CO/PO methods, evidence, completeness, review, export, improvement actions | DH-012/013/024/025, LE-017 | P1 |
| Alumni | opt-in directory, mentoring, event participation, voluntary opportunities | CL-015, CR; validate coverage | P2 |
| Guardian | verified relationship, explicit grants, expiry and revocation, student-controlled sharing when applicable | GU | approval required |
| AURA | contextual retrieval and calculation first, drafts, explicit approval, traceable execution, provider fallback | AI, AG* | P1 |

## External research anchors
- Samarth official suite and role matrix: https://docs.samarth.ac.in/ and https://about.samarth.ac.in/docs/product/user-roles-of-samarth-modules/ — specialist permissions, academic/employee/finance/governance boundaries.
- Moodle teaching guide: https://docs.moodle.org/500/en/Teaching_with_Moodle — course-centric assessment and activity completion.
- Koha manual: https://koha-community.org/manual/latest/en/html/using-koha.html — cataloguing/circulation/acquisitions/serials. Prefer integration when existing library software is authoritative.
- University of Melbourne iLab: https://research.unimelb.edu.au/facilities/infrastructure/ilab/ilab-booking-system and Agilent resource scheduling: https://www.agilent.com/en/service/laboratory-services/lab-operations-management/core-facilities-management/resource-scheduling — equipment training and booking access.
- IMLeagues product walkthrough: https://www.imleagues.com/Walkthrough.aspx — team registration, scheduling, officiating, facilities; vendor feature descriptions, not independent efficacy evidence.

## Integration order and authority
First discover incumbent institution systems. Prefer approved imports/exports and read-only links before sync or writes. Calendar ICS, approved email and file links are low-complexity candidates; Koha/Moodle/Google Workspace/Microsoft 365/Tally or existing SIS adapters only after confirming ownership, available APIs and contract terms. For each adapter: purpose, canonical source, identity mapping, minimum scopes, consent, institutional owner, credentials held server-side, quota/cost, deletion/revocation, conflict rules, retries/idempotency, failure states and fixture/hosted acceptance. No personal connector credentials in college deployment; no real student records or paid calls without approval. No automatic financial, grade, safety or disciplinary decisions.

## Implementation gates
Map each workspace to existing routes, domain services, stable feature IDs, scoped permissions, actual data and integrations. Preserve and deepen before adding. Each P0/P1 journey requires positive persistence, denied scope, malformed data, cancellation, retry and duplicate handling, mobile/desktop, accessibility, and honest availability. Specialist permissions must be tested for cross-department, expired grants and unrelated records. Capture screenshots with fictional data and validate with role owners before rollout.
Apply M1–M10 to each significant workflow and component, using prior handoff definitions. Prioritize complete vertical slices (student + teacher + office, then library/lab/sports). Do not expose 24 workspaces as a global menu. Do not merge or deploy without owner approval. No feature is complete because its name or route exists.
