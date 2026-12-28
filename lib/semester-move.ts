import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { lockSchedule } from "./academic-day";
import { audit, WorkflowError } from "./assignments";
import { courseFor, lockSectionRoster, managedClasses, managedSection, manager, newestTerm, optionalCode, setTeachers, subjectName } from "./class-subjects";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { notSuspendedSql } from "./suspension-sql";
import { applyTeachingCalendar } from "./term-end";
import { personKeys } from "./timetable-draft";

// ---------------------------------------------------------------------------------------------------------------------
// Moving a class to its next semester. The office, or the head of the department that owns most of the class's subjects, closes the
// old term for one or more classes and opens the new one: a new term, new subjects with teachers when known, and the students who go
// on. A new academic_term is what separates semesters. Nothing old is changed or closed: every old class list stays open, so marks,
// attendance corrections, exam eligibility, seating and results of the old term work exactly as before. Only the office decides who
// moves; no promotion or credit rule is applied here.
//
// The preview runs the very same move inside a transaction that is rolled back, so it cannot say anything the move does not do.
// Confirming sends back a fingerprint of what was shown; if anything changed since, nothing is moved and the person looks again.
// ---------------------------------------------------------------------------------------------------------------------

type Query = Pick<PoolClient, "query">;
const unavailable = () => new WorkflowError("This action is unavailable.");
export const leaveReasons = { left: "Left the college", detained: "Detained or repeating the semester", other: "Another reason" } as const;
export type LeaveReason = keyof typeof leaveReasons;

// ---- The subject list a person types or pastes ----

export type NewSubject = { name: string; code?: string; teachers: string[] };
const looksLikeCode = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9 ./-]{0,15}$/;

/**
 * One subject per line: "code, name", or only the name; a teacher may follow after a semicolon (several: more semicolons). Columns
 * copied from a sheet (tabs) read the same way: code, name, teacher. A teacher is matched by full name, without Dr or Prof.
 */
export function parseSubjects(text: string, staff: readonly { id: string; name: string }[]): NewSubject[] {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length > 40) throw new WorkflowError("A class can have at most 40 subjects.");
  const seen = new Set<string>(), codes = new Set<string>();
  return lines.map((line, i) => {
    const at = `Subject line ${i + 1}`;
    const columns = line.split("\t").map(c => c.trim());
    const [head, ...rest] = columns.length > 1 ? [columns.slice(0, 2).join(", "), ...columns.slice(2)] : line.split(";").map(c => c.trim());
    const comma = head.indexOf(","), first = comma > 0 ? head.slice(0, comma).trim() : "";
    const coded = looksLikeCode.test(first);
    const name = subjectName.safeParse((coded ? head.slice(comma + 1) : head).trim().replace(/^,\s*/, "").replace(/\s+/g, " "));
    if (!name.success) throw new WorkflowError(`${at}: give the subject’s name, for example “BEE601, Power Electronics”.`);
    const code = optionalCode.safeParse(coded ? first : undefined);
    if (!code.success) throw new WorkflowError(`${at}: the code can have up to 16 letters, digits, spaces, dots, slashes or dashes.`);
    if (seen.has(name.data.toLowerCase())) throw new WorkflowError(`${at}: ${name.data} is on the list twice.`);
    if (code.data && codes.has(code.data.toLowerCase())) throw new WorkflowError(`${at}: the code ${code.data} is on the list twice.`);
    seen.add(name.data.toLowerCase());
    if (code.data) codes.add(code.data.toLowerCase());
    const teachers = rest.flatMap(part => part.split(";")).map(t => t.trim()).filter(Boolean).map(typed => {
      const found = staff.filter(t => personKeys(t.name).full === personKeys(typed).full);
      if (found.length !== 1) throw new WorkflowError(found.length ? `${at}: more than one teacher is called ${typed}. Leave the teacher out and choose them on Class subjects after the move.`
        : `${at}: no teacher called ${typed} has joined the college. Check the spelling, or leave the teacher out for now.`);
      return found[0].id;
    });
    return { name: name.data, ...(code.data ? { code: code.data } : {}), teachers: [...new Set(teachers)] };
  });
}

// ---- What the page needs before a move ----

const canMove = (scope: Scope) => scope.role === "admin" || scope.role === "hod";
/** The department that owns most of the class's subjects in its newest term. */
const mainDepartment = (section: string) => `(SELECT mc.department_id FROM offering mo JOIN course mc ON (mc.institution_id,mc.id)=(mo.institution_id,mo.course_id)
  WHERE mo.institution_id=$1 AND mo.section_id=${section} AND mo.term_id=${newestTerm("$1", section)} GROUP BY mc.department_id ORDER BY count(*) DESC,mc.department_id LIMIT 1)`;

/** A class the caller may move: the rights of Class subjects, and for a department head only a class that is mostly their department's. */
async function movableSection(client: Query, scope: Scope, section: string, lock: boolean) {
  if (!canMove(scope)) throw unavailable();
  const managed = await managedSection(client, scope, section, lock);
  const { rows: [main] } = await client.query<{ department: string | null }>(`SELECT ${mainDepartment("$2::uuid")} AS department`, [scope.institution, section]);
  if (scope.role === "hod" && main.department !== managed.department) throw unavailable();
  return { ...managed, department: main.department };
}

