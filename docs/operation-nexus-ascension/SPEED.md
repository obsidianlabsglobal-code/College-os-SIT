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

# Pages as a person gets them (28 Dec 2026, round 2)

The same fictional college of 1,000 students, but whole pages this time: a production build (`next build`, `next start`), signed in over HTTP, on a machine with 4
cores shared with other builders. Before is commit fed6d23c, after is `r2/fast`. The ids of the college had to be real UUIDs, or every page answered 404.

## Database requests and time, one person at a time

20 views after a warm-up. "Requests" are counted by PostgreSQL itself and include the session, the workspaces, the menu and its badges
(`scripts/measure-home.ts`; the older script waited too short for the counters and could show fewer). Time is from the request to the last byte, so drawing the page is in it.

| Page | Requests before | after | 75% within, before | after | Slowest, before | after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Student home | 24.5 | 4.0 | 70 ms | 52 ms | 159 ms | 101 ms |
| Student, my academics | 27.5 | 5.0 | 174 ms | 65 ms | 195 ms | 96 ms |
| Student, bus | 21.6 | 6.2 | 37 ms | 36 ms | 79 ms | 57 ms |
| Student, notices | 10.2 | 6.0 | 37 ms | 31 ms | 68 ms | 50 ms |
| Student, requests | 10.2 | 6.0 | 26 ms | 19 ms | 60 ms | 36 ms |
| Teacher home | 18.3 | 4.8 | 67 ms | 49 ms | 102 ms | 66 ms |
| Teacher, roll sheet | 10.1 | 7.0 | 49 ms | 35 ms | 74 ms | 56 ms |
| Teacher, marks | 51.6 | 7.2 | 288 ms | 77 ms | 360 ms | 94 ms |
| Teacher, leave | 10.1 | 7.0 | 19 ms | 20 ms | 43 ms | 36 ms |
| Office, student approvals | 8.2 | 4.0 | 26 ms | 24 ms | 42 ms | 39 ms |
| Department head's home | 17.4 | 5.2 | 35 ms | 34 ms | 70 ms | 65 ms |
| Office home | 14.2 | 4.0 | 33 ms | 26 ms | 70 ms | 50 ms |
| Principal's home | 14.3 | 4.0 | 28 ms | 27 ms | 55 ms | 45 ms |
| Transport office home | 12.3 | 4.0 | 24 ms | 31 ms | 79 ms | 64 ms |
| Driver's home | 7.1 | 3.1 | 18 ms | 18 ms | 50 ms | 40 ms |

On the small demo college the homes went from 25.0 (student), 17.5 (teacher), 16.6 (department head), 13.3 (office) and 14.5 (principal) to between 3.1 and 4.3.

The first view of a page on a server that has just started still sends each read by itself (see below), so it has the old number once.

## Many students opening their home at the same moment

Different students, signed in before, one server process on one machine that also ran the database and the script (`scripts/measure-load.ts`; every answer was checked to be a
whole page for that very person). A server that has already answered some pages:

| At once | 95% within, before | after | Failed before | after |
| ---: | ---: | ---: | --- | --- |
| 50 | 1,734 ms | 0.83 to 0.99 s | 0 | 0 |
| 100 | 3,590 ms | 1.4 to 1.8 s | 0 | 0 |
| 300 | 13,277 ms | 4.5 to 5.3 s | 3 answers 500, 3 without a part | 0 |

The very first burst after a start is slower: 95% within 0.9 to 1.2 s for 50. With three database connections, as on Vercel (`NEXUS_DB_SERVERLESS=true`), 50 took 0.87 to 0.91 s and 300 took
4.6 s, none failed. When the other builders kept all four cores busy, 50 took up to 1.3 s: these figures are a machine's, not a promise. A hosted server
and Neon Free have not been measured.

What limited it, by processor time for one page: the server 26 to 28 ms and the database 60 ms before; 12 to 15 ms and 31 to 35 ms after. One server process draws one page at a time,
so 50 pages can never take less than 50 times the server's share. Raising the pool size would not have helped, and it was not changed.

## What changed

- **One request for what a page asks at the same moment** (`lib/read-batch.ts`). While React draws a page, the plain reads its parts ask for together go out as one SQL statement; each part gets the
  rows and types it would have got alone (`tests/read-batch.test.ts`). Nothing is kept between views, so no answer can be old or another person's. Never joined: writes,
  locks, transactions, server actions, route handlers, the worker, and a read that took over 150 ms alone. The columns of a read are learned the first time it runs on a server.
