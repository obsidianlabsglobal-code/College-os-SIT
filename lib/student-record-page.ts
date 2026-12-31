import { checks } from "./degree-records";
import { hodFor } from "./attendance-exceptions";
import { attendanceShare } from "./attendance-math";
import { isBelow } from "./attendance-insights";
import { db } from "./db";
import { exams } from "./exams";
import { publishedEntries } from "./internal-marks";
import { proctorRecords } from "./proctor-diary";
import type { Scope } from "./scope";
import { eligibilityOf, standing, type Status } from "./see-eligibility";
import { semesterJoin } from "./semester-dates";
import { studentName } from "./student-name";

// One student on one page (app/mentoring/record): what a mentor, a class mentor, the head of a department, the principal or the student already
// reads on other pages, put together. Nobody sees more here than there. Which part is for whom, and the page whose rule it is:
//   attendance      the student; the class mentor of the subject's class, its teacher, the head of its department (lib/attendance-insights.ts). The total also
//                   for the student's mentor, whose diary keeps it with every meeting (lib/proctor-diary.ts)
//   internal marks  the student, the mentor, the subject's teacher: what is published (lib/internal-marks.ts)
//   exam            the student, the subject's teacher, the head: every subject. The mentor: the ones not plainly eligible (lib/see-eligibility.ts)
//   exam seat       the student (lib/exams.ts)
//   points, internships  the student; a teacher, the class mentor, the head, the principal: totals, and the titles of the last 30 days (lib/degree-records.ts)
//   meetings        the mentor and the head, never the student (lib/proctor-diary.ts); goals: the mentor and the student (lib/mentoring.ts)
//   agreed absences the student; the head for 30 days after the decision (lib/attendance-exceptions.ts). Dates only, never the kind or the reason
//   library books, checked certificates  the student (lib/operations.ts, lib/learning-credentials.ts)
// Never here for anybody: results the student typed, fees, health, complaints and cases, reasons, profile text.
//
// Everything is asked at the same moment, so a page waits for the database once (lib/read-batch.ts), and what the reader may not see is dropped before
// it leaves this file. tests/student-record-page.test.ts compares every role and part with the function behind the page named above.

// $1 institution, $2 reader, $3 the reader's role. `s` and `o` are trusted SQL: a student's account and an offering.
const mentors = (s: string) => `($3='faculty' AND EXISTS (SELECT 1 FROM mentor_assignment ma WHERE ma.institution_id=$1 AND ma.mentor_id=$2 AND ma.student_id=${s} AND ma.ended_at IS NULL))`;
const classMentor = (o: string) => `($3='faculty' AND EXISTS (SELECT 1 FROM section_mentor cm WHERE cm.institution_id=$1 AND cm.section_id=${o}.section_id AND cm.account_id=$2 AND cm.ended_at IS NULL))`;
const teaches = (o: string) => `($3='faculty' AND EXISTS (SELECT 1 FROM roster tr WHERE tr.institution_id=$1 AND tr.offering_id=${o}.id AND tr.account_id=$2 AND tr.role='faculty' AND tr.ended_at IS NULL))`;
const heads = (o: string) => `($3='hod' AND EXISTS (SELECT 1 FROM course hc JOIN membership hm ON (hm.institution_id,hm.department_id)=(hc.institution_id,hc.department_id)
    WHERE (hc.institution_id,hc.id)=($1,${o}.course_id) AND hm.account_id=$2 AND hm.role='hod' AND hm.ended_at IS NULL))`;
const placed = (s: string, and = "true") => `EXISTS (SELECT 1 FROM roster pr JOIN offering po ON (po.institution_id,po.id)=(pr.institution_id,pr.offering_id)
    WHERE pr.institution_id=$1 AND pr.account_id=${s} AND pr.role='student' AND pr.ended_at IS NULL AND ${and})`;
/** SQL: the reader may open the page of student `s`: their own, a mentee's, one of a class they are mentor of, one on a subject of the department they head,
 * or for the principal any student of a class. A teacher of a subject alone does not. */