/** The students the class has now: on one of its subjects of `term`, or approved for the class and term but not on a subject yet. */
const classStudents = `SELECT m.account_id AS id FROM membership m WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL AND (
    EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      WHERE r.institution_id=$1 AND r.account_id=m.account_id AND r.role='student' AND r.ended_at IS NULL AND o.section_id=$2 AND o.term_id=$3)
    OR EXISTS (SELECT 1 FROM student_admission a JOIN "user" au ON lower(au.email)=a.email WHERE a.institution_id=$1 AND au.id=m.account_id AND a.section_id=$2
      AND a.term_id=$3 AND a.revoked_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        WHERE r.institution_id=$1 AND r.account_id=m.account_id AND r.role='student' AND o.section_id=$2 AND o.term_id=$3)))`;

export type MovableClass = { id: string; name: string; term: string; subjects: number; students: number;
  /** The class's latest move, when its newest term was opened by one. */
  move: { id: string; from: string; last_day: string; first_day: string; started: boolean } | null };
export async function movableClasses(scope: Scope): Promise<MovableClass[]> {
  if (!canMove(scope)) return [];
  const classes = await managedClasses(scope);
  if (!classes.length) return [];
  const me = await manager(db, scope, false);
  const { rows } = await db.query<{ section: string; department: string | null; id: string | null; from: string; last_day: string; first_day: string; started: boolean }>(`SELECT s.id AS section,
      ${mainDepartment("s.id")} AS department,mv.id,f.name AS "from",to_char(mv.last_day,'YYYY-MM-DD') AS last_day,to_char(mv.first_day,'YYYY-MM-DD') AS first_day,
      mv.first_day<=(now() AT TIME ZONE i.timezone)::date AS started
    FROM section s JOIN institution i ON i.id=s.institution_id
    LEFT JOIN semester_move mv ON mv.institution_id=s.institution_id AND mv.section_id=s.id AND mv.undone_at IS NULL AND mv.to_term_id=${newestTerm("$1", "s.id")}
    LEFT JOIN academic_term f ON (f.institution_id,f.id)=(mv.institution_id,mv.from_term_id)
    WHERE s.institution_id=$1 AND s.id=ANY($2::uuid[])`, [scope.institution, classes.map(c => c.id)]);
  return classes.flatMap(c => {
    const row = rows.find(r => r.section === c.id);
    if (!row || (me.department && row.department !== me.department)) return [];
    return [{ id: c.id, name: c.name, term: c.term, subjects: c.subjects, students: c.students,
      move: row.id ? { id: row.id, from: row.from, last_day: row.last_day, first_day: row.first_day, started: row.started } : null }];
  });
}

export type MoveSetup = { id: string; name: string; term_id: string; term: string; term_ends: string | null; semester: number | null;
  subjects: { id: string; name: string; code: string | null; held: number }[];
  students: { id: string; name: string; usn: string | null; semester: number | null }[] };
/** What the steps show for the chosen classes. A class the caller may not move is left out. */
export async function moveSetup(scope: Scope, sections: string[]): Promise<MoveSetup[]> {
  const ids = [...new Set(sections)].filter(id => z.uuid().safeParse(id).success).slice(0, 12);
  const out: MoveSetup[] = [];
  for (const id of ids) {
    const s = await movableSection(db, scope, id, false).catch(error => { if (error instanceof WorkflowError) return null; throw error; });
    if (!s) continue;
    const [subjects, students, term] = await Promise.all([
      db.query<MoveSetup["subjects"][number]>(`SELECT o.id,c.name,c.code,(SELECT count(*)::int FROM class_session cs WHERE cs.institution_id=o.institution_id
          AND cs.offering_id=o.id AND cs.state='conducted') AS held
        FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        WHERE o.institution_id=$1 AND o.section_id=$2 AND o.term_id=$3 AND o.retired_at IS NULL AND ($4::text<>'hod' OR c.department_id=$5) ORDER BY c.name,o.id`,
      [scope.institution, id, s.term, scope.role, s.department]),
      db.query<MoveSetup["students"][number]>(`SELECT u.id,${studentName("$1", "u.id")} AS name,p.usn,p.semester FROM (${classStudents}) x JOIN "user" u ON u.id=x.id
        LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=u.id ORDER BY p.usn NULLS LAST,name,u.id`, [scope.institution, id, s.term]),
      db.query<{ ends: string | null }>("SELECT to_char(ends_on,'YYYY-MM-DD') AS ends FROM academic_term WHERE institution_id=$1 AND id=$2", [scope.institution, s.term]),
    ]);
    const counts = new Map<number, number>();
    for (const { semester } of students.rows) if (semester) counts.set(semester, (counts.get(semester) ?? 0) + 1);
    const semester = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
    out.push({ id, name: s.name, term_id: s.term, term: s.term_name, term_ends: term.rows[0].ends, semester: semester && semester < 10 ? semester : null,
      subjects: subjects.rows, students: students.rows });
  }
  return out;
}

