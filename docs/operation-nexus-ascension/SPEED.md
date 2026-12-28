# Speed with 1,000 students

A fictional college on a local PostgreSQL 18: 1,000 students, 60 classes, 60 teachers, 5 departments, 360 course offerings, 23,040 timetabled classes over a
16 week term with 12 weeks held, 283,566 attendance marks, 201,670 notice alerts, 46,294 audit events, 10,796 submissions, 3,000 requests, 1,000 join requests.
The data functions of the 36 most used pages were run for a student, a teacher, an HOD, the office and the principal, apart from a few that need one chosen
mentee or record: 405 function and role pairs returned something. Each
figure is the middle of three runs in milliseconds, after one warm-up. It covers the database and the function's own work, not drawing the page or the network.
The machine was shared with other builders, so treat differences under 20% as noise. A hosted database is slower or faster by its own factor; the order stays.

Before is commit b4bcfd11 on the same data. After is `next/faults` with migration 081. Rows under 50 ms both before and after are left out.

| Page and part | Role | Before (ms) | After (ms) | Function |
| --- | --- | ---: | ---: | --- |
| Home, attendance charts | HOD | failed: stopped at the 5 second limit | 196 | `attendanceCharts` |
| Home, attendance charts | Office | 4183 | 436 | `attendanceCharts` |
| Home, attendance charts | Principal | 4141 | 442 | `attendanceCharts` |
| Home, results and attendance by class | Principal | 4074 | 229 | `cohortIndicators` |
| Home, attendance charts | Teacher | 4014 | 88 | `attendanceCharts` |
| Home, classes and rosters | HOD | 2026 | 85 | `departmentSections` |
| Decisions, minimum scenario | Principal | 1575 | 485 | `thresholdCurves` |
| Home, students below the minimum by class | HOD | 1544 | 134 | `sectionCompliance` |
| Decisions, minimum scenario | HOD | 1523 | 133 | `thresholdCurves` |
| Attendance, college figures | Principal | 1456 | 339 | `principalInsights` |
| Mentoring, class attendance | Teacher | 1141 | 81 | `mentorInsights` |
| Exam eligibility | HOD | 1085 | 125 | `eligibilityCourses` |
| Home, quality measures | Principal | 1051 | 92 | `qualityIndicators` |
| Home, quality measures | Office | 1048 | 92 | `qualityIndicators` |
| Marks, attendance beside marks | HOD | 886 | 241 | `attendanceVsMarks` |
| Attendance, own classes | Teacher | 885 | 80 | `teacherInsights` |
| Marks, attendance beside marks | Teacher | 831 | 187 | `attendanceVsMarks` |
| Exam eligibility | Teacher | 809 | 20 | `eligibilityCourses` |
| My academics | Student | 773 | 147 | `academicSnapshot` |
| Exam eligibility, mentees | Teacher | 769 | 22 | `menteeEligibility` |
| Home and timetable, attendance plan | Student | 749 | 15 | `studentAttendancePlans` |
| Exam eligibility, own | Student | 730 | 6 | `ownEligibility` |
| Home, room use | Office | 502 | 171 | `resourcePlanning` |
| Home, room use | Principal | 496 | 171 | `resourcePlanning` |
| Home, departments side by side | Principal | 320 | 206 | `departmentComparison` |
| My work | HOD | 233 | 33 | `myWork` |
| Home, syllabus progress | HOD | 206 | 5 | `departmentDelivery` |
| Timetable, policy check | Student | 118 | 118 | `attendanceEligibility` |
| Timetable, attendance summary | Student | 117 | 116 | `attendanceSummary` |
| Search | Office | 108 | 97 | `search` |
| Home, attendance charts | Student | 107 | 20 | `attendanceCharts` |
| Attendance, own subjects | Student | 76 | 11 | `studentInsights` |
| Home, teachers | HOD | 73 | 71 | `departmentFaculty` |
| Materials, who can see it | Principal | 73 | 72 | `materialTargets` |
| Materials, who can see it | Office | 72 | 71 | `materialTargets` |
| Timetable, one week | Office | 54 | 55 | `timetable` |

## What changed

- Migration 081 adds one index, on a course's classes. Finding one course's classes used to read every class of the college.
- The newest saved roll was looked up once for every mark. It is now looked up once for every class (same view, same rows).
- The attendance charts read all marks four times and searched the student list once for every student, course and week. They read them once.
- The HOD's pages worked out every department and then kept one. They choose the department first.
- Class totals for the principal, room use and quality measures are added up once and matched, not once for each row shown.

The old and new code were run side by side on this college for the 21 functions touched: every value is the same (`tests/speed-queries.test.ts` checks the same on the demo data,
with corrected rolls and an excused absence).

## Still over 300 ms

These four read every mark of the college on purpose: the principal's and the office's attendance charts, the principal's college figures and the principal's
minimum scenario. They grow with the term. If a real college feels it, keep a small table of totals per student and course that each saved roll updates; that is a
design step with its own checks, not an index.

## Page size

| Page | What it sent | Now |
| --- | --- | --- |
| College setup | All 6,360 roster entries and 1,000 student roles, each one a form | Above 200 entries: one course at a time, and student roles on request |
| Service requests | Every request ever made | Open ones and the newest 20 closed, with Show older requests |
| Timetable, office | 1,440 classes for one week of the whole college (0.8 MB of data) | Not changed: see the registry, PR-034 |
