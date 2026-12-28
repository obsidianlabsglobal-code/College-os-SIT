import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { cieCourses, type CiePlan } from "./cie";
import { coursePlan, courseResources, type Plan, type Resource } from "./course-delivery";
import { db, transaction } from "./db";
import { departmentMarks, teacherGrid } from "./internal-marks";
import { type Attainment, courseOutcomes, offeringAttainment, programmeAttainment } from "./outcomes";
import type { Scope } from "./scope";
import { phaseOrder, semesterJoin, type SemesterPhase } from "./semester-dates";

// Course file (batch Q): one read-only page per offering that gathers the records already kept elsewhere: lesson plan and its
// delivery log, course materials, course outcomes with their attainment, the approved CIE plan, internal marks and lab
// experiments. Readable by the offering's current teachers and the head of its department; the head adds dated sign-off notes.

// $1 institution, $2 account, $3 role: current teacher of the offering, or current head of its course's department.
const reader = (offering: string) => `EXISTS (SELECT 1 FROM offering ro JOIN course rc ON (rc.institution_id,rc.id)=(ro.institution_id,ro.course_id)
  JOIN membership me ON me.institution_id=ro.institution_id AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL
  WHERE ro.institution_id=$1 AND ro.id=${offering} AND (
    ($3='faculty' AND EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(ro.institution_id,ro.id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL))
    OR ($3='hod' AND me.department_id=rc.department_id)))`;

export type Signoff = { id: string; note: string; by: string; at: Date };
export type DeliveredClass = { start: Date; topic: string | null; summary: string };
export type MarksSummary = { name: string; max_marks: number; weight: number | null; published: boolean; entered: number; average: number | null };
export type CourseFile = {
  course: { offering_id: string; course: string; code: string | null; credits: number | null; section: string; term: string; department: string; teachers: string[] };
  plan: Plan; delivered: DeliveredClass[]; resources: Resource[];
  outcomes: { code: string; statement: string; mapping: { code: string; level: number }[] }[];
  attainment: Attainment[]; programme: { code: string; level: number }[];
  cie: CiePlan | null; marks: MarksSummary[]; experiments: { number: number; title: string; marked: number }[];
  signoffs: Signoff[]; can_sign: boolean;
};

export async function canReadCourseFile(scope: Scope, offering: string) {
  if (!z.uuid().safeParse(offering).success) return false;
  return (await db.query<{ ok: boolean }>(`SELECT ${reader("$4")} AS ok`, [scope.institution, scope.account, scope.role, offering])).rows[0].ok;
}

/** The whole course file, or null when the reader may not see it. */
export async function courseFile(scope: Scope, offering: string): Promise<CourseFile | null> {
  if (!(await canReadCourseFile(scope, offering))) return null;
  const args = [scope.institution, offering];
  const [{ rows: [course] }, plan, { rows: delivered }, resources, outcomes, attainment, programme, cie, { rows: experiments }, { rows: signoffs }] = await Promise.all([
    db.query<CourseFile["course"] & { course_id: string }>(`SELECT o.id AS offering_id,c.id AS course_id,c.name AS course,c.code,c.credits::float8 AS credits,s.name AS section,
        t.name AS term,d.name AS department,
        coalesce((SELECT array_agg(u.name ORDER BY u.name) FROM roster r JOIN "user" u ON u.id=r.account_id
          WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='faculty' AND r.ended_at IS NULL),'{}') AS teachers
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
      WHERE o.institution_id=$1 AND o.id=$2`, args),
    coursePlan(scope, offering),
    db.query<DeliveredClass>(`SELECT lower(s.slot) AS start,i.topic,d.summary FROM class_session s
      JOIN class_delivery d ON (d.institution_id,d.session_id)=(s.institution_id,s.id)
      LEFT JOIN course_plan_item i ON (i.institution_id,i.id)=(d.institution_id,d.plan_item_id)
      WHERE s.institution_id=$1 AND s.offering_id=$2 ORDER BY lower(s.slot)`, args),
    courseResources(scope, offering), courseOutcomes(scope), offeringAttainment(scope, offering), programmeAttainment(scope, offering), cieCourses(scope),
    db.query<CourseFile["experiments"][number]>(`SELECT e.number,e.title,(SELECT count(*)::int FROM lab_experiment_mark m
        WHERE (m.institution_id,m.experiment_id)=(e.institution_id,e.id)) AS marked FROM lab_experiment e WHERE e.institution_id=$1 AND e.offering_id=$2 ORDER BY e.number`, args),
    db.query<Signoff>(`SELECT f.id,f.note,u.name AS by,f.signed_at AS at FROM course_file_signoff f JOIN "user" u ON u.id=f.signed_by
      WHERE f.institution_id=$1 AND f.offering_id=$2 ORDER BY f.signed_at DESC`, args),
  ]);
  const { course_id, ...header } = course;
  return { course: header, plan: plan!, delivered, resources,
    outcomes: outcomes.filter(o => o.course_id === course_id && o.state === "approved").map(o => ({ code: o.code, statement: o.statement, mapping: o.mapping })),
    attainment: attainment ?? [], programme: programme ?? [], cie: cie.find(c => c.offering_id === offering)?.approved ?? null,
    marks: await marksSummary(scope, offering), experiments, signoffs, can_sign: scope.role === "hod" };
}