/** Terms that earlier moves opened and that have not ended, newest first: the next class can join the same one. */
export async function openTerms(scope: Scope): Promise<{ name: string; first_day: string }[]> {
  if (!canMove(scope)) return [];
  return (await db.query<{ name: string; first_day: string }>(`SELECT t.name,to_char(min(mv.first_day),'YYYY-MM-DD') AS first_day FROM semester_move mv
      JOIN academic_term t ON (t.institution_id,t.id)=(mv.institution_id,mv.to_term_id) JOIN institution i ON i.id=mv.institution_id
    WHERE mv.institution_id=$1 AND mv.undone_at IS NULL AND (t.ends_on IS NULL OR t.ends_on>=(now() AT TIME ZONE i.timezone)::date)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    GROUP BY t.id,t.name,t.created_at ORDER BY t.created_at DESC LIMIT 5`, [scope.institution, scope.account, scope.role])).rows;
}

// ---- The move ----

const day = z.iso.date("Choose a date.");
const classInput = z.object({
  section: z.uuid(), from: z.uuid(),
  semester: z.preprocess(v => v === "" || v === undefined || v === null ? null : Number(v), z.number().int().min(1).max(9, "The semester now must be from 1 to 9.").nullable()),
  subjects: z.string().max(8000).default(""), copyFrom: z.preprocess(v => v || undefined, z.uuid().optional()),
  retire: z.array(z.uuid()).max(40).default([]),
  leaveOut: z.array(z.object({ student: z.string().min(1).max(128), reason: z.enum(["left", "detained", "other"], "Choose why the student is left out."),
    note: z.string().trim().max(200).optional() }).refine(v => v.reason !== "other" || !!v.note, "Write the reason for each student left out for another reason.")).max(400).default([]),
});
const moveInput = z.object({
  lastDay: day, firstDay: day, term: z.string().trim().min(2, "Name the new term, for example Even 2027.").max(80),
  classes: z.array(classInput).min(1, "Choose at least one class.").max(12),
}).refine(v => v.firstDay > v.lastDay, "The new semester must start after the last day of the old one.")
  .refine(v => (Date.parse(v.firstDay) - Date.parse(v.lastDay)) / 86400000 <= 200, "There are more than 200 days between the two semesters. Check the dates.")
  .refine(v => new Set(v.classes.map(c => c.section)).size === v.classes.length, "A class is on the list twice.");
export type MoveInput = z.input<typeof moveInput>;

export type ClassPlan = { section: string; name: string; from: string; to: string; new_term: boolean;
  subjects: { name: string; code: string | null; teachers: string[]; known: boolean }[]; moving: number;
  left_out: { name: string; reason: LeaveReason }[];
  semester: { from: number; to: number; changed: number; unmatched: { name: string; semester: number | null }[] } | null;
  /** Old classes after the last day: cancelled, drafts removed, and those that stay because attendance was recorded. */
  cancelled: number; drafts: number; kept: number; /** Old classes still to hold up to the last day. */ still: number;
  retired: string[]; waiting: number };
export type MovePlan = { last_day: string; first_day: string; term: string; classes: ClassPlan[]; seen: string };

const shown = (date: string) => new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));

/** The term the class moves into: one of the same scheme and name opened after the old term, or a new one. */
async function targetTerm(client: PoolClient, scope: Scope, from: string, name: string, firstDay: string) {
  const { rows: [found] } = await client.query<{ id: string; newer: boolean; ends: string | null }>(`SELECT t.id,(t.created_at,t.id)>(f.created_at,f.id) AS newer,
      to_char(t.ends_on,'YYYY-MM-DD') AS ends
    FROM academic_term f JOIN academic_term t ON (t.institution_id,t.scheme_id)=(f.institution_id,f.scheme_id) AND lower(t.name)=lower($3)
    WHERE f.institution_id=$1 AND f.id=$2 ORDER BY 2 DESC,t.created_at DESC LIMIT 1 FOR UPDATE OF t`, [scope.institution, from, name]);
  if (found && !found.newer) throw new WorkflowError(`There is already an older term called ${name}. Give the new term another name.`);
  if (found?.ends && found.ends < firstDay) throw new WorkflowError(`${name} already ends on ${shown(found.ends)}. Choose an earlier first day, or another name.`);
  if (found) {
    await client.query("UPDATE academic_term SET starts_on=least(starts_on,$3::date) WHERE institution_id=$1 AND id=$2", [scope.institution, found.id, firstDay]);
    return { id: found.id, created: false };
  }
  const { rows: [added] } = await client.query<{ id: string }>(`INSERT INTO academic_term (institution_id,scheme_id,name,starts_on)
    SELECT institution_id,scheme_id,$3,$4 FROM academic_term WHERE institution_id=$1 AND id=$2 RETURNING id`, [scope.institution, from, name, firstDay]);
  await audit(client, scope, added.id, "institution.term");
  return { id: added.id, created: true };
}

