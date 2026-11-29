# AURA agent registry

| Agent | Status | Purpose and policy |
| --- | --- | --- |
| CLUBVERSE Event Planner v1 | Implemented in deterministic mode | Active student/faculty club officers preview an event and separately confirm creating its private draft. Maximum two recorded tools and zero model calls. |
| Institutional Knowledge Assistant | Planned | Answer from approved, versioned and permission-filtered documents with citations. Requires an approved knowledge corpus. |
| Faculty Workflow Assistant | Planned | Prepare authorized assignment drafts and save via the same academic service used by faculty. Publication requires the existing human workflow. |

The founder's specialized catalog is the expansion roadmap. Version definitions in code and bind each persistent task to the version that prepared it. Extend registry entries with per-agent budgets, timeout, retry policy and evaluations when introducing an actual provider.

## Agent catalog runtime (aura-a, 2026-11-29)

Catalog agents live in `lib/aura/catalog/` and run through one runtime (`runtime.ts`). Each is a registry entry with its permanent ID, plain label, roles, version, typed input, a fixed list of read tools that wrap existing access-checked domain readers, and at most one draft that is saved only after its owner confirms. Screens: `/aura/agents` and `/aura/agents/<agent>`.

- **Reads:** every tool call is recorded (`aura_agent_tool_call`: tool, record count, duration). Each result line names its source and links to the record. The preview is shown only to its owner, in the same workspace, while their membership is active and for 30 minutes; after that the run shows only what ran and what was saved.
- **Writes:** the run waits for confirmation. Confirming locks the run, rechecks membership, expiry and agent version, claims it (`confirming`), then calls the agent's existing domain service, which rechecks the caller's authority. A replay returns the saved record. A failed save returns the run to waiting with nothing recorded. Cancelling saves nothing. The owner can edit the draft's own fields before saving; other fields are rejected. Agents never publish, grade, approve, pay or change access.
- **Model parts:** agents with generated text (`mode: "model"`) call `context.generate` with materials from approved, access-checked records only. Production wiring (`catalogModel()`) returns no model, so these show the deterministic part and say that writing help needs an approved model. Fixture tests check that the model receives only the supplied materials, that citations must name them, and that over-long or uncited text is not shown.
- **Limits:** 60 runs per member and 2,000 per institution per hour, at most 12 tool calls and 1 model call per run. Each run and decision is audited (`aura.agent_answered`, `aura.agent_draft_prepared`, `_confirmed`, `_cancelled`).
- **Retention:** run previews are kept in `aura_agent_run.preview` but hidden after 30 minutes. A clean-up job for old previews is not yet part of lib/retention.ts.

## Catalog agents: leadership, office, community and campus operations (aura-b)

These 42 agents run on the shared catalog runtime (`lib/aura/catalog/`, migration 180, screens `/aura/agents`). Their definitions are in `lib/aura/agents/<area>.ts`; `lib/aura/catalog/catalog-b.ts` adapts each one to the shared `CatalogAgent`. The adapter applies the definition's strict input schema and its own access check before any read and again before a confirmed write, calls only declared tools (each logged in call order, at most 12), hands the save step the preview the owner confirmed (`draft.hidden`, never shown or editable), and runs the write through its existing domain service inside one transaction (`joinTransaction` in lib/db.ts makes the service's own transaction a savepoint). Every write creates a draft, request, assignment, task or open record that people can change later; nothing is sent, published, booked, paid, approved or decided. Only AGCM-003 needs generated wording; without an approved model it shows its checks and says what needs a model. Tests: `tests/aura-agents-*.test.ts` and `tests/aura-agents-staff.e2e.ts`.

