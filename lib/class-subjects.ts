import type { PoolClient } from "pg";
import { z } from "zod";
import { db, transaction } from "./db";
import { audit, WorkflowError } from "./assignments";
import type { Scope } from "./scope";
import { lockSchedule } from "./academic-day";
import { onlyFor, stale } from "./workflow-error";

// ---------------------------------------------------------------------------------------------------------------------
// Class subjects. The office (admin) or the head of the department sets up the real subjects of one class (section):
// each subject is a course of the department plus an offering for that section in its newest term, with one or more of the
// section's teachers. Every approved student of the section is on every current subject (roster sync). A subject that is
// no longer taught is retired, never deleted: its classes, attendance and marks stay readable.
// ---------------------------------------------------------------------------------------------------------------------
const unavailable = stale;
type Query = Pick<PoolClient, "query">;

/** SQL: the newest term a section has an offering in, by when the term was added (term ids are random UUIDs). */
export const newestTerm = (institution: string, section: string) => `(SELECT nto.term_id FROM offering nto
  JOIN academic_term ntt ON (ntt.institution_id,ntt.id)=(nto.institution_id,nto.term_id)
  WHERE nto.institution_id=${institution} AND nto.section_id=${section} ORDER BY ntt.created_at DESC,ntt.id DESC LIMIT 1)`;

/** Serialises roster changes of one section, so a subject added while a student is approved reaches that student. */
export async function lockSectionRoster(client: Query, institution: string, section: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`section-roster:${institution}:${section}`]);
}

/**
 * Puts every approved student of the section on every current subject of its newest term. Approved means a current student
 * membership and either an unrevoked admission to that section and term or a current roster in another of its subjects.
 * A roster that was ended (a student removed from one subject) is left ended. Idempotent; runs inside the caller's transaction.
 */
export async function syncSectionRoster(client: Query, institution: string, section: string) {
  await lockSectionRoster(client, institution, section);
  const { rowCount } = await client.query(`WITH current AS (
      SELECT o.institution_id,o.id,o.term_id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
      WHERE o.institution_id=$1 AND o.section_id=$2 AND o.term_id=${newestTerm("$1", "$2")} AND o.retired_at IS NULL AND c.retired_at IS NULL),
    approved AS (
      SELECT u.id AS account_id FROM student_admission a JOIN "user" u ON lower(u.email)=a.email
      WHERE a.institution_id=$1 AND a.section_id=$2 AND a.revoked_at IS NULL AND a.term_id=${newestTerm("$1", "$2")}
      UNION
      SELECT r.account_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      WHERE r.institution_id=$1 AND o.section_id=$2 AND o.term_id=${newestTerm("$1", "$2")} AND r.role='student' AND r.ended_at IS NULL)
    INSERT INTO roster (institution_id,offering_id,account_id,role)
    SELECT cur.institution_id,cur.id,ap.account_id,'student' FROM current cur CROSS JOIN approved ap
      JOIN membership m ON m.institution_id=$1 AND m.account_id=ap.account_id AND m.role='student' AND m.ended_at IS NULL
    ON CONFLICT (institution_id,offering_id,account_id,role) DO NOTHING`, [institution, section]);
  return rowCount ?? 0;
}

/** SQL: every current teacher of the college who can be put on a section's subjects. "own" marks those who already belong to the
 * section (approved for it on a staff join request, teaching one of its offerings, or its mentor), so they list first; a teacher
 * of another class can be added too (8 Dec: a teacher approved for EEE A who also teaches EEE C had no way onto EEE C). */
