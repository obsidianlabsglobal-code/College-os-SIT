import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { internalScore, ownMarks } from "./internal-marks";
import type { Scope } from "./scope";
import { cgpa, CIE_MAX, examNeeded, grade, sgpa, type Graded } from "./vtu-grades";
import { countedOnce, countingTry, openBacklogs, yearSteps, type Attempt, type Subject } from "./vtu-progress";

// A student's semester results under the VTU 2022 scheme. The student copies each course's marks from the VTU results page;
// NEXUS grades them (lib/vtu-grades.ts) and works out SGPA, CGPA, percentage and class, what is still to clear and what the
// regulation says of the next year (lib/vtu-progress.ts). Entries are the student's own and visible only to them. The first try at a
// subject is a row of student_result_entry, every later one a row of student_result_attempt. Audit events carry metadata only
// (the entry id), never marks.

const unavailable = () => new WorkflowError("Only students can keep their results here.");

export type ResultEntry = { id: string; semester: number; course_code: string; course_name: string | null; credits: number;
  internal_marks: number; external_marks: number | null; /** The try whose marks these are, and every try typed. */ attempt: number; try_id: string; review_by: string | null; tries: Attempt[] } & Graded;
export type SemesterResult = { semester: number; courses: ResultEntry[]; sgpa: number | null; credits: number; failed: number };

async function isStudent(scope: Scope) {
  return scope.role === "student" && !!(await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL",
    [scope.institution, scope.account])).rowCount;
}

/** The student's own entries, graded, by semester, with SGPA per semester and CGPA overall. A subject counts once, with the try that passed it, else its newest. */
export async function myResults(scope: Scope) {
  if (!(await isStudent(scope))) return null;
  const { rows } = await db.query<Omit<Subject, "credits"> & { credits: string }>(
    `SELECT e.id,e.semester,e.course_code,e.course_name,e.credits,
      jsonb_build_array(jsonb_build_object('id',e.id,'attempt',1,'internal_marks',e.internal_marks,'external_marks',e.external_marks,'review_by',e.review_by))
        ||coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'attempt',a.attempt,'internal_marks',a.internal_marks,'external_marks',a.external_marks,'review_by',a.review_by) ORDER BY a.attempt)
          FROM student_result_attempt a WHERE a.institution_id=$1 AND a.student_id=$2 AND a.entry_id=e.id),'[]') AS tries
     FROM student_result_entry e WHERE e.institution_id=$1 AND e.student_id=$2 ORDER BY e.semester,e.course_code`, [scope.institution, scope.account]);
  const subjects: Subject[] = rows.map(r => ({ ...r, credits: Number(r.credits) }));
  const entries: ResultEntry[] = subjects.map(s => { const { id: try_id, ...now } = countingTry(s.tries); return { ...s, ...now, try_id }; });
  const semesters: SemesterResult[] = [...new Set(entries.map(e => e.semester))].map(semester => {
    const courses = entries.filter(e => e.semester === semester);
    const s = sgpa(courses);
    return { semester, courses, sgpa: s?.sgpa ?? null, credits: s?.credits ?? 0, failed: courses.filter(c => !c.passed).length };
  });
  const once = countedOnce(entries), overall = cgpa(semesters.flatMap(({ semester }) => sgpa(once.filter(e => e.semester === semester)) ?? []));
  return { semesters, overall, backlogs: openBacklogs(subjects), years: yearSteps(subjects) };
}

/** This term's subjects with published internal marks, and the exam marks needed to pass and for each grade. */
export async function examTargets(scope: Scope) {
  if (!(await isStudent(scope))) return [];
  return (await ownMarks(scope)).filter(c => c.items.length).map(c => {
    const score = internalScore(c.items);
    const share = score.counted ? score.weighted ?? score.percent : null;
    const internal = share === null ? null : Math.round(share * CIE_MAX / 10) / 10;
    return { offering_id: c.offering_id, course: c.course, internal, ...(internal === null ? { eligible: false, pass: null, targets: [] } : examNeeded(internal)) };
  });
}

const marks = z.coerce.number().int("Use whole marks, as on the VTU result.").min(0).max(50);
const entryInput = z.object({
  semester: z.coerce.number().int().min(1, "Choose a semester from 1 to 8.").max(8, "Choose a semester from 1 to 8."),
  course_code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,15}$/, "Type the subject code as on the result, for example BEE501."),
  course_name: z.string().trim().max(140).optional(),
  credits: z.coerce.number().min(0, "Credits go from 0 to 20.").max(20, "Credits go from 0 to 20.").multipleOf(0.5, "Credits go up in halves."),
  internal_marks: marks,
  external_marks: marks.optional(),
  absent: z.literal("yes").optional(),
}).refine(v => v.absent || v.external_marks !== undefined, { message: "Type your exam marks, or tick Absent." })
  .refine(v => !v.absent || v.external_marks === undefined, { message: "You typed exam marks and ticked that you were absent. Keep only one of them.", path: ["absent"] });

async function lockStudent(client: PoolClient, scope: Scope) {
  if (scope.role !== "student" || !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account])).rowCount) throw unavailable();
}
const gone = () => new WorkflowError("That entry is already gone. Refresh the page.");

