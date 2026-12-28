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

## Fixed on `next/faults` (28 Dec; each has a test, and those marked * were seen to fail on the old code)

| Id | Sev | What people saw | Fix |
| --- | --- | --- | --- |
| PR-023 * | S2 | The HOD's room demand left out approved room bookings | They count as other hours, without the time a class, an exam or a club event already holds. Room requests still waiting count with the other booking requests |
| PR-024 | S2 | A certificate rounded attendance by itself | Fixed earlier in `6c70f95f` |
| PR-025 * | S2 | Lists showed the sign-in name after an approved name correction | `studentName()` in 57 files of `lib`: scholarships, representatives, careers, graduates, sports, research, clubs, volunteering, study groups, discussions, submissions and grading, attendance corrections, exam registration and seating, library and lab desks, bookings, equipment, resume review, eligibility requests, ventures, inventions, industry work, skill passport, college setup, suspensions, data notice, record histories and the audit log (found by either name). `tests/corrected-names-sweep.test.ts` refuses a new one. `lib/transport` is PR-035 |
| PR-026 | S2 | The service requests page loaded every request ever made | All open ones and the newest 20 closed, "Show older requests", counts of its own for the chart; an old link still opens |
| PR-028 * | S1 | N3: a class already running, or held this week without attendance, could be marked by neither teacher after its subject got a new one | It passes to the new teacher, as an attendance correction already does: only a current teacher of the subject may act. Recorded classes keep who held them. When it cannot pass (several teachers chosen, or a clash) the office is told how many classes nobody can record |
| PR-029 * | S2 | Someone who left kept their class mentor post, which came back by itself with any later teaching post; the office was not told about their coming classes | Offboarding and the nightly end of access end the post (migration 080). College setup counts the coming classes still in their name and links to Class subjects |
| PR-030 | S1 | With 1,000 students the HOD's attendance charts failed at the 5 second limit, and 24 other page parts took 0.3 to 4.2 seconds | Migration 081 and better queries: 4 parts remain over 0.3 seconds, the slowest at 0.49, [SPEED.md](SPEED.md) |
| PR-031 | S1 | College setup sent every roster entry and role as a form: 7,360 of them with 1,000 students | Above 200, one course's roster at a time and student roles on request |
| PR-032 | S1 | Lists stopped without saying so: student approvals at 500 (the page said 500 while the menu said more), library desk borrowers at 1,000, guardian students at 500, data notice at 500, graduates at 300, club resource people at 200 | Everyone is listed; approvals keep the newest 100 decisions. More than 300 selected at once now says why it is refused |
| PR-033 * | S2 | Dates read in UTC were a day early before 5:30 in the morning in India: improvement actions closed "on time", lent duties, startup ideas, inventions, sponsorships, portfolio dates, file names | One function, `collegeDay()` in `lib/time-format.ts`, and a test that refuses a new one |

## Open