- **The home asks for everything at once**: the menu, the day, the semester note, a teacher's waiting classes. It used to wait for the menu first, then for the day.
- **Less planning.** More than half of the database's time went into choosing how to run queries, not running them: the view that says which semester a subject belongs to was
  spelled out inside each query, and name lookups were joined in. They are planned apart now. A student's home: 35 ms of planning and 15 ms of running before, 17 and 8 after.
- **Own rows first.** A student's changed classes, next classes and attendance summary, a teacher's next class and waiting classes, and attendance beside marks started from every class of the college.
  They start from the person's own subjects. My academics: 197 ms of running to 10 ms. Attendance beside marks: 198 to 9 ms for a teacher, 72 ms for a department head.
- **A mentor's mentees** took two queries each for their marks (35 in all for 17 mentees); now three in all.
- **Date formats** are made once. Making one cost more than anything else the server did for a page: about a fifth of its time.

Prepared statements were tried for the joined request and left out: they were not faster (28 ms plain, 31 ms prepared), and a pooled database may not allow them. A lower
`join_collapse_limit` was tried on 400 functions and left out: some got faster, `subjectProgress` for a student got ten times slower.

Same answers: old and new code side by side, 2,535 calls (every data function of the most used pages, 15 accounts) on a college with corrected rolls, changed and covered
classes, lab batches, exams, a holiday, condonation requests and ten classes between two semesters, 1,303 of them with content: no difference. And 131 whole pages read
from the old and the new build: the same words and links.

## When a part cannot be read

Tried on the production build by taking away the right to read a table, by locking a table until the 5 second limit, and by closing the database.