/** The subjects another class already has in the semester it was moved to. */
async function copiedSubjects(client: PoolClient, scope: Scope, section: string): Promise<NewSubject[]> {
  const source = await movableSection(client, scope, section, false);
  const { rows } = await client.query<{ name: string; code: string | null }>(`SELECT c.name,c.code FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE o.institution_id=$1 AND o.section_id=$2 AND o.term_id=$3 AND o.retired_at IS NULL AND c.retired_at IS NULL
      AND EXISTS (SELECT 1 FROM semester_move mv WHERE mv.institution_id=$1 AND mv.section_id=$2 AND mv.to_term_id=$3 AND mv.undone_at IS NULL)
    ORDER BY c.name`, [scope.institution, section, source.term]);
  if (!rows.length) throw new WorkflowError(`${source.name} has not been moved yet, so there is nothing to copy. Type the subjects instead.`);
  return rows.map(r => ({ name: r.name, ...(r.code ? { code: r.code } : {}), teachers: [] }));
}

/** Sets the semester on the profiles of these students from `from` to `to`, only where it is `from` now, and keeps the old value in their record history. */
async function changeSemester(client: PoolClient, scope: Scope, students: string[], from: number, to: number, reason: string) {
  const { rows } = await client.query<{ id: string }>(`UPDATE person_detail SET semester=$4,updated_at=clock_timestamp()
    WHERE institution_id=$1 AND account_id=ANY($2::text[]) AND semester=$3 RETURNING account_id AS id`, [scope.institution, students, from, to]);
  const changed = rows.map(r => r.id);
  await client.query(`INSERT INTO person_detail_change (institution_id,account_id,field,old_value,new_value,reason,changed_by)
    SELECT $1,x,'semester',$3,$4,$5,$6 FROM unnest($2::text[]) x`, [scope.institution, changed, String(from), String(to), reason, scope.account]);
  return new Set(changed);
}

