# SIT EEE launch, Mon 7 Dec 2026 (~250 users)

Founder request (Krishna, Dec 6): about 250 EEE users start tomorrow; classes A, B, C, D; easier sign-in; a join QR
code per role (Student, Faculty, HOD, Principal, Administration); every feature working.

Built on claude/project-thread-hbeerl (from ysn2y5, which contains the ercldr design and live transport):

- Staff join links `/join/faculty|hod|principal|admin` (db/910 staff_join_request). Sign in, send details; the office
  approves on `/approvals/staff`. Faculty choose classes taught and mentored; approval rosters them. Audited
  (`staff_join.*`). A current teacher can ask again to add classes.
- Student approvals: office (any class) and HOD (classes with a course of their department) can decide, besides the
  class teachers and mentor; "Approve all N in <class>" with a review dialog.
- `/join/student?class=A` preselects the class; links without `?institution=` open the only college.
- Teachers' home: record attendance for a class not on the timetable (ended, today or last 7 days, up to 4 h; own class;
  overlap refused; stored as a published one-off class in "<section> classroom"; audited `class.recorded_after`).
- Sign-in: per-IP limits sized for one Wi-Fi/mobile network per class; sessions 30 days (renewed daily); "Continue with
  Google" when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set (account linking trusts Google's verified email).
- Build setup: NEXUS_PILOT_SECTION_RENAME (owner role, once), NEXUS_PILOT_EXTRA_SECTIONS.

Free-tier sizing (checked Dec 6): Gmail personal SMTP 500/day (NEXUS cap 400); Neon Free 100 CU-hours/month, compute
suspends at the limit; Vercel Hobby 4 active CPU-hours and 1M invocations/month (measured locally ~20-30 ms CPU per
signed-in page, ~3 ms per version check).

Status: implemented and unit tested; CI and live checks recorded in the thread notes. Not user-validated yet.