const sectionTeachers = (institution: string, section: string) => `SELECT u.id,u.name,(
    EXISTS (SELECT 1 FROM staff_join_request q WHERE q.institution_id=m.institution_id AND q.account_id=m.account_id AND q.role='faculty'
      AND q.state='approved' AND ${section}=ANY(q.sections))
    OR EXISTS (SELECT 1 FROM roster tr JOIN offering tro ON (tro.institution_id,tro.id)=(tr.institution_id,tr.offering_id)
      WHERE tr.institution_id=m.institution_id AND tr.account_id=m.account_id AND tr.role='faculty' AND tr.ended_at IS NULL AND tro.section_id=${section})
    OR EXISTS (SELECT 1 FROM section_mentor sm WHERE sm.institution_id=m.institution_id AND sm.account_id=m.account_id AND sm.section_id=${section}
      AND sm.ended_at IS NULL)) AS own
  FROM membership m JOIN "user" u ON u.id=m.account_id
  WHERE m.institution_id=${institution} AND m.role='faculty' AND m.ended_at IS NULL`;

type Manager = { department: string | null };
/** The caller's current office or HOD membership (locked for writes); an HOD manages only their own department. */
export async function manager(client: Query, scope: Scope, lock: boolean): Promise<Manager> {
  if (scope.role !== "admin" && scope.role !== "hod") throw onlyFor("admin", "hod");
  const { rows: [me] } = await client.query<{ department_id: string | null }>(`SELECT department_id FROM membership
    WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL${lock ? " FOR SHARE" : ""}`, [scope.institution, scope.account, scope.role]);
  if (!me) throw unavailable();
  return { department: me.department_id };
}

export type ManagedSection = { id: string; name: string; term: string; term_name: string; department: string | null };
/** A section the caller manages, with its newest term and the department its subjects belong to. */
export async function managedSection(client: Query, scope: Scope, section: string, lock: boolean): Promise<ManagedSection> {
  const me = await manager(client, scope, lock);
  const { rows: [s] } = await client.query<ManagedSection>(`SELECT s.id,s.name,t.id AS term,t.name AS term_name,
      coalesce($3::uuid,(SELECT c.department_id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        WHERE o.institution_id=s.institution_id AND o.section_id=s.id AND o.term_id=t.id
        GROUP BY c.department_id ORDER BY count(*) DESC,c.department_id LIMIT 1)) AS department
    FROM section s JOIN academic_term t ON (t.institution_id,t.id)=(s.institution_id,${newestTerm("$1", "s.id")})
    WHERE s.institution_id=$1 AND s.id=$2 AND s.retired_at IS NULL
      AND ($3::uuid IS NULL OR EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        WHERE o.institution_id=$1 AND o.section_id=s.id AND c.department_id=$3))`, [scope.institution, section, me.department]);
  if (!s) throw unavailable();
  return s;
}

/** An offering of a section the caller manages, in their department when they are an HOD. */
async function managedOffering(client: Query, scope: Scope, offering: string, lock: boolean) {
  const { rows: [o] } = await client.query<{ section_id: string; course_id: string; department_id: string; retired: boolean; term_id: string }>(`SELECT o.section_id,
      o.course_id,c.department_id,o.retired_at IS NOT NULL AS retired,o.term_id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE o.institution_id=$1 AND o.id=$2${lock ? " FOR UPDATE OF o" : ""}`, [scope.institution, offering]);
  if (!o) throw unavailable();
  const section = await managedSection(client, scope, o.section_id, lock);
  if (scope.role === "hod" && o.department_id !== section.department) throw unavailable();
  return { ...o, section };
}