| Row | Agent | Who | Reads | Write after confirmation |
| --- | --- | --- | --- | --- |
| AGCM-001 | Prepare a club proposal | Student, Faculty | catalogOptions, clubs | changeClub: Save club proposal draft |
| AGCM-002 | Organize club members and tasks | Student, Faculty | clubView, clubTasks | addClubTask: Save club task |
| AGCM-003 | Plan a club event (wording needs an approved model) | Student, Faculty | clubView, eventSchedule | saveEventDraft: Save private event draft |
| AGCM-004 | Draft an event announcement | Student, Faculty | clubView | None (read-only) |
| AGCM-005 | Plan volunteer shifts | Student, Faculty | clubView | None (read-only) |
| AGCM-006 | Prepare a budget estimate | Student, Faculty | clubView | None (read-only) |
| AGCM-007 | Draft a sponsorship letter | Student, Faculty | clubView | None (read-only) |
| AGCM-008 | Find collaborators | Student, Faculty | discoverableProfiles, mentorDiscovery, researchTeams | None (read-only) |
| AGCM-009 | Competition entry checklist | Student, Office | opportunities, opportunities, myApplications, eligibility | None (read-only) |
| AGCM-010 | Tournament fixtures and standings | Office, Faculty, HOD | sportsOverview | None (read-only) |
| AGCM-011 | Training week plan | Faculty, HOD | sportsOverview | None (read-only) |
| AGCM-012 | Club project milestones | Student, Faculty | officerClubs, clubTasks | None (read-only) |
| AGCM-013 | Club achievement evidence | Student, Faculty | clubView, clubTasks, eventExtras | None (read-only) |
| AGCM-014 | Leadership handover notes | Student, Faculty | clubView, clubTasks, clubNotices | None (read-only) |
| AGCM-015 | Shared event with another club | Student, Faculty | clubView, clubs, clubDepartment, upcomingEvents | changeClub (event draft): Save as private event draft |
| AGCP-001 | Route planning | Transport office | transportCatalog, routeStopDemand, officeTripLoads, transportOversight | None (read-only) |
| AGCP-002 | Transport status | Transport office | officeTripStatus | None (read-only) |
| AGCP-003 | Delay communication | Transport office | officeDisruptions | None (read-only) |
| AGCP-004 | Arrival estimate accuracy | Transport office | officeTrackHistory, officeEtaFeedback | None (read-only) |
| AGCP-005 | Bus capacity | Transport office | officeTripLoads | None (read-only) |
| AGCP-006 | Maintenance coordination | Transport office | maintenanceCoordination | changeMaintenance: Save as open maintenance record |
| AGCP-007 | Find a room or lab slot | Faculty, HOD | bookableRooms, busyTimes, bookings, equipmentStatus | requestBooking: Send as room request |
| AGCP-008 | Room allocation conflicts | Office, Principal | allocationConflicts, resourcePlanning | None (read-only) |
| AGCP-009 | Service backlog | Office, Principal | campusOperations, cases (facility), cases (safety), caseSummary (safety), operationsReport | None (read-only) |
| AGCP-010 | Research and partner coordination | Faculty, HOD, Principal, Office | researchProjects, departmentOpenings, researchTeams, opportunities | None (read-only) |
| AGEX-001 | Executive briefing | Principal | institutionSummary, operationsReport, qualityIndicators, campusOperations, improvementActions, latestDigest | None (read-only) |
| AGEX-002 | Compare institutional options | Principal | qualityIndicators, improvementActions | None (read-only) |
| AGEX-003 | Room scenario | Principal, Office | resourcePlanning | None (read-only) |
| AGEX-004 | Accreditation evidence | Principal | publishedPolicies, programmeOutcomes, courseOutcomes, outcomeChoices, offeringAttainment, improvementActions, qualityIndicators | None (read-only) |
| AGEX-005 | Unresolved issues | Principal | operationsReport, campusOperations, improvementActions | None (read-only) |
| AGEX-006 | Grant and partnership options | Principal | institutionOpportunities, institutionOpenings, researchProjects | None (read-only) |
| AGEX-007 | Follow-up reminders | Principal | improvementActions, meetings | createAction: Save follow-up task |
| AGOF-001 | Prepare a certificate | Office | certificatePreview, certificates | draftCertificate: Save as draft certificate |
| AGOF-002 | Check pending applications | Office | certificates, placementApplicants, cases, studentRecords | None (read-only) |
| AGOF-003 | Route a request | Office | requests, requests, requestStaff, cases | assignRequest / assignCase: Save assignment to this person |
| AGOF-004 | Find records | Office | findStudents, certificates, requests, cases | None (read-only) |
| AGOF-005 | Prepare access changes | Office | scheduledEnds, institutionCatalog, requests, cases, requestStaff | None (read-only) |
| AGOF-006 | Compare purchase quotes | Office | equipmentStatus | None (read-only) |
| AGOF-007 | Plan an examination sitting | Office | examOptions, exams, activeFaculty, examSlotContext | draftExam: Save as draft sitting |
| AGOF-008 | Answer from approved policies | Office, Principal, HOD, Faculty, Student | publishedPolicies | None (read-only) |
| AGOF-009 | Design a workflow | Office | policyVersions | draftPolicy: Save as draft policy |
| AGOF-010 | Library assistant | Office, Principal, HOD, Faculty, Student | holdings, loans | None (read-only) |
