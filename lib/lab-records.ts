import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { cieCourses } from "./cie";
import { db, transaction } from "./db";
import { createAssessment, type Entry, parseCell, saveMarks, teacherGrid } from "./internal-marks";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// Lab records (batch Q). Per lab offering a current teacher keeps numbered experiments and marks each student on each one for
// conduct, record and viva, or AB for absent. Maximums are per offering; until a teacher sets them the unconfirmed default
// below applies and is labelled as such. The teacher may copy each student's lab total into the course's approved "Lab work"
// CIE component as a draft internal assessment through lib/internal-marks; publishing it stays on the internal marks page.
// Students on the course see their own record. Nobody else reads it.

/** Not confirmed by the college: a placeholder until the department sets its own maximums. */
export const LAB_DEFAULT_MAX = { conduct: 10, record: 10, viva: 5 } as const;
export const LAB_PARTS = ["conduct", "record", "viva"] as const;
export type LabPart = typeof LAB_PARTS[number];
export type LabScheme = Record<`${LabPart}_max`, number> & { confirmed: boolean };
export type LabMark = { absent: boolean } & Record<LabPart, number | null>;
const unavailable = stale;

/** Per-experiment maximum, and a student's total over the experiments they have an entry for (absent counts as 0). */
export function labTotal(scheme: Omit<LabScheme, "confirmed">, marks: (LabMark | undefined)[]) {
  const per = scheme.conduct_max + scheme.record_max + scheme.viva_max;
  const counted = marks.filter((m): m is LabMark => !!m);
  const scored = counted.reduce((sum, m) => sum + (m.conduct ?? 0) + (m.record ?? 0) + (m.viva ?? 0), 0);
  return { counted: counted.length, scored, max: counted.length * per, percent: counted.length ? Math.round(1000 * scored / (counted.length * per)) / 10 : null };
}
/** A lab total scaled to a CIE component's maximum, rounded to the nearest half mark. */
export const scaleTo = (scored: number, max: number, target: number) => Math.round(2 * scored / max * target) / 2;

const teaches = (offering: string) => `EXISTS (SELECT 1 FROM roster t JOIN membership tm USING (institution_id,account_id,role)
  WHERE t.institution_id=$1 AND t.offering_id=${offering} AND t.account_id=$2 AND t.role='faculty' AND t.ended_at IS NULL AND tm.ended_at IS NULL)`;
const enrolled = (offering: string, student: string) => `EXISTS (SELECT 1 FROM roster sr JOIN membership sm USING (institution_id,account_id,role)
  WHERE sr.institution_id=$1 AND sr.offering_id=${offering} AND sr.account_id=${student} AND sr.role='student' AND sr.ended_at IS NULL AND sm.ended_at IS NULL)`;

async function lockTeacher(client: PoolClient, scope: Scope, offering: string) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const { rowCount } = await client.query(`SELECT 1 FROM roster t JOIN membership tm USING (institution_id,account_id,role)
    WHERE t.institution_id=$1 AND t.offering_id=$3 AND t.account_id=$2 AND t.role='faculty' AND t.ended_at IS NULL AND tm.ended_at IS NULL
    FOR SHARE OF t,tm`, [scope.institution, scope.account, offering]);
  if (!rowCount) throw unavailable();
}
async function schemeOf(client: Pick<PoolClient, "query">, institution: string, offering: string): Promise<LabScheme> {
  const { rows: [row] } = await client.query<LabScheme>(`SELECT conduct_max,record_max,viva_max,true AS confirmed FROM lab_record_scheme
    WHERE institution_id=$1 AND offering_id=$2`, [institution, offering]);
  return row ?? { conduct_max: LAB_DEFAULT_MAX.conduct, record_max: LAB_DEFAULT_MAX.record, viva_max: LAB_DEFAULT_MAX.viva, confirmed: false };
}