export type ClassSummary = { id: string; name: string; term: string; subjects: number; teachers: number; students: number };
/** Classes the caller manages, with counts for their newest term. */
export async function managedClasses(scope: Scope): Promise<ClassSummary[]> {
  if (scope.role !== "admin" && scope.role !== "hod") return [];
  const me = await manager(db, scope, false).catch(() => null);
  if (!me) return [];
  return (await db.query<ClassSummary>(`SELECT s.id,s.name,t.name AS term,
      count(o.id) FILTER (WHERE o.retired_at IS NULL AND ($2::uuid IS NULL OR c.department_id=$2))::int AS subjects,
      (SELECT count(DISTINCT r.account_id) FROM roster r JOIN offering ro ON (ro.institution_id,ro.id)=(r.institution_id,r.offering_id)
        WHERE r.institution_id=s.institution_id AND ro.section_id=s.id AND ro.term_id=t.id AND ro.retired_at IS NULL AND r.role='faculty'
          AND r.ended_at IS NULL)::int AS teachers,
      (SELECT count(DISTINCT r.account_id) FROM roster r JOIN offering ro ON (ro.institution_id,ro.id)=(r.institution_id,r.offering_id)
        WHERE r.institution_id=s.institution_id AND ro.section_id=s.id AND ro.term_id=t.id AND r.role='student' AND r.ended_at IS NULL)::int AS students
    FROM section s JOIN academic_term t ON (t.institution_id,t.id)=(s.institution_id,${newestTerm("$1", "s.id")})
    JOIN offering o ON (o.institution_id,o.section_id,o.term_id)=(s.institution_id,s.id,t.id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE s.institution_id=$1 AND s.retired_at IS NULL
      AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM offering x JOIN course xc ON (xc.institution_id,xc.id)=(x.institution_id,x.course_id)
        WHERE x.institution_id=$1 AND x.section_id=s.id AND xc.department_id=$2))
    GROUP BY s.institution_id,s.id,s.name,t.id,t.name ORDER BY s.name`, [scope.institution, me.department])).rows;
}

export type Subject = { id: string; name: string; code: string | null; retired: boolean; shared: number; students: number;
  teachers: { id: string; name: string }[] };
export type ClassSubjects = { section: ManagedSection; department: string | null; subjects: Subject[]; teachers: { id: string; name: string; own: boolean }[];
  /** After a move to the next semester (lib/semester-move.ts): the term the class came from, its subjects, and the new semester's first day. */
  earlier: Subject[]; earlier_term: string | null; first_day: string | null; started: boolean };
/** One class's subjects in its newest term (an HOD sees their department's), and the teachers who can be assigned. The subjects of the term it
 * was moved from are listed apart: their marks and exams go on, so who teaches them can still change. */
export async function classSubjects(scope: Scope, section: string): Promise<ClassSubjects | null> {
  if (!z.uuid().safeParse(section).success) return null;
  const managed = await managedSection(db, scope, section, false).catch(error => { if (error instanceof WorkflowError) return null; throw error; });
  if (!managed) return null;
  const { rows: [move] } = await db.query<{ from_term: string; name: string; first_day: string; started: boolean }>(`SELECT mv.from_term_id AS from_term,t.name,
      to_char(mv.first_day,'YYYY-MM-DD') AS first_day,mv.first_day<=(now() AT TIME ZONE i.timezone)::date AS started
    FROM semester_move mv JOIN institution i ON i.id=mv.institution_id JOIN academic_term t ON (t.institution_id,t.id)=(mv.institution_id,mv.from_term_id)
    WHERE mv.institution_id=$1 AND mv.section_id=$2 AND mv.to_term_id=$3 AND mv.undone_at IS NULL`, [scope.institution, section, managed.term]);
  const [subjects, teachers, department] = await Promise.all([
    db.query<Subject & { term_id: string }>(`SELECT o.term_id, o.id,c.name,c.code,o.retired_at IS NOT NULL AS retired,
        (SELECT count(*)::int FROM offering x WHERE x.institution_id=o.institution_id AND x.course_id=c.id AND x.id<>o.id) AS shared,
        (SELECT count(*)::int FROM roster r JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL
          WHERE r.institution_id=o.institution_id AND r.offering_id=o.id AND r.role='student' AND r.ended_at IS NULL) AS students,
        coalesce((SELECT json_agg(json_build_object('id',u.id,'name',u.name) ORDER BY u.name) FROM roster r JOIN "user" u ON u.id=r.account_id
          JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='faculty' AND m.ended_at IS NULL
          WHERE r.institution_id=o.institution_id AND r.offering_id=o.id AND r.role='faculty' AND r.ended_at IS NULL),'[]') AS teachers
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE o.institution_id=$1 AND o.section_id=$2 AND o.term_id=ANY($3::uuid[]) AND ($4::text<>'hod' OR c.department_id=$5)
      ORDER BY (o.retired_at IS NOT NULL),c.name,o.id`, [scope.institution, section, [managed.term, ...(move ? [move.from_term] : [])], scope.role, managed.department]),
    db.query<{ id: string; name: string; own: boolean }>(`SELECT id,name,own FROM (${sectionTeachers("$1", "$2")}) t ORDER BY own DESC,name,id`, [scope.institution, section]),
    db.query<{ name: string }>("SELECT name FROM department WHERE institution_id=$1 AND id=$2", [scope.institution, managed.department]),
  ]);
  return { section: managed, department: department.rows[0]?.name ?? null, subjects: subjects.rows.filter(o => o.term_id === managed.term),
    earlier: subjects.rows.filter(o => o.term_id !== managed.term), earlier_term: move?.name ?? null, first_day: move?.first_day ?? null, started: move?.started ?? true,
    teachers: teachers.rows };
}

