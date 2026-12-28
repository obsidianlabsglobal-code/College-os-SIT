# Problem registry

Only problems that were reproduced on a local copy, or read directly in the code where the "how seen" column says "read". S0 stops the college or
leaks data, S1 gives a wrong result or blocks daily work, S2 is smaller. No S0 was found.

## Fixed on `ascension/audit` (each has a test that fails without the fix)

| Id | Sev | What people saw | Where | Commit |
| --- | --- | --- | --- | --- |
| PR-001 | S1 | After a subject got a new teacher, the coming classes stayed with the old one, so nobody could take attendance | `lib/class-subjects.ts` | `7d48c353` |
| PR-002 | S1 | An attendance correction for a class held by a teacher who left could be decided by no one | `lib/corrections.ts` | `7ea8da59` |
| PR-003 | S1 | Certificates printed the name from before an approved correction | `lib/certificates.ts` | `b0577963` |
| PR-004 | S1 | AURA told the office "0 still open" while requests were waiting | `lib/aura/capabilities.ts` | `8829fd4e` |
| PR-005 | S1 | Every request prepared by AURA Student services was filed as an enrollment letter, so it went to the wrong desk | `lib/aura/catalog/student.ts` | `8829fd4e` |
| PR-006 | S1 | The "students below minimum" trend counted only from its first shown week, not from term start | `lib/attendance-insights.ts` | `1b2eb7a1` |
| PR-007 | S1 | The HOD home counted a submission twice when two teachers share the subject | `lib/department.ts` | `cd3e119e` |
| PR-008 | S1 | A student whose access had ended could never ask to join again | `lib/student-admission.ts` | `1b202b1c` |
| PR-009 | S1 | Office student and attendance files used the name from before a correction | `lib/exports.ts` | `3e355154` |

## Fixed after the audit (PR-011 to PR-018 each have a test that was seen to fail without the fix)

| Id | Sev | What people saw | Fix | Commit |
| --- | --- | --- | --- | --- |
| PR-010 | S1 | One worker pass did 10 jobs and stopped, so a daily run sent 10 alerts a day | The nightly pass repeats each step until its queue is empty or its time ends | `7f20aa0a`, `662357d9` |
| PR-011 | S2 | Notices and the principal's page promised an alert at once | They say what is true for one pass a day: readable at once, the alert within a day | `3a1dbab8` |
| PR-012 | S2 | Audit log dates used UTC | Dates are days in the college's time zone | `3a1dbab8` |
| PR-013 | S2 | Room use left out approved room bookings | They count; time held twice, such as a booking made for a class, counts once | `3a1dbab8` |
| PR-014 | S2 | "Request resolution" said "Enrollment-letter requests only." | The sentence says every kind counts | `3a1dbab8` |
| PR-016 | S2 | "attendance is 85%, below the 85% needed" | One function, `attendancePercentage()` in `lib/attendance-math.ts`, for every page, file and AURA: rounding never lifts a figure onto a whole percent it has not reached. The attendance policy check and the HOD and principal counts compared the rounded figure; they now compare the counts, so 84.95% to 84.99% is below 85% there too, as it already was for exam eligibility. No minimum changed. Verdicts already frozen and condonation requests already made keep the figure stored then | `12d69ed1` |
| PR-017 | S2 | A corrected student name did not reach requests, cases, attendance exceptions, fees, department and guardian lists | `studentName()` in each, and in search, so search, lists and files agree. The rest is PR-025 | `0aaee1ba` |
| PR-018 | S2 | Notices and "My work" loaded every record on each opening | Notices: newest 30, all unread, own drafts, a linked one, and "Show older notices". My work: open records only, all of them | `3a1dbab8` |
| PR-022 | S2 | Opening an "Ask AURA" address stored the question again | Stored only when sent | `d689aee5` |
| PR-015 | S2 | Two request alerts said "Enrollment-letter request" for every kind | `lib/automation.ts` names the kind | `next/alerts` |
| PR-027 | S2 | The Automation page left out the "notice published" rule | `app/automation/page.tsx`; a group without a name now shows too | `next/alerts` |
| N4 | S2 | Work due within a day gave two alerts at once, "New assignment" and "Due within 24 hours" | One alert: the new assignment, which names the deadline | `next/alerts` |
| N6 | S2 | A moved staff meeting still ahead was not announced when the move had waited over 7 days | No age limit while the meeting is ahead | `next/alerts` |
| new | S2 | The renewal reminder for an agreement was refused by the database when the real worker login ran it (it may not read `notification`) | Migration 060 lets the worker see who was told about which record, never the words | `next/alerts` |

## Open

| Id | Sev | Problem | Where | How seen | Smallest fix | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| PR-019 | S2 | The new teacher cannot change attendance recorded before they took over, except through a student's correction request | `lib/academic-day.ts:350` | read | College decision first | director |
| PR-020 | S2 | Four different attendance minimums are stored (screen minimum, planning target, policy, exam rule), so two screens can disagree about one student | `lib/attendance-insights.ts:87`, `lib/attendance-planning.ts:28`, `lib/see-eligibility.ts:205` | read | College picks one source | director |
| PR-021 | S2 | The join QR pictures are fixed SIT files for classes A to D | `app/admin/page.tsx:154` | read | Left on purpose. The one live college has exactly these four classes, so nothing is wrong today. Drawing a code needs a QR generator the project does not have (no new packages in this phase), and the printed codes must keep working. Draw them from the college's own sections before a second college joins | director |
| PR-023 | S2 | The HOD's room demand (`departmentResourceDemand`) leaves out approved room bookings, as PR-013 did on the principal's page. Its hours are split by kind, so shared time needs a rule first | `lib/reporting.ts` | read | Add `facility_booking` as other hours, without the time a class already holds | free |
| PR-024 | S2 | The attendance line on a certificate rounds by itself, so 84.97% prints as 85.0% (PR-016 elsewhere) | `lib/certificates.ts:42` | read | Use `attendancePercentage()` | certificates lane (fixed in 6c70f95f) |
| PR-025 | S2 | Scholarships, representatives, careers, sports, research, clubs and volunteering lists still show the sign-in name after a correction | `lib/scholarships.ts:152`, `lib/student-representatives.ts:48`, `lib/careers.ts:177` and others | read | `studentName()` as in PR-017 | free |
| PR-026 | S2 | The service requests page still loads every request ever made | `app/requests/page.tsx:34` | read | Open ones and the newest closed ones, with "Show older"; its chart needs its own counts | free |

## Suspicions, not confirmed

- When someone leaves, section mentor, service desk membership and coming classes may stay in their name without the office being told (`lib/allocation.ts:111`).
- Internal marks are rounded before they are compared with the pass line, which could change a result exactly on the line (`lib/see-eligibility.ts:28`).
- An AURA agent answer can be reopened for 30 minutes after a student leaves the course; college membership is checked again, the course is not (`lib/aura/catalog/runtime.ts:390`).

## Checked and clean

- 178 server entry points, each with a verdict in `entrypoints.csv`; none needs a repair to its access check.
- 121,400 read calls by 11 people of two colleges, with 97 record ids and forged roles: no other college's record came back. Writes were read, not fuzzed.
- 172 in-app addresses against 169 routes: none leads nowhere (`python3 scripts/check_links.py`).
- Downloads are sent as attachments with a fixed type, and spreadsheet files neutralise formulas.