export const opensRecord = (s: string) => `(EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
  AND EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=$1 AND sm.account_id=${s} AND sm.role='student' AND sm.ended_at IS NULL)
  AND ($3='student' AND ${s}=$2 OR ${mentors(s)} OR $3='faculty' AND ${placed(s, classMentor("po"))} OR $3='hod' AND ${placed(s, heads("po"))} OR $3='principal' AND ${placed(s)}))`;
/** SQL: the reader sees this student's USN on another page: not the principal, and not a class mentor who neither teaches nor mentors the student. */
const usnFor = (s: string) => `($3 IN ('student','hod') OR ${mentors(s)} OR $3='faculty' AND ${placed(s, teaches("po"))})`;

export type RecordSubject = { id: string; course: string; section: string;
  attendance: { present: number; recorded: number; excused: number; share: number | null; target: number; college: boolean; below: boolean } | null;
  /** Published tests, or null where the reader does not see them. */ tests: { name: string; marks: number | null; max_marks: number; absent: boolean }[] | null;
  /** The internal marks as the exam counts them, and where the student stands for the exam. */
  exam: { status: Status | null; words: string; cie: number | null; cieMin: number | null; /** Attendance as the exam counts it: absences agreed are left out. */ counted: number | null; countedMin: number | null } | null };
export type StudentRecordPage = {
  id: string; name: string; usn: string | null; classes: string[]; mentor: string | null; timezone: string; today: string; minimum: number;
  /** Why the reader may open it. */ as: "own" | "mentor" | "class_mentor" | "hod" | "principal";
  attention: string[]; /** How many things need attention in all: at most three are named. */ attentionOf: number;
  /** Null for the principal, who reads no student's attendance or marks. */ subjects: RecordSubject[] | null;
  /** `all`: over every subject of the student, otherwise over those listed. */ overall: { present: number; recorded: number; share: number | null; all: boolean } | null;
  seat: { course: string; start: Date; room: string } | null;
  points: { awarded: number; waiting: number; target: number } | null;
  works: { internships: number; projects: number; /** Named: all of them for the student, those decided in the last 30 days for staff. */ named: { kind: string; title: string; organisation: string | null; from: string; to: string | null }[] } | null;
  meetings: { id: string; on: string; action: string; mentor: string; current: boolean }[] | null;
  goals: { body: string; on: string; agreed: string | null }[] | null;
  absences: { from: string; to: string }[] | null;
  books: { title: string; due: string; overdue: boolean }[] | null;
  certificates: { title: string; issuer: string; on: string }[] | null;
};

const SHOWN = 6;
const list = (columns: string, from: string, order: string, limit = SHOWN) => `coalesce((SELECT json_agg(q) FROM (SELECT ${columns} FROM ${from} ORDER BY ${order} LIMIT ${limit}) q),'[]')`;
const day = (column: string) => `to_char(${column},'YYYY-MM-DD')`;
type Person = Pick<StudentRecordPage, "id" | "name" | "usn" | "mentor" | "timezone" | "today" | "minimum"> & { mentoring: boolean };
type Subject = { id: string; course: string; section: string; active: boolean; phase: string; target: number; college: boolean; class_mentor: boolean; teaches: boolean; heads: boolean };
type Extras = { own: boolean; points: (NonNullable<StudentRecordPage["points"]> & { internships: number; projects: number }) | null; named: NonNullable<StudentRecordPage["works"]>["named"];
  goals: NonNullable<StudentRecordPage["goals"]>; absences: NonNullable<StudentRecordPage["absences"]>; books: NonNullable<StudentRecordPage["books"]>; certificates: NonNullable<StudentRecordPage["certificates"]> };

