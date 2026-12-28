import { attendanceShare } from "./attendance-math";
import { db } from "./db";
import { studentName } from "./student-name";
import type { Scope } from "./scope";
import { semesterPhase, subjectClosed } from "./semester-dates";

// Real-record data for the charts in Krishna's design PDFs (10 Dec): classes held and marked per day, how busy each
// day and period is, each subject's classes held so far, and who teaches which class. Every figure comes from the
// timetable (class_session), attendance records and rosters; nothing is estimated.

const member = (role: string) => `EXISTS (SELECT 1 FROM membership am WHERE am.institution_id=$1 AND am.account_id=$2 AND am.role='${role}' AND am.ended_at IS NULL)`;
const principal = `EXISTS (SELECT 1 FROM membership am WHERE am.institution_id=$1 AND am.account_id=$2 AND am.role='principal' AND am.ended_at IS NULL)`;

/** Which class sessions (alias s, with offering o and course c) each role sees. */
function sessionReach(role: Scope["role"]) {
  switch (role) {
    case "student": return `${member("student")} AND EXISTS (SELECT 1 FROM roster sr WHERE sr.institution_id=$1 AND sr.offering_id=s.offering_id
      AND sr.account_id=$2 AND sr.role='student' AND sr.ended_at IS NULL)`;
    case "faculty": return `${member("faculty")} AND (s.faculty_id=$2 OR EXISTS (SELECT 1 FROM roster fr WHERE fr.institution_id=$1
      AND fr.offering_id=s.offering_id AND fr.account_id=$2 AND fr.role='faculty' AND fr.ended_at IS NULL))`;
    case "hod": return `c.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL)`;
    case "principal": return principal;
    case "admin": return member("admin");
    default: return null;
  }
}

const sessions = `FROM class_session s JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
  JOIN institution i ON i.id=s.institution_id`;
const marked = `EXISTS (SELECT 1 FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))`;

export type ClassDay = { day: string; held: number; marked: number };

/** Per college day for the last 14 days: timetabled classes that have ended, and how many of them have attendance. */
export async function classDays(scope: Scope): Promise<ClassDay[]> {
  const reach = sessionReach(scope.role);
  if (!reach) return [];
  return (await db.query<ClassDay>(`SELECT to_char((lower(s.slot) AT TIME ZONE i.timezone)::date,'YYYY-MM-DD') AS day,
      count(*)::int AS held, count(*) FILTER (WHERE ${marked})::int AS marked
    ${sessions}
    WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND upper(s.slot)<=clock_timestamp() AND NOT ${subjectClosed("o")} AND ${reach}
      AND (lower(s.slot) AT TIME ZONE i.timezone)::date > (clock_timestamp() AT TIME ZONE i.timezone)::date - 14
    GROUP BY 1 ORDER BY 1`, [scope.institution, scope.account])).rows;
}

export type DensityCell = { weekday: number; start: string; classes: number };

/** This week's timetable (Monday to Sunday, college time): classes at each weekday and start time. */
export async function weekDensity(scope: Scope): Promise<DensityCell[]> {
  const reach = sessionReach(scope.role);
  if (!reach) return [];
  return (await db.query<DensityCell>(`SELECT extract(isodow FROM lower(s.slot) AT TIME ZONE i.timezone)::int AS weekday,
      to_char(lower(s.slot) AT TIME ZONE i.timezone,'HH24:MI') AS start, count(*)::int AS classes
    ${sessions}
    WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND NOT ${subjectClosed("o")} AND ${reach}
      AND date_trunc('week',lower(s.slot) AT TIME ZONE i.timezone)=date_trunc('week',clock_timestamp() AT TIME ZONE i.timezone)
    GROUP BY 1,2 ORDER BY 2,1`, [scope.institution, scope.account])).rows;
}

export type SubjectProgress = { offering: string; course: string; section: string; scheduled: number; held: number; marked: number; next: Date | null };

/** Each subject (in a class) the person takes or teaches: classes on the timetable, held so far, marked, and the next one. */
export async function subjectProgress(scope: Scope): Promise<SubjectProgress[]> {
  const reach = sessionReach(scope.role);
  if (!reach) return [];
  return (await db.query<SubjectProgress>(`SELECT o.id AS offering,c.name AS course,sec.name AS section,
      count(*)::int AS scheduled, count(*) FILTER (WHERE upper(s.slot)<=clock_timestamp())::int AS held,
      count(*) FILTER (WHERE upper(s.slot)<=clock_timestamp() AND ${marked})::int AS marked,
      min(lower(s.slot)) FILTER (WHERE lower(s.slot)>clock_timestamp()) AS next
    ${sessions}
    WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current' AND ${reach}
    GROUP BY o.id,c.name,sec.name ORDER BY c.name,sec.name`, [scope.institution, scope.account])).rows;
}