// Teachers see every assessment with draft counts; the head sees published ones only, as on the internal marks page.
async function marksSummary(scope: Scope, offering: string): Promise<MarksSummary[]> {
  if (scope.role === "hod") return ((await departmentMarks(scope)).find(c => c.offering_id === offering)?.assessments ?? [])
    .map(a => ({ name: a.name, max_marks: a.max_marks, weight: a.weight, published: true, entered: a.entered, average: a.average }));
  const grid = await teacherGrid(scope, offering);
  return (grid?.assessments ?? []).map(a => {
    const entries = grid!.students.flatMap(s => s.entries[a.id] ? [s.entries[a.id]] : []);
    const scored = entries.filter(e => !e.absent).map(e => e.marks!);
    return { name: a.name, max_marks: a.max_marks, weight: a.weight, published: !!a.published_at, entered: entries.length,
      average: scored.length ? Math.round(10 * scored.reduce((x, y) => x + y, 0) / scored.length) / 10 : null };
  });
}

/** The head of the offering's department adds a dated sign-off note. Notes are kept as history and never edited. */
export function signCourseFile(scope: Scope, raw: unknown) {
  const input = z.object({ offering: z.uuid(), note: z.string().trim().min(1, "Write a short sign-off note.").max(1000) }).parse(raw);
  if (scope.role !== "hod") throw new WorkflowError("This action is unavailable.");
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM membership me JOIN course c ON c.institution_id=me.institution_id AND c.department_id=me.department_id
      JOIN offering o ON (o.institution_id,o.course_id)=(c.institution_id,c.id)
      WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role='hod' AND me.ended_at IS NULL AND o.id=$3 FOR SHARE OF me`,
    [scope.institution, scope.account, input.offering]);
    if (!rowCount) throw new WorkflowError("This action is unavailable.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO course_file_signoff (institution_id,offering_id,note,signed_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [scope.institution, input.offering, input.note, scope.account]);
    await audit(client, scope, row.id, "course_file.signed_off");
    return row.id;
  });
}

/** Offerings whose course file the reader may open: those they teach now, or every offering of the department they head. */
export async function courseFileOfferings(scope: Scope) {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  return (await db.query<{ offering_id: string; course: string; section: string; term: string; phase: SemesterPhase; signed: boolean }>(`SELECT o.id AS offering_id,c.name AS course,
      s.name AS section,t.name AS term,w.phase,EXISTS (SELECT 1 FROM course_file_signoff f WHERE (f.institution_id,f.offering_id)=(o.institution_id,o.id)) AS signed
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")}
    WHERE o.institution_id=$1 AND ${reader("o.id")}
    ORDER BY ${phaseOrder("w.phase")},t.created_at DESC,c.name,s.name`, [scope.institution, scope.account, scope.role])).rows;
}