const maxPart = z.coerce.number().int().min(1, "Each maximum must be from 1 to 100.").max(100, "Each maximum must be from 1 to 100.");
/** A teacher sets the offering's maximums. Refused if an existing mark would exceed the new maximum. */
export function setLabScheme(scope: Scope, raw: unknown) {
  const input = z.object({ offering: z.uuid(), conduct_max: maxPart, record_max: maxPart, viva_max: maxPart }).parse(raw);
  return transaction(async client => {
    await lockTeacher(client, scope, input.offering);
    const { rowCount: over } = await client.query(`SELECT 1 FROM lab_experiment_mark m JOIN lab_experiment e ON (e.institution_id,e.id)=(m.institution_id,m.experiment_id)
      WHERE e.institution_id=$1 AND e.offering_id=$2 AND (m.conduct>$3 OR m.record>$4 OR m.viva>$5) LIMIT 1`,
    [scope.institution, input.offering, input.conduct_max, input.record_max, input.viva_max]);
    if (over) throw new WorkflowError("Some marks already entered are above these maximums. Correct them first.");
    await client.query(`INSERT INTO lab_record_scheme (institution_id,offering_id,conduct_max,record_max,viva_max,updated_by) VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (institution_id,offering_id) DO UPDATE SET conduct_max=EXCLUDED.conduct_max,record_max=EXCLUDED.record_max,viva_max=EXCLUDED.viva_max,
        updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [scope.institution, input.offering, input.conduct_max, input.record_max, input.viva_max, scope.account]);
    await audit(client, scope, input.offering, "lab_record.scheme_set");
  });
}

/** A teacher adds an experiment; numbers are unique per offering. */
export function addExperiment(scope: Scope, raw: unknown) {
  const input = z.object({ offering: z.uuid(), number: z.coerce.number().int().min(1, "Number experiments from 1 to 60.").max(60, "Number experiments from 1 to 60."),
    title: z.string().trim().min(1, "Give the experiment a title.").max(200) }).parse(raw);
  return transaction(async client => {
    await lockTeacher(client, scope, input.offering);
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO lab_experiment (institution_id,offering_id,number,title,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [scope.institution, input.offering, input.number, input.title, scope.account]);
      await audit(client, scope, row.id, "lab_record.experiment_added");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
      throw new WorkflowError(`Experiment ${input.number} already exists on this course.`);
    }
  });
}

const cell = z.string().max(10).default("");
const marksInput = z.object({ experiment: z.uuid(),
  entries: z.array(z.object({ student: z.string().min(1).max(100), conduct: cell, record: cell, viva: cell })).min(1).max(400) });

/** Parses one student's three cells: blank everywhere clears the entry; AB in any cell marks the student absent. */
export function parseLabRow(row: Record<LabPart, string>, scheme: Omit<LabScheme, "confirmed">): LabMark | null | "invalid" {
  const parsed = LAB_PARTS.map(p => parseCell(row[p] ?? "", scheme[`${p}_max`]));
  if (parsed.includes("invalid")) return "invalid";
  const cells = parsed as (Entry | null)[];
  if (cells.every(c => c === null)) return null;
  if (cells.some(c => c?.absent)) return cells.every(c => c === null || c.absent) ? { absent: true, conduct: null, record: null, viva: null } : "invalid";
  return { absent: false, conduct: cells[0]?.marks ?? null, record: cells[1]?.marks ?? null, viva: cells[2]?.marks ?? null };
}

/** Saves one experiment's marks for the students given (usually one lab batch). Every student must be on the course now. */
export function saveLabMarks(scope: Scope, raw: unknown) {
  const input = marksInput.parse(raw);
  return transaction(async client => {
    const { rows: [experiment] } = await client.query<{ offering_id: string }>("SELECT offering_id FROM lab_experiment WHERE institution_id=$1 AND id=$2 FOR SHARE",
      [scope.institution, input.experiment]);
    if (!experiment) throw unavailable();
    await lockTeacher(client, scope, experiment.offering_id);
    const students = [...new Set(input.entries.map(e => e.student))];
    if (students.length !== input.entries.length) throw new WorkflowError("Each student can appear only once.");
    const { rows: allowed } = await client.query(`SELECT u.id FROM "user" u WHERE u.id=ANY($3) AND ${enrolled("$2", "u.id")}`,
      [scope.institution, experiment.offering_id, students]);
    if (allowed.length !== students.length) throw new WorkflowError("Marks can be entered only for students currently on this course.");
    const scheme = await schemeOf(client, scope.institution, experiment.offering_id);
    let changed = 0;
    for (const e of input.entries) {
      const mark = parseLabRow(e, scheme);
      if (mark === "invalid") throw new WorkflowError(`Enter conduct out of ${scheme.conduct_max}, record out of ${scheme.record_max} and viva out of ${scheme.viva_max} (halves allowed), or AB for absent.`);
      changed += mark
        ? (await client.query(`INSERT INTO lab_experiment_mark (institution_id,experiment_id,student_id,absent,conduct,record,viva,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (institution_id,experiment_id,student_id) DO UPDATE SET absent=EXCLUDED.absent,conduct=EXCLUDED.conduct,record=EXCLUDED.record,viva=EXCLUDED.viva,
              recorded_by=EXCLUDED.recorded_by,recorded_at=clock_timestamp()
            WHERE (lab_experiment_mark.absent,lab_experiment_mark.conduct,lab_experiment_mark.record,lab_experiment_mark.viva)
              IS DISTINCT FROM (EXCLUDED.absent,EXCLUDED.conduct,EXCLUDED.record,EXCLUDED.viva)`,
          [scope.institution, input.experiment, e.student, mark.absent, mark.conduct, mark.record, mark.viva, scope.account])).rowCount ?? 0
        : (await client.query("DELETE FROM lab_experiment_mark WHERE institution_id=$1 AND experiment_id=$2 AND student_id=$3", [scope.institution, input.experiment, e.student])).rowCount ?? 0;
    }
    if (changed) await audit(client, scope, input.experiment, "lab_record.marks_saved");
    return changed;
  });
}

export type Experiment = { id: string; number: number; title: string };
export type LabCourse = { offering_id: string; course: string; section: string };
export type LabStudent = { id: string; name: string; usn: string | null; batch_id: string | null; marks: Record<string, LabMark> };
export type TeacherLab = { course: LabCourse; scheme: LabScheme; experiments: Experiment[]; batches: { id: string; name: string }[]; students: LabStudent[] };

async function marksFor(institution: string, offering: string, student?: string) {
  const { rows } = await db.query<{ experiment_id: string; student_id: string; absent: boolean; conduct: string | null; record: string | null; viva: string | null }>(
    `SELECT m.experiment_id,m.student_id,m.absent,m.conduct,m.record,m.viva FROM lab_experiment_mark m
     JOIN lab_experiment e ON (e.institution_id,e.id)=(m.institution_id,m.experiment_id)
     WHERE m.institution_id=$1 AND e.offering_id=$2 AND ($3::text IS NULL OR m.student_id=$3)`, [institution, offering, student ?? null]);
  const num = (v: string | null) => v === null ? null : Number(v);
  return rows.map(r => ({ ...r, conduct: num(r.conduct), record: num(r.record), viva: num(r.viva) }));
}
const experimentsOf = async (institution: string, offering: string) => (await db.query<Experiment>(
  "SELECT id,number,title FROM lab_experiment WHERE institution_id=$1 AND offering_id=$2 ORDER BY number", [institution, offering])).rows;

/** Offerings the reader currently teaches. */
export async function labCourses(scope: Scope): Promise<LabCourse[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<LabCourse>(`SELECT o.id AS offering_id,c.name AS course,s.name AS section FROM offering o
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE o.institution_id=$1 AND ${teaches("o.id")} ORDER BY o.retired_at IS NOT NULL,c.name,s.name`, [scope.institution, scope.account])).rows;
}

/** The teacher's lab sheet: scheme, experiments, the section's lab batches and every rostered student's marks. */
export async function teacherLab(scope: Scope, offering: string): Promise<TeacherLab | null> {
  if (scope.role !== "faculty" || !z.uuid().safeParse(offering).success) return null;
  const course = (await labCourses(scope)).find(c => c.offering_id === offering);
  if (!course) return null;
  const [scheme, experiments, { rows: batches }, { rows: students }, marks] = await Promise.all([
    schemeOf(db, scope.institution, offering), experimentsOf(scope.institution, offering),
    db.query<{ id: string; name: string }>(`SELECT b.id,b.name FROM lab_batch b JOIN offering o ON (o.institution_id,o.section_id)=(b.institution_id,b.section_id)
      WHERE o.institution_id=$1 AND o.id=$2 ORDER BY b.number`, [scope.institution, offering]),
    db.query<Omit<LabStudent, "marks">>(`SELECT u.id,${studentName("$1", "u.id")} AS name,p.usn,bm.batch_id FROM roster r JOIN "user" u ON u.id=r.account_id
      JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(r.institution_id,r.account_id)
      LEFT JOIN lab_batch_member bm ON (bm.institution_id,bm.section_id,bm.student_id)=(o.institution_id,o.section_id,u.id)
      WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.role='student' AND ${enrolled("$2", "r.account_id")} ORDER BY p.usn NULLS LAST,name`, [scope.institution, offering]),
    marksFor(scope.institution, offering),
  ]);
  return { course, scheme, experiments, batches, students: students.map(s => ({ ...s,
    marks: Object.fromEntries(marks.filter(m => m.student_id === s.id).map(m => [m.experiment_id, m])) })) };
}

export type OwnLab = LabCourse & { scheme: LabScheme; experiments: (Experiment & { mark: LabMark | null })[] };
/** A student's own lab record on each course they are on now that has experiments. */
export async function ownLab(scope: Scope): Promise<OwnLab[]> {
  if (scope.role !== "student") return [];
  const { rows: courses } = await db.query<LabCourse>(`SELECT o.id AS offering_id,c.name AS course,s.name AS section FROM offering o
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE o.institution_id=$1 AND ${enrolled("o.id", "$2")} AND EXISTS (SELECT 1 FROM lab_experiment e WHERE (e.institution_id,e.offering_id)=(o.institution_id,o.id))
    ORDER BY c.name`, [scope.institution, scope.account]);
  return Promise.all(courses.map(async c => {
    const [scheme, experiments, marks] = await Promise.all([schemeOf(db, scope.institution, c.offering_id), experimentsOf(scope.institution, c.offering_id),
      marksFor(scope.institution, c.offering_id, scope.account)]);
    return { ...c, scheme, experiments: experiments.map(e => ({ ...e, mark: marks.find(m => m.experiment_id === e.id) ?? null })) };
  }));
}

/**
 * Copies each student's lab total, scaled to the approved "Lab work" CIE component's maximum, into the internal assessment of
 * that name through lib/internal-marks (created as a draft if missing). Publishing to students stays on the internal marks page.
 * shortcut: creating the assessment and saving marks are two transactions; a failure between them leaves an empty draft, which is harmless.
 */
export async function copyLabTotals(scope: Scope, raw: unknown) {
  const { offering } = z.object({ offering: z.uuid() }).parse(raw);
  const lab = await teacherLab(scope, offering);
  if (!lab) throw unavailable();
  const component = (await cieCourses(scope)).find(c => c.offering_id === offering)?.approved?.components.find(k => k.kind === "lab");
  if (!component) throw new WorkflowError("This course has no approved Lab work component. Propose one on the CIE page and ask the department head to approve it.");
  const entries = lab.students.flatMap(s => {
    const total = labTotal(lab.scheme, lab.experiments.map(e => s.marks[e.id]));
    return total.counted ? [{ student: s.id, value: String(scaleTo(total.scored, total.max, component.max_marks)) }] : [];
  });
  if (!entries.length) throw new WorkflowError("Enter at least one student's lab marks first.");
  const existing = (await teacherGrid(scope, offering))?.assessments.find(a => a.name.trim().toLowerCase() === component.name.trim().toLowerCase());
  if (existing && existing.max_marks !== component.max_marks) throw new WorkflowError(`The internal assessment "${existing.name}" is out of ${existing.max_marks}, not ${component.max_marks}. Rename or delete it first.`);
  const assessment = existing?.id ?? await createAssessment(scope, { offering, name: component.name, max_marks: component.max_marks, weight: component.weight });
  return { assessment, changed: (await saveMarks(scope, { assessment, entries, reason: existing?.published_at ? "Lab record total updated" : undefined }, { replace: true })).saved };
}