/** The page of one student ("me": the reader's own), or null when the reader may not open it. */
export async function studentRecordPage(scope: Scope, student: string): Promise<StudentRecordPage | null> {
  const own = scope.role === "student", id = student === "me" && own ? scope.account : student;
  if (!["student", "faculty", "hod", "principal"].includes(scope.role) || own && id !== scope.account || !id || id.length > 100) return null;
  const at = [scope.institution, scope.account, scope.role, id], subjectwise = scope.role !== "principal";
  const [people, subjectRows, extraRows, entries, eligibility, diary, sittings] = await Promise.all([
    db.query<Person>(`SELECT u.id,${studentName("$1", "u.id")} AS name,CASE WHEN ${usnFor("u.id")} THEN p.usn END AS usn,i.timezone,${day("(clock_timestamp() AT TIME ZONE i.timezone)::date")} AS today,
        ${mentors("u.id")} AS mentoring,coalesce((SELECT am.percent FROM attendance_minimum am WHERE am.institution_id=$1 ORDER BY am.revision DESC LIMIT 1),85) AS minimum,
        (SELECT mu.name FROM mentor_assignment a JOIN "user" mu ON mu.id=a.mentor_id JOIN membership mm ON mm.institution_id=$1 AND mm.account_id=a.mentor_id AND mm.role='faculty' AND mm.ended_at IS NULL
          WHERE a.institution_id=$1 AND a.student_id=u.id AND a.ended_at IS NULL AND ($3 IN ('student','hod') OR a.mentor_id=$2)) AS mentor
      FROM "user" u JOIN institution i ON i.id=$1 LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=u.id WHERE u.id=$4 AND ${opensRecord("u.id")}`, at),
    db.query<Subject>(`SELECT o.id,c.name AS course,s.name AS section,d.active,w.phase,t.target,t.college_minimum AS college,${classMentor("o")} AS class_mentor,${teaches("o")} AS teaches,${heads("o")} AS heads
      FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      JOIN attendance_offering_target t ON (t.institution_id,t.offering_id)=(o.institution_id,o.id) ${semesterJoin("o")}
      WHERE r.institution_id=$1 AND r.account_id=$4 AND r.role='student' AND r.ended_at IS NULL AND ${opensRecord("$4")} ORDER BY c.name,s.name,o.id`, at),
    // The short lists, each with its own rule, in one statement.
    db.query<Extras>(`SELECT $3='student' AND $2=$4 AS own,
      CASE WHEN $3='student' AND $2=$4 OR ${checks("$4")} THEN (SELECT json_build_object(
          'awarded',coalesce(sum(e.points_awarded) FILTER (WHERE e.kind='activity' AND e.state='approved'),0)::int,'waiting',count(*) FILTER (WHERE e.kind='activity' AND e.state='submitted')::int,
          'target',coalesce((SELECT t.target FROM student_points_target t WHERE t.institution_id=$1 AND t.student_id=$4),100),
          'internships',count(*) FILTER (WHERE e.kind='internship' AND e.state='approved')::int,'projects',count(*) FILTER (WHERE e.kind IN ('mini_project','project') AND e.state='approved')::int)
        FROM student_record_entry e WHERE e.institution_id=$1 AND e.student_id=$4) END AS points,
      ${list(`e.kind,e.title,e.organisation,${day("e.started_on")} AS "from",${day("e.ended_on")} AS "to"`, `student_record_entry e WHERE e.institution_id=$1 AND e.student_id=$4 AND e.kind<>'activity' AND e.state='approved'
        AND ($3='student' AND $2=$4 OR ${checks("$4")} AND e.decided_at>clock_timestamp()-interval '30 days')`, "e.started_on DESC,e.id")} AS named,
      ${list(`g.body,${day("g.created_at AT TIME ZONE i.timezone")} AS "on",${day("g.agreed_at AT TIME ZONE i.timezone")} AS agreed`, `mentoring_record g JOIN mentor_assignment a ON (a.institution_id,a.id)=(g.institution_id,g.assignment_id)
        WHERE g.institution_id=$1 AND g.kind='goal' AND a.student_id=$4 AND a.ended_at IS NULL AND ($3='student' AND $2=$4 OR $3='faculty' AND a.mentor_id=$2)`, "g.created_at DESC,g.id", 3)} AS goals,
      ${list(`${day("e.starts_on")} AS "from",${day("e.ends_on")} AS "to"`, `attendance_exception e WHERE e.institution_id=$1 AND e.student_id=$4 AND e.state='approved'
        AND ($3='student' AND $2=$4 OR $3='hod' AND ${hodFor} AND e.decided_at>now()-interval '30 days')`, "e.starts_on DESC,e.id")} AS absences,
      ${list(`b.title,${day("l.due_on")} AS due,l.due_on<(now() AT TIME ZONE i.timezone)::date AS overdue`, `custody_loan l JOIN library_item b ON (b.institution_id,b.id)=(l.institution_id,l.book_id)
        WHERE l.institution_id=$1 AND l.borrower_id=$4 AND l.returned_at IS NULL AND $3='student' AND $2=$4`, "l.due_on,l.id", 10)} AS books,
      ${list(`k.title,k.issuer,${day("k.earned_on")} AS "on"`, "learning_credential k WHERE k.institution_id=$1 AND k.student_id=$4 AND k.decision='verified' AND k.withdrawn_at IS NULL AND $3='student' AND $2=$4", "k.earned_on DESC,k.id")} AS certificates
      FROM institution i WHERE i.id=$1 AND ${opensRecord("$4")}`, at),
    subjectwise ? publishedEntries(scope.institution, id) : [], subjectwise ? eligibilityOf(scope.institution, id) : [],
    scope.role === "faculty" || scope.role === "hod" ? proctorRecords(scope, id) : [], own ? exams(scope) : [],
  ]);
  const [person] = people.rows, [extras] = extraRows.rows;
  if (!person || !extras) return null;
  const { mentoring, ...who } = person, now = subjectRows.rows.filter(s => s.phase === "current");
  const as = own ? "own" : mentoring ? "mentor" : scope.role === "hod" ? "hod" : scope.role === "principal" ? "principal" : "class_mentor";

  const every = now.map(s => {
    const course = eligibility.find(c => c.offering_id === s.id), row = course?.rows[0], full = own || s.teaches || s.heads;
    // As the exam counts it and My academics shows it: an absence that was excused is left out, for everybody who reads this page.
    const recorded = row?.counted ?? 0, count = { present: row?.present ?? 0, recorded };
    // The minimum is the one the exam page, My academics and home use: the scheme's exam rule, and without one the college's own.
    const target = course?.rule?.attendance_min_percent ?? s.target, college = !!course?.rule || s.college;
    const subject: RecordSubject = { id: s.id, course: s.course, section: s.section,
      attendance: own || s.class_mentor || s.teaches || s.heads ? { ...count, excused: row?.excused ?? 0, share: attendanceShare(count.present, recorded), target, college, below: isBelow(count.present, recorded, target) } : null,
      tests: s.active && (own || mentoring || s.teaches) ? entries.filter(e => e.offering_id === s.id).map(({ name, marks, max_marks, absent }) => ({ name, marks, max_marks, absent })) : null,
      exam: row && course && (full || mentoring && row.status && row.status !== "eligible") ? { status: row.status, words: standing(row, course.rule, !!course.frozen), cie: row.cie_percent, cieMin: course.rule?.cie_min_percent ?? null, counted: row.attendance_percent, countedMin: course.rule?.attendance_min_percent ?? null } : null };
    return { subject, count };
  });
  const seen = every.filter(e => own || mentoring || e.subject.attendance), all = own || mentoring, inTotal = all ? every : seen;
  const present = inTotal.reduce((n, e) => n + e.count.present, 0), recorded = inTotal.reduce((n, e) => n + e.count.recorded, 0);
  const subjects = subjectwise ? seen.map(e => e.subject) : null, next = sittings.find(e => e.state === "published" && e.finish.getTime() > Date.now());
  const books = extras.own ? extras.books : null, attention = needs(subjects ?? [], books ?? []);
  return { ...who, as, classes: [...new Set((now.length ? now : subjectRows.rows).map(s => s.section))], subjects, attention: attention.slice(0, 3), attentionOf: attention.length,
    overall: inTotal.length && subjectwise ? { present, recorded, share: attendanceShare(present, recorded), all } : null,
    seat: next ? { course: next.course, start: next.start, room: next.room } : null,
    points: extras.points && { awarded: extras.points.awarded, waiting: extras.points.waiting, target: extras.points.target },
    works: extras.points && { internships: extras.points.internships, projects: extras.points.projects, named: extras.named },
    meetings: mentoring || scope.role === "hod" ? diary.flatMap(d => d.meetings.map(m => ({ id: m.id, on: m.met_on, action: m.agreed_action, mentor: d.mentor, current: d.current }))).sort((a, b) => b.on.localeCompare(a.on)).slice(0, 5) : null,
    goals: own || mentoring ? extras.goals : null, absences: own || scope.role === "hod" ? extras.absences : null, books, certificates: extras.own ? extras.certificates : null };
}