export type Network = {
  teachers: { id: string; name: string }[];
  classes: { section: string; students: number }[];
  links: { teacher: string; section: string; subjects: number }[];
};

/** Who teaches which class, and how many subjects there, for the HOD (their department), principal and office (whole college). */
export async function teachingNetwork(scope: Scope): Promise<Network | null> {
  const reach = scope.role === "hod" ? sessionReach("hod") : scope.role === "principal" ? principal : scope.role === "admin" ? member("admin") : null;
  if (!reach) return null;
  const [links, classes] = await Promise.all([
    db.query<{ teacher: string; name: string; section: string; subjects: number }>(`SELECT f.account_id AS teacher,u.name,sec.name AS section,
        count(DISTINCT o.id)::int AS subjects
      FROM roster f JOIN offering o ON (o.institution_id,o.id)=(f.institution_id,f.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
      JOIN "user" u ON u.id=f.account_id
      JOIN membership fm ON (fm.institution_id,fm.account_id,fm.role)=(f.institution_id,f.account_id,'faculty') AND fm.ended_at IS NULL
      WHERE f.institution_id=$1 AND f.role='faculty' AND f.ended_at IS NULL AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current' AND ${reach}
      GROUP BY f.account_id,u.name,sec.name ORDER BY u.name,sec.name`, [scope.institution, scope.account]),
    db.query<{ section: string; students: number }>(`SELECT sec.name AS section,count(DISTINCT r.account_id) FILTER (WHERE sm.account_id IS NOT NULL)::int AS students
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
      LEFT JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='student' AND r.ended_at IS NULL
      LEFT JOIN membership sm ON (sm.institution_id,sm.account_id,sm.role)=(r.institution_id,r.account_id,'student') AND sm.ended_at IS NULL
      WHERE o.institution_id=$1 AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current' AND ${reach}
      GROUP BY sec.name ORDER BY sec.name`, [scope.institution, scope.account]),
  ]);
  const teachers = new Map<string, string>();
  for (const l of links.rows) teachers.set(l.teacher, l.name);
  return {
    teachers: [...teachers].map(([id, name]) => ({ id, name })),
    classes: classes.rows,
    links: links.rows.map(l => ({ teacher: l.teacher, section: l.section, subjects: l.subjects })),
  };
}

export type BusyCell = { day: string; hour: number; busy: "class" | "meeting" };

/** Today and the next six days, hour by hour (college time): when the person teaches, covers a class or has a meeting. Staff only. */
export async function busyWeek(scope: Scope): Promise<BusyCell[]> {
  if (scope.role === "student") return [];
  return (await db.query<BusyCell>(`WITH tz AS (SELECT timezone FROM institution WHERE id=$1),
    spans AS (
      SELECT lower(s.slot) AS a, upper(s.slot) AS b, 'class' AS busy FROM class_session s
       WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND ((s.faculty_id=$2 AND s.teacher_pending IS NULL) OR EXISTS (SELECT 1 FROM class_substitution cs
         WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.substitute_id=$2 AND cs.ended_at IS NULL))
      UNION ALL
      SELECT mt.starts_at, mt.starts_at + make_interval(mins => mt.duration_minutes), 'meeting' FROM meeting mt
       WHERE mt.institution_id=$1 AND (mt.organizer_id=$2 OR EXISTS (SELECT 1 FROM meeting_participant mp
         WHERE (mp.institution_id,mp.meeting_id)=(mt.institution_id,mt.id) AND mp.account_id=$2)))
    SELECT to_char(h AT TIME ZONE tz.timezone,'YYYY-MM-DD') AS day, extract(hour FROM h AT TIME ZONE tz.timezone)::int AS hour,
      CASE WHEN bool_or(sp.busy='class') THEN 'class' ELSE 'meeting' END AS busy
    FROM tz, generate_series(date_trunc('day',clock_timestamp() AT TIME ZONE tz.timezone) AT TIME ZONE tz.timezone,
      (date_trunc('day',clock_timestamp() AT TIME ZONE tz.timezone) AT TIME ZONE tz.timezone) + interval '7 days' - interval '1 hour', interval '1 hour') h
    JOIN spans sp ON sp.a < h + interval '1 hour' AND sp.b > h
    GROUP BY 1,2 ORDER BY 1,2`, [scope.institution, scope.account])).rows;
}