| What failed | The person sees | Answer |
| --- | --- | --- |
| Something a page can do without (the bus, exams, one kind of work, mentees) | The page, and "We could not load your bus just now. The rest of this page works." with Try again. Never "nothing is waiting" | 200 |
| What the page is about (the day on a home, the notices, the approvals) | "This page didn't load", with Try again (drawn by the page's script) | 500 |
| The database takes no connections | The same | 500, and `/api/health` 503 |

Each failure is one line in the log with a part and a short code, and is counted in `part_failure`; `/api/health` says "degraded" for 15 minutes ([Know when something fails](../DEPLOY_FREE.md)).
The first view that runs into a locked table waits twice (10 seconds), later ones once (5 seconds).

## Weight of the first signed-in page (student home)

Compressed with gzip, as the files are served; fonts are compressed already.

| | Before | After |
| --- | ---: | ---: |
| HTML | 20.8 KB | 16.8 KB |
| Styles | 65.6 KB | 28.5 KB |
| Scripts | 156.0 KB | 156.5 KB |
| Fonts loaded at once | 156.8 KB | 126.4 KB |
| Serif for the greeting, loaded after | 15.0 KB | 15.0 KB |
| **All** | **414 KB** | **343 KB** |

With Brotli, which Vercel uses, about 330 KB. Styles: each page used to send the styles of every chart in the app; `cssChunking` in `next.config.ts` now cuts them by page. The order of the rules was
compared on 105 pages and 13,731 elements: the only rules that changed places set the same margin. Fonts: headings first load a file with the letters English uses; the full file comes only for other letters.
Scripts: about 130 of the 156 KB are React and Next.js; what is left is small and spread out.

## Not done

- Not measured on Vercel and Neon, and the pages were not looked at in a browser here: CI takes the pictures.
- One process stays the limit for a burst. On Vercel more servers start; 50 students on one server is the worst case.
- The marks page still sends 299 KB of HTML (30 KB compressed) for a teacher with 17 mentees.

# From the press on (28 Dec 2026, round 4)

**What a link did before.** Next.js reads a small note about the address of every link in sight (about 300 bytes, no database request). These pages depend on who asks, so nothing of the page itself
came ahead: the page was asked for when the finger came up.

**What it does now.** The page is asked for when the finger or mouse goes down (`app/experience/open-ahead.tsx`, rules in `lib/open-ahead.ts`). A press lasts about 80 ms. The router waits for that
request and sends no second one. A home that is only looked at makes no extra database request, and neither does pointing at a link. With data saver on, or on a 2G line, nothing is asked for ahead. A finger that
starts a scroll on a link inside the page is given 50 ms to show it.

Loading the bar's pages in the background was measured and left out: one page costs 4 to 8 database requests, so four of them and the main button's would be about 30 for every home view.

| | Server, middle of 20 | After an 80 ms press, before | now | With 150 ms of line, before | now |
| --- | ---: | ---: | ---: | ---: | ---: |
| Student: timetable, materials, notices, my academics | 76, 11, 23, 70 ms | the same | 0 | 161 to 226 ms | 81 to 146 ms |
| Teacher: timetable, notices, marks, roll sheet | 87, 28, 61, 30 ms | the same | 0 to 7 ms | 178 to 237 ms | 98 to 157 ms |
| Office: approvals, setup, notices | 17, 10, 30 ms | the same | 0 | 160 to 180 ms | 80 to 100 ms |

The server's time was measured on the production build with the college of 1,000 students. The rest is worked out from it (time minus the press); drawing the page in the browser is not in it. `tests/open-ahead.e2e.ts` prints the
real times in a browser. A page that was asked for ahead is kept for at most 30 seconds, the least the router allows, and any saving clears it.

**The same college again on this build.** Ten core pages, 20 views each: 75% within 22 to 89 ms, slowest 127 ms, 4 to 9 database requests. Many homes at once: 50 in 0.85 to 0.86 s (95%; 1.11 s for the first burst
after a start), 100 in 1.6 s, 300 in 4.9 s, no failed answer and no missing part.

# Start, crowd, second visit, weight (29 Dec 2026, round 6)

The same college of 1,000 students, a production build, 4 cores shared with other builders; old and new were run in turns.

| | Before | Now |
| --- | ---: | ---: |
| Requests to the database for the very first page after a start (student home) | 22, over 9 connections | 7, over 1 |
| A student's home, one person at a time, middle | 55 to 75 ms | 38 to 48 ms |
| 300 homes at once, 95% within | 4.8 to 5.2 s | 3.3 to 3.8 s |
| 300 homes at once with three connections, as on Vercel, 95% within | 5.1 to 5.7 s | 3.2 to 4.0 s |
| First signed-in page, all files compressed | 332 KB | 290 KB |

- **First page.** A server that has just started did not know the columns of its reads, so each ran alone once. It now asks for the columns of all of them in one round trip
  (PostgreSQL plans them and runs nothing), then joins them as always. The time of the first page is the same here (0.4 to 0.6 s): loading the program is most of it.
- **300 at once.** Three quarters of the largest request's 29 ms went into planning the same statement again for every view. The few joined requests that keep coming back are now sent under a name, so
  PostgreSQL may keep their plan, which it does only where that plan is as good (`lib/read-batch.ts`): 5 ms. A plan takes up to 5 MB on each connection, so at most 16 are kept, and 4 behind a pooler, after 20 uses
  (`NEXUS_DB_KEPT_PLANS`, 0 turns it off). Anything that goes wrong with one, such as a pooler that keeps none, asks once without it and never tries it again. Not tried on Neon. What is left is one process
  drawing pages, about 15 ms each: neither the pool, nor hashing (0.6 ms), nor a repeated read holds it up. Leaving the closed menu groups out of the page saved half a millisecond and was not kept.
- **Opened from the phone.** A page seen today opens from its last copy at once and is replaced by the page itself as soon as it has come: for a link, for an address and for the app's icon (`public/sw.js`, rules in
  `public/offline-copy.js`). The page is fetched once. Never shown at once: a page with a form in it, a copy from another day, older than 12 hours, or from before the last thing saved. The time of the copy appears only
  when the page cannot be had. Copies belong to one person in one role, go at sign-in, sign-out and when somebody else's page arrives, and end after three days. For staff only timetable, notices, calendar and help are kept.
- **Weight.** The headline font carried narrow widths that no heading uses. Without them it is 59 KB instead of 100, with the same shapes. Scripts stay at 158 KB: about 130 of them are React and Next.js.
- **Presses.** The slow phone run (`tests/screens`) times 40 to 50 presses on eleven pages with the browser's own event timing: menu, ask, a student's tick, a form, the next day. It prints the 75th percentile and the slowest, and fails
  above 200 and 500 ms.