/** What needs attention, each with its number: attendance below its minimum (furthest first), internal marks below what the exam asks, books past their date.
 * Facts about subjects and books, never a word about the person. */
function needs(subjects: RecordSubject[], books: NonNullable<StudentRecordPage["books"]>) {
  const low = subjects.flatMap(s => s.attendance?.below ? [{ gap: s.attendance.target - s.attendance.share!, text: `${s.course}: attendance ${s.attendance.share}%, ${s.attendance.college ? "minimum" : "target"} ${s.attendance.target}%` }]
    // A mentor who neither teaches the subject nor is class mentor sees its attendance where the exam is in question.
    : !s.attendance && s.exam && s.exam.counted !== null && s.exam.countedMin !== null && s.exam.counted < s.exam.countedMin ? [{ gap: s.exam.countedMin - s.exam.counted, text: `${s.course}: attendance ${s.exam.counted}%, the exam needs ${s.exam.countedMin}%` }] : []);
  const marks = subjects.flatMap(s => s.exam && s.exam.cie !== null && s.exam.cieMin !== null && s.exam.cie < s.exam.cieMin ? [{ gap: s.exam.cieMin - s.exam.cie, text: `${s.course}: internal marks ${s.exam.cie}%, the exam needs ${s.exam.cieMin}%` }] : []);
  const late = books.filter(b => b.overdue).length, order = (a: { gap: number }, b: { gap: number }) => b.gap - a.gap;
  return [...low.sort(order), ...marks.sort(order)].map(n => n.text).concat(late ? [`Library: ${late} ${late === 1 ? "book is" : "books are"} past the return date`] : []);
}