const account = z.string().min(1).max(128);
export const optionalCode = z.preprocess(v => typeof v === "string" && v.trim() === "" ? undefined : v,
  z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ./-]{0,15}$/, "Use up to 16 letters, digits, spaces, dots, slashes or dashes for the code.").optional());
export const subjectName = z.string().trim().min(2, "Enter the subject name.").max(120);
const addInput = z.object({ section: z.uuid(), name: subjectName, code: optionalCode, teachers: z.array(account).max(12).default([]) });
const teachersInput = z.object({ offering: z.uuid(), teachers: z.array(account).max(12).default([]) });
const renameInput = z.object({ offering: z.uuid(), name: subjectName, code: optionalCode });
const retireInput = z.object({ offering: z.uuid(), action: z.enum(["retired", "restored"]) });

/** Makes exactly these teachers (from the section's teachers) the current teachers of the offering. */
export async function setTeachers(client: Query, institution: string, section: string, offering: string, chosen: string[]) {
  const teachers = [...new Set(chosen)];
  if (teachers.length) {
    const { rows: [{ n }] } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sectionTeachers("$1", "$2")}) p WHERE p.id=ANY($3::text[])`,
      [institution, section, teachers]);
    if (n !== teachers.length) throw new WorkflowError("Choose teachers from this college’s teacher list.");
  }
  await client.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,x,'faculty' FROM unnest($3::text[]) x
    ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL WHERE roster.ended_at IS NOT NULL`, [institution, offering, teachers]);
  await client.query(`UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND offering_id=$2 AND role='faculty' AND ended_at IS NULL
    AND NOT (account_id=ANY($3::text[]))`, [institution, offering, teachers]);
}

/** The department's course with this name, made when it is new. A missing code is filled in; a different one is left as it is. */
export async function courseFor(client: Query, scope: Scope, department: string, input: { name: string; code?: string }) {
  const { rows: [existing] } = await client.query<{ id: string; retired: boolean }>(`SELECT id,retired_at IS NOT NULL AS retired FROM course
    WHERE institution_id=$1 AND department_id=$2 AND lower(name)=lower($3) ORDER BY retired_at NULLS FIRST,id LIMIT 1 FOR UPDATE`,
  [scope.institution, department, input.name]);
  if (existing?.retired) throw new WorkflowError("A retired course has this name. Ask the office to restore it in College setup, or use another name.");
  if (existing) {
    if (input.code) await client.query("UPDATE course SET code=$3 WHERE institution_id=$1 AND id=$2 AND code IS NULL", [scope.institution, existing.id, input.code]);
    return { course: existing.id, created: false };
  }
  const { rows: [added] } = await client.query<{ id: string }>("INSERT INTO course (institution_id,department_id,name,code) VALUES ($1,$2,$3,$4) RETURNING id",
    [scope.institution, department, input.name, input.code ?? null]);
  await audit(client as PoolClient, scope, added.id, "academic.course");
  return { course: added.id, created: true };
}

/** Adds a real subject to a class: a course in the class's department (reused when the name exists) and an offering for the
 * newest term, with its teachers; then every approved student of the class is put on it. */
