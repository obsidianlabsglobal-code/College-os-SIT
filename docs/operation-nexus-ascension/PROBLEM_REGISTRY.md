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

## Open

| Id | Sev | Problem | Where | How seen | Smallest fix | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| PR-010 | S1 | One worker pass does 10 jobs and stops. 25 notices: 10 told, 15 left, 119 ms of a 40,000 ms budget used. With only the daily Vercel run, that is 10 alerts a day, up to 24 hours late | `lib/cron-worker.ts:54` | run | Repeat the step until the queue is empty or the budget ends | Library lane |
| PR-011 | S2 | The notices page promises "Everyone in the audience is told in the app"; that waits for PR-010. "Nothing has waited too long" on the principal's page waits for the same worker | `app/notices/page.tsx:28`, `app/leadership/boards.tsx:227` | read, follows from PR-010 | Fix PR-010 first, then say "at the next update" | Library lane, then audit |
| PR-012 | S2 | Audit log dates use UTC. An event on 20 Dec at 02:00 India time is found under 19 Dec | `lib/reporting.ts:88` | run | Compare the date in the college's time zone | free |
| PR-013 | S2 | Room demand leaves out approved room bookings: a 3-hour booking counts as 0 hours | `lib/reporting.ts:174` | run | Add `facility_booking` to the hours | free |
| PR-014 | S2 | "Request resolution" says "Enrollment-letter requests only." but counts every kind | `lib/reporting.ts:144` | read | Change the sentence | free |
| PR-015 | S2 | Alerts for every kind of request are titled "Enrollment-letter request…"; a correction alert still goes to a teacher who left (PR-002 is about who may decide, not who is told) | `lib/automation.ts:162`, `:174`, `:253` | read | Use the request's kind; tell the current teachers | Library lane |
| PR-016 | S2 | "attendance is 85%, below the 85% needed" for 1,699 of 2,000 classes. The decision is right, the number is rounded | `lib/see-eligibility.ts:28`, `:43` | run | Round down when below the minimum | free |
| PR-017 | S2 | A corrected student name does not reach requests, cases, attendance exceptions, fees, department and guardian lists | `lib/connected.ts:253`, `lib/cases.ts:72`, `lib/attendance-exceptions.ts:66`, `lib/fee-office.ts:59`, `lib/guardian.ts:327` | read | Use `studentName()` as in PR-003 | free |
| PR-018 | S2 | The notices page and "My work" load every notice and every request on each opening | `lib/connected.ts:140`, `:248`, `lib/work.ts:32` | read | Limit to open or recent rows | free |
| PR-019 | S2 | The new teacher cannot change attendance recorded before they took over, except through a student's correction request | `lib/academic-day.ts:350` | read | College decision first | director |
| PR-020 | S2 | Four different attendance minimums are stored (screen minimum, planning target, policy, exam rule), so two screens can disagree about one student | `lib/attendance-insights.ts:87`, `lib/attendance-planning.ts:28`, `lib/see-eligibility.ts:205` | read | College picks one source | director |
| PR-021 | S2 | The join QR pictures are fixed SIT files for classes A to D | `app/admin/page.tsx:154` | read | Draw them from the college's sections before a second college | free |
| PR-022 | S2 | Opening or refreshing an "Ask AURA" address stores the question again each time | `app/aura/ask/page.tsx`, `lib/aura/ask.ts:82` | read | Store on submit only | free |

## Suspicions, not confirmed

- When someone leaves, section mentor, service desk membership and coming classes may stay in their name without the office being told (`lib/allocation.ts:111`).
- Internal marks are rounded before they are compared with the pass line, which could change a result exactly on the line (`lib/see-eligibility.ts:28`).
- An AURA agent answer can be reopened for 30 minutes after a student leaves the course; college membership is checked again, the course is not (`lib/aura/catalog/runtime.ts:390`).

## Checked and clean

- 178 server entry points, each with a verdict in `entrypoints.csv`; none needs a repair to its access check.
- 121,400 read calls by 11 people of two colleges, with 97 record ids and forged roles: no other college's record came back. Writes were read, not fuzzed.
- 172 in-app addresses against 169 routes: none leads nowhere (`python3 scripts/check_links.py`).
- Downloads are sent as attachments with a fixed type, and spreadsheet files neutralise formulas.