/** Published marks on one assignment, for the teacher who teaches it: the latest published result per submission. */
export async function scoreSpread(scope: Scope, assignment: string): Promise<number[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<{ marks: number }>(`SELECT p.marks FROM assignment a
      JOIN submission s ON (s.institution_id,s.assignment_id)=(a.institution_id,a.id)
      JOIN LATERAL (SELECT g.marks FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL
        ORDER BY g.revision DESC LIMIT 1) p ON true
    WHERE a.institution_id=$1 AND a.id=$3 AND ${member("faculty")} AND EXISTS (SELECT 1 FROM roster r WHERE r.institution_id=$1
      AND r.offering_id=a.offering_id AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL)`,
    [scope.institution, scope.account, assignment])).rows.map(r => r.marks);
}

export type TreeClass = { department: string; section: string; students: number; subjects: number; teachers: string[] };

/** Bible p18/p19 department tree: each department, its classes, and per class the students, subjects and teachers. HOD (own departments), principal and office. */
export async function departmentTree(scope: Scope): Promise<TreeClass[]> {
  const reach = scope.role === "principal" ? principal : scope.role === "admin" ? member("admin") : scope.role === "hod" ? sessionReach("hod") : null;
  if (!reach) return [];
  return (await db.query<TreeClass>(`SELECT d.name AS department,sec.name AS section,
      count(DISTINCT r.account_id) FILTER (WHERE sm.account_id IS NOT NULL)::int AS students,count(DISTINCT o.id)::int AS subjects,
      coalesce(array_agg(DISTINCT u.name) FILTER (WHERE u.name IS NOT NULL),'{}') AS teachers
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
    LEFT JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='student' AND r.ended_at IS NULL
    LEFT JOIN membership sm ON (sm.institution_id,sm.account_id,sm.role)=(r.institution_id,r.account_id,'student') AND sm.ended_at IS NULL
    LEFT JOIN roster f ON (f.institution_id,f.offering_id)=(o.institution_id,o.id) AND f.role='faculty' AND f.ended_at IS NULL
    LEFT JOIN "user" u ON u.id=f.account_id
    WHERE o.institution_id=$1 AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current' AND ${reach}
    GROUP BY d.name,sec.name ORDER BY d.name,sec.name`, [scope.institution, scope.account])).rows;
}

export type AttendanceMarksPoint = { student: string; name: string; attendance: number; marks: number };

/** Bible scatter: each student's attendance against their published internal marks, over the subjects the viewer teaches
 * (teacher) or their department's subjects (HOD). Only students with both figures appear. */
export async function attendanceVsMarks(scope: Scope): Promise<AttendanceMarksPoint[]> {
  const reach = scope.role === "faculty"
    ? `${member("faculty")} AND EXISTS (SELECT 1 FROM roster fr WHERE fr.institution_id=$1 AND fr.offering_id=o.id AND fr.account_id=$2 AND fr.role='faculty' AND fr.ended_at IS NULL)`
    : scope.role === "hod" ? sessionReach("hod") : null;
  if (!reach) return [];
  return (await db.query<Omit<AttendanceMarksPoint, "attendance"> & { present: number; recorded: number }>(`WITH offs AS (SELECT o.institution_id,o.id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE o.institution_id=$1 AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current' AND ${reach}),
    att AS (SELECT st.student_id,sum(st.present)::float8 AS present,sum(st.recorded)::float8 AS recorded FROM attendance_standing st
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(st.institution_id,st.offering_id,st.student_id) AND r.role='student' AND r.ended_at IS NULL
      WHERE st.institution_id=$1 AND st.offering_id=ANY(ARRAY(SELECT id FROM offs)) GROUP BY st.student_id),
    mk AS (SELECT l.student_id,sum(l.marks)::float8 AS got,sum(a.max_marks)::float8 AS outof FROM internal_assessment a
      JOIN offs ON (offs.institution_id,offs.id)=(a.institution_id,a.offering_id)
      CROSS JOIN LATERAL (SELECT DISTINCT ON (m.student_id) m.student_id,m.marks FROM internal_mark m WHERE m.institution_id=$1 AND m.assessment_id=a.id
        ORDER BY m.student_id,m.revision DESC) l
      JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(a.institution_id,a.offering_id,l.student_id) AND r.role='student' AND r.ended_at IS NULL
      WHERE a.published_at IS NOT NULL AND l.marks IS NOT NULL GROUP BY l.student_id)
    SELECT att.student_id AS student,${studentName("$1", "att.student_id")} AS name,att.present,att.recorded,round((100*mk.got/mk.outof)::numeric,1)::float8 AS marks
    FROM att JOIN mk USING (student_id) JOIN "user" u ON u.id=att.student_id WHERE att.recorded>0 AND mk.outof>0 ORDER BY name`,
    [scope.institution, scope.account])).rows.map(({ present, recorded, ...r }) => ({ ...r, attendance: attendanceShare(present, recorded)! }));
}