| Id | Sev | Problem | Where | How seen | Smallest fix | Owner |
| --- | --- | --- | --- | --- | --- | --- |
| PR-019 | S2 | The new teacher cannot change attendance recorded before they took over, except through a student's correction request | `lib/academic-day.ts:350` | read | College decision first | director |
| PR-020 | S2 | Four different attendance minimums are stored (screen minimum, planning target, policy, exam rule), so two screens can disagree about one student | `lib/attendance-insights.ts:87`, `lib/attendance-planning.ts:28`, `lib/see-eligibility.ts:205` | read | College picks one source | director |
| PR-021 | S2 | The join QR pictures are fixed SIT files for classes A to D | `app/admin/page.tsx:154` | read | Left on purpose. The one live college has exactly these four classes, so nothing is wrong today. Drawing a code needs a QR generator the project does not have (no new packages in this phase), and the printed codes must keep working. Draw them from the college's own sections before a second college joins | director |
| PR-034 | S2 | The office's timetable reads every class of the college for the week (1,440 classes, 0.8 MB with 60 classes) | `app/timetable/page.tsx`, `lib/academic-day.ts` `timetable()` | measured | Ask for a class first, as the weekly timetable does | attendance lane |
| PR-035 | S2 | Bus pages show the sign-in name after a correction | `lib/transport/`: `boarding.ts:132`, `bus-alerts.ts:83,91,140,167`, `bus-list.ts:225,273`, `disruptions.ts:222`, `incident-responses.ts:42`, `oversight.ts:39`, `passes.ts:62`, `sos.ts:70` | read | `studentName()` as in PR-025 | trips lane |
| PR-036 | S2 | Giving a class a new mentor "for every student" leaves the earlier teacher as a class mentor too, so they still approve joins and see the class's attendance | `lib/mentoring.ts` `assignClassMentor` | read | College decision first: may a class have two mentors? If not, end the earlier post | director |
| PR-037 | S2 | The fee office list stops at 300 records without saying so | `lib/fee-office.ts:65` | read | Search by student or fee, and a count | free |
| PR-038 | S2 | Other lists stop at 100 to 300 without saying so: open and overdue loans (200), waiting holds and room bookings (100), equipment requests (100), certificates (100), lab requests (100) | `lib/lab-desk.ts`, `lib/operations.ts`, `lib/equipment.ts`, `lib/certificates.ts` | read | Everything that waits, and the newest of the rest, as in PR-026 | free |
| PR-039 | S2 | "End role" ends one post only: the person's rosters and coming classes stay in their name, and nobody is told | `lib/institution.ts:85` | read | Show the counts Offboard a person shows | free |
| PR-040 | S2 | 43 refusals say only "This action is unavailable." Most are a wrong role or an old page, but the person is not told which | `app/actions/` | read | Say "Refresh the page" where a page can be stale | free |
| PR-041 | S2 | AURA's office answers read every request ever made to count the open ones | `lib/aura/agents/administration.ts:42`, `lib/aura/capabilities.ts:157` | read | `requests(scope, view, { open: true })` where only open ones are used | ask lane |
| PR-042 | College rule | Internal marks are rounded to one decimal before they are compared with the pass line (below) | `lib/internal-marks.ts:38`, `lib/see-eligibility.ts`, `lib/vtu-results.ts:43` | reproduced | The college decides whether 39.95% passes at 40% | director |

## Suspicions, now settled

- **Someone leaves: confirmed in part.** The class mentor post stayed open and coming classes stayed in their name without a word: fixed as PR-029. Service desk
  membership cannot stay behind this way: only office accounts sit on a desk, offboarding refuses them, and a desk member without a current office post can neither
  take nor be given a request.
- **Internal marks are rounded before the pass line: confirmed, not changed, because result rules are the college's.** Two cases:
  1. Weighted tests. Three tests out of 40, 40 and 25 with weights 30, 30 and 40: marks 0, 1 and 24.5 are exactly 39.95%, shown as 40%, and pass a 40% line; 0, 16.5 and
     23.5 are exactly 49.975%, shown as 50%. In this scheme 316 of the 334,611 possible sets of marks cross the 40% line this way. The five other test schemes tried (30/30/40, 25/25/50, 50/50/20, 30/30/20
     and 30/30/30) have none, and a single test of up to 200 marks never does. No case was found where rounding fails a student who has the marks.
  2. The student's results page turns the rounded percentage into marks out of 50 and rounds again: 39.5 out of 99 is 39.9%, which becomes 20 out of 50, so "Exam marks
     you need" treats the student as eligible while the exam eligibility list says 39.9% is below 40%.
- **An AURA answer reopened after leaving a course: cleared.** Since `3fbd657c` an answer closes as soon as its owner leaves any course they were on when it was made
  (`tests/office-lists.test.ts` checks it).

## Checked and clean

- 178 server entry points, each with a verdict in `entrypoints.csv`; none needs a repair to its access check.
- 121,400 read calls by 11 people of two colleges, with 97 record ids and forged roles: no other college's record came back. Writes were read, not fuzzed.
- 172 in-app addresses against 169 routes: none leads nowhere (`python3 scripts/check_links.py`).
- Downloads are sent as attachments with a fixed type, and spreadsheet files neutralise formulas.