/** Adds a course result, or replaces the first try of the one with the same semester and subject code. Later tries stay. */
export async function saveResultEntry(scope: Scope, raw: unknown) {
  const input = entryInput.parse(raw);
  const external = input.absent ? null : input.external_marks!;
  return transaction(async client => {
    await lockStudent(client, scope);
    const { rows: [saved] } = await client.query<{ id: string }>(`INSERT INTO student_result_entry
        (institution_id,student_id,semester,course_code,course_name,credits,internal_marks,external_marks) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (institution_id,student_id,semester,course_code) DO UPDATE SET course_name=EXCLUDED.course_name,credits=EXCLUDED.credits,
        internal_marks=EXCLUDED.internal_marks,external_marks=EXCLUDED.external_marks,updated_at=clock_timestamp() RETURNING id`,
    [scope.institution, scope.account, input.semester, input.course_code, input.course_name || null, input.credits, input.internal_marks, external]);
    await audit(client, scope, saved.id, "results.entry_saved");
    return saved.id;
  });
}

const tryInput = z.object({ entry: z.uuid("Choose the subject."), attempt: z.coerce.number().int().min(2).max(12), internal_marks: marks, external_marks: marks.optional(), absent: z.literal("yes").optional() })
  .refine(v => v.absent || v.external_marks !== undefined, { message: "Type your exam marks, or tick Absent." })
  .refine(v => !v.absent || v.external_marks === undefined, { message: "You typed exam marks and ticked that you were absent. Keep only one of them.", path: ["absent"] });

/** Adds the next try at a subject that is not passed yet, and keeps the earlier ones. `attempt` is the number the page showed: the same press twice stores one try. */
export async function saveResultTry(scope: Scope, raw: unknown) {
  const input = tryInput.parse(raw), external = input.absent ? null : input.external_marks!;
  return transaction(async client => {
    await lockStudent(client, scope);
    // The subject's row is held, so two presses follow each other.
    const { rows: [first] } = await client.query<{ internal_marks: number; external_marks: number | null }>(
      "SELECT internal_marks,external_marks FROM student_result_entry WHERE institution_id=$1 AND student_id=$2 AND id=$3 FOR UPDATE", [scope.institution, scope.account, input.entry]);
    if (!first) throw gone();
    const { rows: later } = await client.query<{ id: string; attempt: number; internal_marks: number; external_marks: number | null }>(
      "SELECT id,attempt,internal_marks,external_marks FROM student_result_attempt WHERE institution_id=$1 AND student_id=$2 AND entry_id=$3 ORDER BY attempt", [scope.institution, scope.account, input.entry]);
    const same = later.find(t => t.attempt === input.attempt);
    if (same && same.internal_marks === input.internal_marks && same.external_marks === external) return same.id;
    if ([first, ...later].some(t => grade(t.internal_marks, t.external_marks).passed)) throw new WorkflowError("You already passed this subject. There is no later try to add.");
    if (input.attempt !== (later.at(-1)?.attempt ?? 1) + 1) throw new WorkflowError("Your tries changed since you opened this page. Refresh and look at them first.");
    const { rows: [saved] } = await client.query<{ id: string }>(`INSERT INTO student_result_attempt (institution_id,student_id,entry_id,attempt,internal_marks,external_marks)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, scope.account, input.entry, input.attempt, input.internal_marks, external]);
    await audit(client, scope, saved.id, "results.try_saved");
    return saved.id;
  });
}

const reviewInput = z.object({ result: z.uuid(), last_day: z.iso.date("Choose a date.").optional() });
/** Keeps the last date to apply for a photocopy or a revaluation of one try, as the student read it, or clears it. */
export async function saveReviewDate(scope: Scope, raw: unknown) {
  const input = reviewInput.parse(raw);
  return transaction(async client => {
    await lockStudent(client, scope);
    const { rows: [ok] } = await client.query<{ ok: boolean }>(`SELECT $2::date IS NULL OR $2::date BETWEEN (now() AT TIME ZONE timezone)::date AND (now() AT TIME ZONE timezone)::date+365 AS ok FROM institution WHERE id=$1`,
      [scope.institution, input.last_day ?? null]);
    if (!ok?.ok) throw new WorkflowError("Choose today or a later day, as in VTU's notice.");
    await changeTry(client, scope, input.result, "review_by=$4", [input.last_day ?? null]);
    await audit(client, scope, input.result, "results.review_date_saved");
  });
}

const changedInput = z.object({ result: z.uuid(), external_marks: marks });
/** The exam marks after a revaluation, in place of the old ones of the same try. An absence stays one: there was no answer script. */
export async function saveChangedMarks(scope: Scope, raw: unknown) {
  const input = changedInput.parse(raw);
  return transaction(async client => {
    await lockStudent(client, scope);
    await changeTry(client, scope, input.result, "external_marks=$4", [input.external_marks], " AND external_marks IS NOT NULL");
    await audit(client, scope, input.result, "results.marks_changed");
  });
}

/** A try is a row of one of two tables; the id says which. */
async function changeTry(client: PoolClient, scope: Scope, id: string, set: string, values: unknown[], only = "") {
  const args = [scope.institution, scope.account, id, ...values];
  if ((await client.query(`UPDATE student_result_entry SET ${set},updated_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3${only}`, args)).rowCount) return;
  if (!(await client.query(`UPDATE student_result_attempt SET ${set},updated_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3${only}`, args)).rowCount) throw gone();
}

/** Removes one later try, or a subject with every try of it. */
export async function removeResultEntry(scope: Scope, raw: unknown) {
  const { entry } = z.object({ entry: z.uuid() }).parse(raw);
  return transaction(async client => {
    if (scope.role !== "student") throw unavailable();
    const mine = "institution_id=$1 AND student_id=$2 AND id=$3 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)";
    const args = [scope.institution, scope.account, entry];
    if (!(await client.query(`DELETE FROM student_result_attempt WHERE ${mine}`, args)).rowCount
      && !(await client.query(`DELETE FROM student_result_entry WHERE ${mine}`, args)).rowCount) throw gone();
    await audit(client, scope, entry, "results.entry_removed");
  });
}