export function addSubject(scope: Scope, raw: unknown) {
  const input = addInput.parse(raw);
  return transaction(async client => {
    const section = await managedSection(client, scope, input.section, true);
    const { rowCount: on } = await client.query("SELECT 1 FROM department WHERE institution_id=$1 AND id=$2 AND active", [scope.institution, section.department]);
    if (!section.department || !on) throw new WorkflowError("This class’s department is not switched on. Ask the college office.");
    const { course } = await courseFor(client, scope, section.department, input);
    const { rows: [offering] } = await client.query<{ id: string }>(`INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,course_id,section_id,term_id) DO NOTHING RETURNING id`, [scope.institution, course, section.id, section.term]);
    if (!offering) throw new WorkflowError(`${section.name} already has this subject. If it is retired, restore it from the list.`);
    await setTeachers(client, scope.institution, section.id, offering.id, input.teachers);
    const students = await syncSectionRoster(client, scope.institution, section.id);
    await audit(client, scope, offering.id, "class.subject_added");
    return { offering: offering.id, students };
  });
}

/**
 * Coming classes still in the name of someone who no longer teaches the subject: nobody could take their attendance. With one
 * teacher chosen they pass to that teacher, series by series; a series that clashes with the teacher's other classes stays, and so do
 * all of them when several teachers are chosen (only a person knows who takes which). Classes under an active cover and classes
 * waiting for a teacher who has not joined (lib/timetable-upload.ts handOverClasses) are left as they are.
 *
 * A class that has started but has no attendance yet passes on the same way (N3), one by one: only a current teacher of the subject may
 * record it, as with corrections of a held class (lib/corrections.ts decidesCorrection), so it would be left to nobody. That covers the
 * running class and those still in the teacher's attendance queue (today and six days before). Recorded classes keep who held them.
 */
async function passOnClasses(client: PoolClient, scope: Scope, offering: string, chosen: string[]) {
  const { rows: series } = await client.query<{ started: boolean; ids: string[] }>(`SELECT lower(s.slot)<=clock_timestamp() AS started,array_agg(s.id) AS ids
    FROM class_session s JOIN institution i ON i.id=s.institution_id
    WHERE s.institution_id=$1 AND s.offering_id=$2 AND s.state IN ('draft','published') AND s.teacher_pending IS NULL
      AND (lower(s.slot)>clock_timestamp() OR (s.state='published'
        AND upper(s.slot)>=((clock_timestamp() AT TIME ZONE i.timezone)::date-6)::timestamp AT TIME ZONE i.timezone))
      AND NOT (s.faculty_id=ANY($3::text[])) AND NOT EXISTS (SELECT 1 FROM class_substitution cs JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id)
        AND cl.state='approved' WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.ended_at IS NULL)
    GROUP BY s.series_id,lower(s.slot)<=clock_timestamp(),CASE WHEN lower(s.slot)<=clock_timestamp() THEN s.id END
    ORDER BY s.series_id,min(lower(s.slot))`, [scope.institution, offering, chosen]);
  let moved = 0, started = series.filter(s => s.started).length, left = series.reduce((n, s) => n + s.ids.length, 0);
  if (chosen.length === 1) for (const { ids, started: begun } of series) {
    await client.query("SAVEPOINT pass_on");
    try {
      const { rows } = await client.query<{ id: string; revision: number }>(`UPDATE class_session SET faculty_id=$3,revision=revision+1
        WHERE institution_id=$1 AND id=ANY($2::uuid[]) AND state IN ('draft','published') RETURNING id,revision`, [scope.institution, ids, chosen[0]]);
      for (const row of rows) await audit(client, scope, row.id, "class.teacher_handed_over", row.revision);
      moved += rows.length;
      left -= ids.length;   // one whose attendance was saved a moment ago keeps its teacher and needs nobody
      if (begun) started--;
    } catch (error) {
      if ((error as { code?: string }).code !== "23P01") throw error;
      await client.query("ROLLBACK TO SAVEPOINT pass_on");
    }
  }
  // `started`: classes left behind that have begun, whose attendance nobody can record until the subject has one teacher.
  return { moved, left, ...(started ? { started } : {}) };
}