async function run(client: PoolClient, scope: Scope, raw: unknown): Promise<MovePlan> {
  const input = moveInput.parse(raw);
  await manager(client, scope, true);
  await lockSchedule(client, scope.institution);  // one timetable or semester change at a time in the college; also stops two presses at once
  const classes: ClassPlan[] = [], people: string[][] = [];
  const typed = new Map<string, NewSubject[]>();
  for (const wanted of [...input.classes].sort((a, b) => a.section.localeCompare(b.section)))
    await movableSection(client, scope, wanted.section, true);
  for (const wanted of input.classes) {
    const section = await movableSection(client, scope, wanted.section, false);
    const institution = scope.institution;
    if (section.term !== wanted.from) {
      const { rowCount: moved } = await client.query("SELECT 1 FROM semester_move WHERE institution_id=$1 AND section_id=$2 AND from_term_id=$3 AND undone_at IS NULL", [institution, section.id, wanted.from]);
      throw new WorkflowError(moved ? `${section.name} is already in ${section.term_name}. Nothing was changed again.` : `${section.name} changed since you opened this page. Open it again.`);
    }
    const { rows: [on] } = await client.query<{ active: boolean }>("SELECT active FROM department WHERE institution_id=$1 AND id=$2 FOR SHARE", [institution, section.department]);
    if (!section.department || !on?.active) throw new WorkflowError(`${section.name}’s department is not switched on. Ask the college office.`);
    const { rows: [old] } = await client.query<{ ends: string | null; began: string | null }>(`SELECT to_char(t.ends_on,'YYYY-MM-DD') AS ends,
        (SELECT to_char(mv.first_day,'YYYY-MM-DD') FROM semester_move mv WHERE mv.institution_id=$1 AND mv.section_id=$3 AND mv.to_term_id=t.id AND mv.undone_at IS NULL) AS began
      FROM academic_term t WHERE t.institution_id=$1 AND t.id=$2`, [institution, section.term, section.id]);
    if (old.ends && input.lastDay > old.ends) throw new WorkflowError(`${section.term_name} ends on ${shown(old.ends)} for every class. Choose that day or an earlier one, or change the term end on Weekly timetable first.`);
    if (old.began && input.lastDay < old.began) throw new WorkflowError(`${section.name} started ${section.term_name} on ${shown(old.began)}. Its last day must be after that.`);

    // 1. Subjects: typed, or the list of another class.
    const { rows: staff } = await client.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL`, [institution]);
    let subjects: NewSubject[];
    try { subjects = parseSubjects(wanted.subjects, staff); }
    catch (error) { throw error instanceof WorkflowError ? new WorkflowError(`${section.name}. ${error.message}`) : error; }
    if (wanted.copyFrom) {
      if (wanted.copyFrom === section.id) throw new WorkflowError(`${section.name}: choose another class to copy from.`);
      const copied = typed.get(wanted.copyFrom)?.map(s => ({ ...s, teachers: [] })) ?? await copiedSubjects(client, scope, wanted.copyFrom);
      subjects = [...subjects, ...copied.filter(c => !subjects.some(s => s.name.toLowerCase() === c.name.toLowerCase()))];
    }
    if (!subjects.length) throw new WorkflowError(`${section.name} needs at least one subject for the new semester. Type them, or copy them from another class.`);
    typed.set(section.id, subjects);
    const target = await targetTerm(client, scope, section.term, input.term, input.firstDay);
    const plan: ClassPlan = { section: section.id, name: section.name, from: section.term_name, to: input.term, new_term: target.created, subjects: [], moving: 0, left_out: [],
      semester: null, cancelled: 0, drafts: 0, kept: 0, still: 0, retired: [], waiting: 0 };
    const offerings: { id: string; teachers: string[] }[] = [];
    for (const subject of subjects) {
      if (subject.code) {
        const { rows: [clash] } = await client.query<{ name: string }>(`SELECT name FROM course WHERE institution_id=$1 AND department_id=$2 AND lower(code)=lower($3)
          AND lower(name)<>lower($4) AND retired_at IS NULL AND NOT EXISTS (SELECT 1 FROM course x WHERE x.institution_id=$1 AND x.department_id=$2 AND lower(x.name)=lower($4)) LIMIT 1`,
        [institution, section.department, subject.code, subject.name]);
        if (clash) throw new WorkflowError(`${section.name}. The code ${subject.code} already belongs to ${clash.name}. Use that name, or correct the code.`);
      }
      const { course, created } = await courseFor(client, scope, section.department, subject).catch(error => {
        throw error instanceof WorkflowError ? new WorkflowError(`${subject.name}. ${error.message}`) : error; });
      const { rows: [offering] } = await client.query<{ id: string }>(`INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id,course_id,section_id,term_id) DO NOTHING RETURNING id`, [institution, course, section.id, target.id]);
      if (!offering) throw new WorkflowError(`${section.name} already has ${subject.name} in ${input.term}.`);
      await audit(client, scope, offering.id, "class.subject_added");
      offerings.push({ id: offering.id, teachers: subject.teachers });
      const { rows: [saved] } = await client.query<{ name: string; code: string | null }>("SELECT name,code FROM course WHERE institution_id=$1 AND id=$2", [institution, course]);
      plan.subjects.push({ ...saved, known: !created, teachers: subject.teachers.map(id => staff.find(t => t.id === id)!.name) });
    }
    await lockSectionRoster(client, institution, section.id);  // after the courses, in the order Class subjects takes them
    for (const o of offerings) if (o.teachers.length) await setTeachers(client, institution, section.id, o.id, o.teachers);

    // 2. Students: everyone on the class now, less those left out with a reason.
    const { rows: students } = await client.query<{ id: string; name: string; semester: number | null }>(`SELECT u.id,${studentName("$1", "u.id")} AS name,p.semester
      FROM (${classStudents}) x JOIN "user" u ON u.id=x.id LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=u.id ORDER BY p.usn NULLS LAST,name,u.id`,
    [institution, section.id, section.term]);
    const out = new Map(wanted.leaveOut.map(l => [l.student, l]));
    if ([...out.keys()].some(id => !students.some(s => s.id === id))) throw new WorkflowError(`A student you left out is no longer in ${section.name}. Open the page again.`);
    const moving = students.filter(s => !out.has(s.id));
    plan.moving = moving.length;
    plan.left_out = students.flatMap(s => out.has(s.id) ? [{ name: s.name, reason: out.get(s.id)!.reason }] : []);
    await client.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,o,s,'student' FROM unnest($2::uuid[]) o CROSS JOIN unnest($3::text[]) s`,
      [institution, offerings.map(o => o.id), moving.map(s => s.id)]);

    // 3. The move itself, then what follows from it: later classes of the old term, leftover subjects and the semester on profiles.
    const retire = [...new Set(wanted.retire)];
    const { rows: retired } = await client.query<{ id: string; name: string }>(`UPDATE offering o SET retired_at=clock_timestamp(),retired_by=$5 FROM course c
      WHERE o.institution_id=$1 AND o.section_id=$2 AND o.term_id=$3 AND o.id=ANY($4::uuid[]) AND o.retired_at IS NULL AND (c.institution_id,c.id)=(o.institution_id,o.course_id)
        AND ($6::text<>'hod' OR c.department_id=$7) RETURNING o.id,c.name`, [institution, section.id, section.term, retire, scope.account, scope.role, section.department]);
    if (retired.length !== retire.length) throw new WorkflowError(`A subject you chose to retire is no longer in ${section.name}’s list. Open the page again.`);
    plan.retired = retired.map(r => r.name).sort();
    for (const r of retired) await audit(client, scope, r.id, "class.subject_retired");
    const { rows: [move] } = await client.query<{ id: string }>(`INSERT INTO semester_move (institution_id,section_id,from_term_id,to_term_id,last_day,first_day,from_semester,to_semester,retired,moved_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [institution, section.id, section.term, target.id, input.lastDay, input.firstDay, wanted.semester,
      wanted.semester === null ? null : wanted.semester + 1, retired.map(r => r.id), scope.account]);
    const after = await applyTeachingCalendar(client, scope, section.term, section.id);
    await client.query("UPDATE semester_move SET cancelled=$3 WHERE institution_id=$1 AND id=$2", [institution, move.id, after.ids]);
    Object.assign(plan, { cancelled: after.cancelled, drafts: after.removed });
    const { rows: [left] } = await client.query<{ kept: number; still: number; waiting: number }>(`SELECT
        count(*) FILTER (WHERE (lower(cs.slot) AT TIME ZONE i.timezone)::date>$4::date AND cs.state<>'cancelled')::int AS kept,
        count(*) FILTER (WHERE (lower(cs.slot) AT TIME ZONE i.timezone)::date<=$4::date AND cs.state='published' AND lower(cs.slot)>clock_timestamp())::int AS still,
        (SELECT count(*)::int FROM signup_request q WHERE q.institution_id=$1 AND q.section_id=$2 AND q.state='pending') AS waiting
      FROM class_session cs JOIN institution i ON i.id=cs.institution_id JOIN offering o ON (o.institution_id,o.id)=(cs.institution_id,cs.offering_id)
      WHERE cs.institution_id=$1 AND o.section_id=$2 AND o.term_id=$3`, [institution, section.id, section.term, input.lastDay]);
    Object.assign(plan, left);
    let changed = new Set<string>();
    if (wanted.semester !== null) {
      changed = await changeSemester(client, scope, moving.map(s => s.id), wanted.semester, wanted.semester + 1, `Moved with the class to ${input.term}`);
      plan.semester = { from: wanted.semester, to: wanted.semester + 1, changed: changed.size, unmatched: moving.filter(s => !changed.has(s.id)).map(s => ({ name: s.name, semester: s.semester })) };
    }
    const all = students.map(s => ({ id: s.id, outcome: out.has(s.id) ? "left_out" : "moved", reason: out.get(s.id)?.reason ?? null, note: out.get(s.id)?.note || null,
      before: s.semester, after: changed.has(s.id) ? wanted.semester! + 1 : null }));
    await client.query(`INSERT INTO semester_move_student (institution_id,move_id,student_id,outcome,reason,note,semester_before,semester_after,changed_by)
      SELECT $1,$2,x.id,x.outcome,x.reason,x.note,x.before,x.after,$4 FROM jsonb_to_recordset($3::jsonb) AS x(id text,outcome text,reason text,note text,before smallint,after smallint)`,
    [institution, move.id, JSON.stringify(all), scope.account]);
    await audit(client, scope, move.id, "semester.moved");
    // The new term must be what every other page now takes as the class's newest term.
    const { rows: [now] } = await client.query<{ term: string }>(`SELECT ${newestTerm("$1", "$2::uuid")} AS term`, [institution, section.id]);
    if (now.term !== target.id) throw new WorkflowError(`${input.term} is older than another term of ${section.name}. Give the new term another name.`);
    classes.push(plan);
    people.push(all.map(s => `${s.id}:${s.outcome}:${s.after ?? ""}`).sort());
  }
  const shownPlan = { last_day: input.lastDay, first_day: input.firstDay, term: input.term, classes };
  return { ...shownPlan, seen: createHash("sha256").update(JSON.stringify([shownPlan, people])).digest("hex") };
}

const collide = (error: unknown): never => {
  if ((error as { code?: string }).code === "23505") throw new WorkflowError("Someone else moved one of these classes just now. Open the page again.");
  throw error;
};
class Shown extends Error { constructor(readonly plan: MovePlan) { super("preview"); } }
/** Exactly what the move would do now: the move itself, run and rolled back. */
export async function previewMove(scope: Scope, raw: unknown): Promise<MovePlan> {
  try {
    return await transaction<MovePlan>(async client => { throw new Shown(await run(client, scope, raw)); });
  } catch (error) {
    if (error instanceof Shown) return error.plan;
    return collide(error);
  }
}
/** Moves the classes, all or none, when nothing has changed since the preview whose `seen` value is sent back. */
export async function moveClasses(scope: Scope, raw: unknown, seen: unknown): Promise<MovePlan> {
  const expected = z.string().regex(/^[0-9a-f]{64}$/, "Check what will change first.").parse(seen);
  return transaction(async client => {
    const plan = await run(client, scope, raw);
    if (plan.seen !== expected) throw new WorkflowError("Something changed since you checked, for example a student joined. Nothing was moved. Check again and then confirm.");
    return plan;
  }).catch(collide);
}

// ---- After the move ----

const recordWords: Record<string, (n: number) => string> = {
  class_session: n => `${n} ${n === 1 ? "class" : "classes"} on the timetable`, assignment: n => `${n} ${n === 1 ? "assignment" : "assignments"}`,
  course_resource: n => `${n} study ${n === 1 ? "material" : "materials"}`, internal_assessment: n => `${n} internal ${n === 1 ? "test" : "tests"}`,
  exam_sitting: n => `${n} ${n === 1 ? "exam" : "exams"}`,
};
async function whyNoUndo(client: Query, institution: string, move: string) {
  const [records, joined] = [await client.query<{ source: string; records: string }>("SELECT source,records FROM semester_move_records($1,$2)", [institution, move]),
    await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM student_admission a JOIN semester_move mv ON (mv.institution_id,mv.section_id,mv.to_term_id)=(a.institution_id,a.section_id,a.term_id)
      WHERE mv.institution_id=$1 AND mv.id=$2 AND a.revoked_at IS NULL`, [institution, move])];
  const reasons = records.rows.filter(r => recordWords[r.source]).map(r => recordWords[r.source](Number(r.records)));
  const other = records.rows.filter(r => !recordWords[r.source]).length;
  if (other) reasons.push(reasons.length ? "other work on the new subjects" : "work on the new subjects");
  const n = joined.rows[0].n;
  if (n) reasons.push(`${n} ${n === 1 ? "student who joined" : "students who joined"} after the move`);
  return reasons;
}
const list = (items: string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

export type MoveRecord = { id: string; section: string; name: string; from: string; to: string; last_day: string; first_day: string; moved_at: Date; by: string;
  moved: number; unchanged: { id: string; name: string; semester: number | null }[]; without_teacher: number;
  left_out: { id: string; name: string; usn: string | null; reason: LeaveReason; note: string | null }[];
  /** Everyone who moved, for taking one student back. */ students: { id: string; name: string; usn: string | null }[];
  /** Null while the move can be undone. */ no_undo: string | null };
/** One class's latest move, for the people who may move it. */
export async function moveRecord(scope: Scope, section: string): Promise<MoveRecord | null> {
  if (!z.uuid().safeParse(section).success) return null;
  const managed = await movableSection(db, scope, section, false).catch(error => { if (error instanceof WorkflowError) return null; throw error; });
  if (!managed) return null;
  const { rows: [move] } = await db.query<Omit<MoveRecord, "left_out" | "students" | "unchanged" | "moved" | "no_undo"> & { to_semester: number | null }>(`SELECT mv.id,mv.section_id AS section,$4::text AS name,f.name AS "from",t.name AS "to",
      to_char(mv.last_day,'YYYY-MM-DD') AS last_day,to_char(mv.first_day,'YYYY-MM-DD') AS first_day,mv.moved_at,u.name AS by,mv.to_semester,
      (SELECT count(*)::int FROM offering o WHERE o.institution_id=mv.institution_id AND o.section_id=mv.section_id AND o.term_id=mv.to_term_id AND o.retired_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='faculty' AND r.ended_at IS NULL)) AS without_teacher
    FROM semester_move mv JOIN academic_term f ON (f.institution_id,f.id)=(mv.institution_id,mv.from_term_id) JOIN academic_term t ON (t.institution_id,t.id)=(mv.institution_id,mv.to_term_id)
    JOIN "user" u ON u.id=mv.moved_by WHERE mv.institution_id=$1 AND mv.section_id=$2 AND mv.to_term_id=$3 AND mv.undone_at IS NULL`, [scope.institution, section, managed.term, managed.name]);
  if (!move) return null;
  const [{ rows }, reasons] = await Promise.all([db.query<{ id: string; name: string; usn: string | null; outcome: string; reason: LeaveReason; note: string | null; semester: number | null }>(`
      SELECT x.student_id AS id,${studentName("$1", "x.student_id")} AS name,p.usn,x.outcome,x.reason,x.note,p.semester FROM semester_move_student x JOIN "user" u ON u.id=x.student_id
      LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(x.institution_id,x.student_id) WHERE x.institution_id=$1 AND x.move_id=$2 ORDER BY p.usn NULLS LAST,name`,
    [scope.institution, move.id]), whyNoUndo(db, scope.institution, move.id)]);
  const { to_semester, ...head } = move;
  const students = rows.filter(r => r.outcome === "moved");
  return { ...head, moved: students.length, students: students.map(({ id, name, usn }) => ({ id, name, usn })),
    unchanged: to_semester === null ? [] : students.filter(s => s.semester !== to_semester).map(({ id, name, semester }) => ({ id, name, semester })),
    left_out: rows.filter(r => r.outcome === "left_out").map(({ id, name, usn, reason, note }) => ({ id, name, usn, reason, note })),
    no_undo: reasons.length ? `The new semester already has ${list(reasons)}, so the move can’t be undone.` : null };
}

const moveId = z.object({ move: z.uuid() });
async function lockMove(client: PoolClient, scope: Scope, id: string) {
  await manager(client, scope, true);
  await lockSchedule(client, scope.institution);
  const { rows: [move] } = await client.query<{ id: string; section_id: string; from_term_id: string; to_term_id: string; from_semester: number | null; to_semester: number | null;
    retired: string[]; cancelled: string[] }>("SELECT * FROM semester_move WHERE institution_id=$1 AND id=$2 AND undone_at IS NULL FOR UPDATE", [scope.institution, id]);
  if (!move) throw new WorkflowError("This move was already undone. Open the page again.");
  const section = await movableSection(client, scope, move.section_id, true);
  if (section.term !== move.to_term_id) throw new WorkflowError(`${section.name} has moved on again since. Only its latest move can be changed.`);
  await lockSectionRoster(client, scope.institution, section.id);
  return { move, section };
}

/** Puts the class back in the old term, as long as nothing was recorded in the new one: the new subjects and class lists go, the old classes
 * the move cancelled come back where their time is still free, retired subjects and the semester on profiles return to what they were. */
export async function undoMove(scope: Scope, raw: unknown) {
  const { move: id } = moveId.parse(raw);
  return transaction(async client => {
    const { move, section } = await lockMove(client, scope, id);
    const institution = scope.institution;
    const reasons = await whyNoUndo(client, institution, id);
    if (reasons.length) throw new WorkflowError(`The new semester already has ${list(reasons)}, so the move can’t be undone.`);
    try { await client.query("SELECT semester_move_remove($1,$2)", [institution, id]); }
    catch (error) {
      if ((error as { code?: string }).code === "23503") throw new WorkflowError("Work was just recorded on the new subjects, so the move can’t be undone.");
      throw error;
    }
    await client.query("UPDATE semester_move SET undone_at=clock_timestamp(),undone_by=$3 WHERE institution_id=$1 AND id=$2", [institution, id, scope.account]);
    if (move.from_semester !== null) {
      const { rows } = await client.query<{ id: string }>("SELECT student_id AS id FROM semester_move_student WHERE institution_id=$1 AND move_id=$2 AND semester_after IS NOT NULL", [institution, id]);
      await changeSemester(client, scope, rows.map(r => r.id), move.to_semester!, move.from_semester, "The class’s move to the next semester was undone");
    }
    await client.query("UPDATE offering SET retired_at=NULL,retired_by=NULL WHERE institution_id=$1 AND id=ANY($2::uuid[])", [institution, move.retired]);
    // Series by series, so one time that is taken now does not keep the others away.
    const { rows: series } = await client.query<{ ids: string[] }>(`SELECT array_agg(id) AS ids FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[]) AND state='cancelled'
      AND change_reason='After the term end' AND lower(slot)>clock_timestamp() GROUP BY series_id ORDER BY series_id`, [institution, move.cancelled]);
    let restored = 0, taken = 0;
    for (const { ids } of series) {
      await client.query("SAVEPOINT bring_back");
      try {
        const { rows } = await client.query<{ id: string; revision: number }>(`UPDATE class_session SET state='published',change_reason=NULL,revision=revision+1
          WHERE institution_id=$1 AND id=ANY($2::uuid[]) RETURNING id,revision`, [institution, ids]);
        for (const row of rows) await audit(client, scope, row.id, "class.timetable_restored", row.revision);
        restored += rows.length;
      } catch (error) {
        if ((error as { code?: string }).code !== "23P01") throw error;
        await client.query("ROLLBACK TO SAVEPOINT bring_back");
        taken += ids.length;
      }
    }
    await audit(client, scope, id, "semester.move_undone");
    return { section: section.name, restored, taken };
  });
}

const placeInput = z.discriminatedUnion("outcome", [
  z.object({ move: z.uuid(), student: z.string().min(1).max(128), outcome: z.literal("moved") }),
  z.object({ move: z.uuid(), student: z.string().min(1).max(128), outcome: z.literal("left_out"), reason: z.enum(["left", "detained", "other"], "Choose why."),
    note: z.string().trim().max(200).optional() }),
]);
/** Corrects one student after the move: brings along someone who was left out, or takes someone back out with a reason. */
export async function placeStudent(scope: Scope, raw: unknown) {
  const input = placeInput.parse(raw);
  if (input.outcome === "left_out" && input.reason === "other" && !input.note) throw new WorkflowError("Write the reason.");
  return transaction(async client => {
    const { move, section } = await lockMove(client, scope, input.move);
    const institution = scope.institution;
    const { rows: [row] } = await client.query<{ outcome: string; semester_before: number | null; semester_after: number | null }>(
      "SELECT outcome,semester_before,semester_after FROM semester_move_student WHERE institution_id=$1 AND move_id=$2 AND student_id=$3 FOR UPDATE", [institution, move.id, input.student]);
    if (!row) throw new WorkflowError("This student was not in the class when it moved.");
    if (row.outcome === input.outcome) throw new WorkflowError("This was already changed. Open the page again.");
    let after: number | null = null;
    if (input.outcome === "moved") {
      const { rowCount: here } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL AND ${notSuspendedSql("$1", "$2")} FOR SHARE`,
        [institution, input.student]);
      if (!here) throw new WorkflowError("This student is not a current student here. Approve them again first.");
      await client.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT o.institution_id,o.id,$4,'student' FROM offering o
          JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) AND c.retired_at IS NULL
        WHERE o.institution_id=$1 AND o.section_id=$2 AND o.term_id=$3 AND o.retired_at IS NULL
        ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL`, [institution, section.id, move.to_term_id, input.student]);
      if (move.from_semester !== null && (await changeSemester(client, scope, [input.student], move.from_semester, move.to_semester!, `Moved to ${section.term_name}`)).size) after = move.to_semester;
    } else {
      await client.query(`UPDATE roster r SET ended_at=clock_timestamp() FROM offering o WHERE r.institution_id=$1 AND r.account_id=$4 AND r.role='student' AND r.ended_at IS NULL
        AND (o.institution_id,o.id)=(r.institution_id,r.offering_id) AND o.section_id=$2 AND o.term_id=$3`, [institution, section.id, move.to_term_id, input.student]);
      if (row.semester_after !== null) await changeSemester(client, scope, [input.student], row.semester_after, move.from_semester!, `Taken out of ${section.term_name}`);
    }
    await client.query(`UPDATE semester_move_student SET outcome=$4,reason=$5,note=$6,semester_after=$7,changed_by=$8,changed_at=clock_timestamp()
      WHERE institution_id=$1 AND move_id=$2 AND student_id=$3`, [institution, move.id, input.student, input.outcome, input.outcome === "left_out" ? input.reason : null,
      input.outcome === "left_out" ? input.note || null : null, after, scope.account]);
    await audit(client, scope, move.id, input.outcome === "moved" ? "semester.student_moved" : "semester.student_left_out", undefined, input.student);
    return section.name;
  });
}