export type RecordPerson = { id: string; name: string; usn: string | null; classes: string | null };
export const PEOPLE_SHOWN = 60;
/** The students whose page the reader may open, by class and name, at most sixty; `find` looks in the name, and in the USN where the reader sees it. */
export async function recordPeople(scope: Scope, find = ""): Promise<{ rows: RecordPerson[]; more: boolean }> {
  if (!["faculty", "hod", "principal"].includes(scope.role)) return { rows: [], more: false };
  const { rows } = await db.query<RecordPerson>(`SELECT * FROM (SELECT u.id,${studentName("$1", "u.id")} AS name,CASE WHEN ${usnFor("u.id")} THEN p.usn END AS usn,
      (SELECT string_agg(DISTINCT s.name,', ') FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
        WHERE r.institution_id=$1 AND r.account_id=u.id AND r.role='student' AND r.ended_at IS NULL) AS classes
    FROM membership st JOIN "user" u ON u.id=st.account_id LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=u.id
    WHERE st.institution_id=$1 AND st.role='student' AND st.ended_at IS NULL AND ${opensRecord("u.id")}) x
    WHERE $4='' OR strpos(lower(x.name),lower($4))>0 OR strpos(lower(coalesce(x.usn,'')),lower($4))>0 ORDER BY x.classes NULLS LAST,x.name,x.id LIMIT ${PEOPLE_SHOWN + 1}`, [scope.institution, scope.account, scope.role, find.trim().slice(0, 80)]);
  return { rows: rows.slice(0, PEOPLE_SHOWN), more: rows.length > PEOPLE_SHOWN };
}