/** Sets who teaches a subject: chosen teachers become current teachers; the others' teaching access ends (history stays) and
 * their coming and unrecorded classes pass on (passOnClasses). Returns how many changed teacher and how many still need one. */
export function setSubjectTeachers(scope: Scope, raw: unknown) {
  const input = teachersInput.parse(raw);
  return transaction(async client => {
    await lockSchedule(client, scope.institution);  // before the subject's own lock, in the order the timetable takes them
    const o = await managedOffering(client, scope, input.offering, true);
    if (o.retired) throw new WorkflowError("Restore this subject before changing its teachers.");
    await setTeachers(client, scope.institution, o.section_id, input.offering, input.teachers);
    const classes = await passOnClasses(client, scope, input.offering, [...new Set(input.teachers)]);
    await audit(client, scope, input.offering, "class.subject_teachers_set");
    return classes;
  });
}

/** Corrects a subject's name or code. The course is renamed everywhere it is taught; the old name is kept in the catalog history. */
export function renameSubject(scope: Scope, raw: unknown) {
  const input = renameInput.parse(raw);
  return transaction(async client => {
    const o = await managedOffering(client, scope, input.offering, true);
    const { rows: [old] } = await client.query<{ name: string; code: string | null }>("SELECT name,code FROM course WHERE institution_id=$1 AND id=$2 FOR UPDATE",
      [scope.institution, o.course_id]);
    const code = input.code ?? null;
    if (old.name === input.name && old.code === code) throw new WorkflowError("No change was made. Check the current name.");
    if (old.name !== input.name) {
      await client.query("UPDATE course SET name=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, o.course_id, input.name]);
      await client.query(`INSERT INTO catalog_name_change (institution_id,entity,entity_id,old_name,new_name,reason,changed_by)
        VALUES ($1,'course',$2,$3,$4,'Renamed on the class subjects page',$5)`, [scope.institution, o.course_id, old.name, input.name, scope.account]);
    }
    await client.query("UPDATE course SET code=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, o.course_id, code]);
    await audit(client, scope, o.course_id, "academic.course_renamed");
  });
}

/** Retires a subject of one class (it leaves the subject list and the attendance picker; its records stay readable) or restores it. */
export function retireSubject(scope: Scope, raw: unknown) {
  const input = retireInput.parse(raw);
  return transaction(async client => {
    const o = await managedOffering(client, scope, input.offering, true);
    if (o.retired === (input.action === "retired")) throw new WorkflowError(input.action === "retired" ? "This subject is already retired." : "This subject is not retired.");
    if (input.action === "restored" && o.term_id !== o.section.term) throw new WorkflowError("Only subjects of the current term can be restored.");
    await client.query(`UPDATE offering SET retired_at=${input.action === "retired" ? "clock_timestamp(),retired_by=$3" : "NULL,retired_by=NULL"}
      WHERE institution_id=$1 AND id=$2`, input.action === "retired" ? [scope.institution, input.offering, scope.account] : [scope.institution, input.offering]);
    if (input.action === "restored") await syncSectionRoster(client, scope.institution, o.section_id);
    await audit(client, scope, input.offering, `class.subject_${input.action}`);
  });
}

export type SubjectChoice = { id: string; subject: string; section: string; section_id: string };
/** For the office's staff approvals: current subjects of the classes that waiting teacher requests name. */
export async function pendingSubjectChoices(scope: Scope): Promise<SubjectChoice[]> {
  if (scope.role !== "admin") return [];
  return (await db.query<SubjectChoice>(`SELECT o.id,c.name AS subject,s.name AS section,s.id AS section_id FROM offering o
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) AND c.retired_at IS NULL
      JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
      JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE o.institution_id=$1 AND o.retired_at IS NULL AND o.term_id=${newestTerm("$1", "o.section_id")}
      AND o.section_id IN (SELECT unnest(q.sections) FROM staff_join_request q WHERE q.institution_id=$1 AND q.state='pending' AND q.role='faculty')
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY s.name,c.name,o.id`, [scope.institution, scope.account])).rows;
}
