# Moving a class to its next semester

Built 28 Dec 2026 on `next/semester`. Page: `app/admin/semester`. Service: `lib/semester-move.ts`. Migrations 050 and 051. Fictional data only.

## The rule everything follows

A new `academic_term` separates two semesters. **No old class list is closed by a move.** Every rule in the app that lets a student or teacher open a record asks for
a current class list entry (`roster.ended_at IS NULL`), so leaving the old entries open is what keeps marks, corrections, eligibility, exams, seating and results working.
What changes is only what the app shows *first*. The view `offering_semester` says where a subject stands today, from the class's own move:

| Phase | When | Meaning |
| --- | --- | --- |
| `current` | the class was never moved, or: old subjects until the day before the new semester, new subjects from its first day | studied now |
| `next` | new subjects before the first day | set up, not started |
| `earlier` | old subjects from the first day of the new semester | finished, records open |

A class that is never moved has only `current` subjects, so every page behaves as before for it. Last and first day are kept per class, because classes that share a term
need not stop together: moving one class cancels nothing of another. "The newest term of a class" (`newestTerm`) is still the newest term it has a subject in.

"During" below means after the office pressed the button and before the new semester's first day. "After" means from that day.

## Place by place

| Place | Before | During | After | Old term must still open | Change made |
| --- | --- | --- | --- | --- | --- |
| Class subjects (`lib/class-subjects.ts`, `/subjects`) | newest term | new term's subjects, with its start date, and the old term's in their own list | same | yes: teachers of old subjects can still be changed | old term's list added |
| Adding a subject, roster sync | newest term | new term; reaches those who moved and late joiners, not those left out | same | no | none needed |
| Student approval (`lib/student-admission.ts`) | term of the request | **new term**, also for a request made before the move; a typed old semester becomes the new one | same | no | approval looks up the newest term |
| Office revokes a student | ends the class of the approval | ends old and new class lists of that class | same | no | follows the move |
| Join page, staff approvals, teacher and student import | newest term | new term | new term | no | none needed |
| Weekly grid (`lib/timetable-grid.ts`) | all subjects | current first, next marked; new classes start on the first day, 16 weeks or to the term end from there | old subjects not offered | no | first date and list |
| Timetable upload | replaces the coming week | replaces only the new semester's week; old classes up to the last day stay | as before | undo keeps the last day | yes |
| Term end and holidays (`lib/term-end.ts`) | term end | also the class's own last day | same | classes with attendance are never touched | yes |
| Timetable, next class, changed classes | by date | old classes until the last day, then none, with a note that says when the new semester starts | new classes | past weeks stay | note only |
| Attendance roll, corrections, late corrections, bus excuses | class list | work for old classes | work for old classes | yes | none needed |
| Record a class you held (`lib/quick-attendance.ts`) | any subject taught | old subjects; a new one is refused in plain words | both | yes, for classes forgotten before the move | database rule 051 |
| My attendance, insights, trends, class charts, HOD and principal boards | all | old term | new term only | on Exam eligibility, Timetable (My attendance) and class file | `earlier` left out |
| Attendance plans, "can I miss a class" | current courses | old term, no classes left after its last day | new term | no | `current` only |
| Exam eligibility, condonation, freeze (`lib/see-eligibility.ts`) | all courses | old term only | new first, old below with its term | **yes** | `next` left out, order |
| Internal marks, lab records, course file, sign-off | all | old first, new marked with its term | new first, old marked with its term | **yes** | order and label |
| CIE plan, course plan, delivery, outcomes, question bank | per subject | both | both | yes | none needed |
| Exams, registration, seating, my seat | per sitting | unchanged | unchanged; the choice of subjects lists the running semester first | **yes** | order |
| Assignments, grading, results, history | per subject | unchanged, all open | unchanged, all open | yes | subject lists ordered |
| Study materials | per subject | both; upload lists the running term first | same | yes | order |
| My academics (`lib/academic-snapshot.ts`) | current courses | old term | new term | on their own pages | `current` only |
| AURA attendance answers and tutor | own courses | plans of the old term; new courses can be named | new term | records stay readable | through plans and order |
| VTU results, SGPA, activity points, internships | per person | unchanged | unchanged | yes | none needed |
| Mentoring, proctor diary, parent meetings, guardian view | per person or class | unchanged | unchanged | yes | none needed |
| Lab batches | per class | kept with the class | kept | yes | none needed; make new batches if the labs change |
| Teaching load, teaching network, allocation | all subjects | old term | new term | pending evaluation of old work still counts | `current` only |
| Term progress for the principal, cohort indicators, exports | by term | both, by term name | both | yes | none needed |
| Bonafide certificate | all current classes | old term | new term; a student without a new class keeps the old one | attendance and results certificates cover both | yes |
| Notices and groups of a class | class list | everyone on either list | also a student left out, until the office ends their access | yes | none |
| Semester on the profile (scholarships, exports, proctor diary) | as recorded | up by one for those who moved, only where it matched; old value kept in the record history and the move | same | history | yes |

## Undo

One button, while nothing is recorded on any new subject. The check reads the foreign keys that point to a subject, so a table added later counts by itself. The timetable of the
new semester, an assignment, a test, a material, a plan or a student who joined after the move all stop it, and the page says which. The new subjects and their class lists
are removed by one database function that refuses when a record exists; the app role still cannot delete a subject. Old classes the move cancelled come back series by series where
the time is still free. Draft classes the move removed do not come back. The term and course names it added stay in College setup, unused.

## Not done, and why

- No promotion, credit or backlog rule. The office decides who moves.
- A student left out keeps the old class list and has no class in the new semester. Joining the batch behind them is a separate step: that class is another section.
- One class name cannot hold two batches at once. When the next batch needs the name of a class that is still in use, add a new section.
- Ending the access of someone who left stays where it is today, in College setup.
