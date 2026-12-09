import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { internalScore, ownMarks } from "./internal-marks";
import type { Scope } from "./scope";
import { cgpa, CIE_MAX, examNeeded, grade, sgpa, type Graded } from "./vtu-grades";

// A student's semester results under the VTU 2022 scheme. The student copies each course's marks from the VTU results page;
// NEXUS grades them (lib/vtu-grades.ts) and works out SGPA, CGPA, percentage and class. Entries are the student's own and
// visible only to them. Audit events carry metadata only (the entry id), never marks.

const unavailable = () => new WorkflowError("Only students can keep their results here.");

export type ResultEntry = { id: string; semester: number; course_code: string; course_name: string | null; credits: number;
  internal_marks: number; external_marks: number | null } & Graded;
export type SemesterResult = { semester: number; courses: ResultEntry[]; sgpa: number | null; credits: number; failed: number };

async function isStudent(scope: Scope) {
  return scope.role === "student" && !!(await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL",
    [scope.institution, scope.account])).rowCount;
}

/** The student's own entries, graded, by semester, with SGPA per semester and CGPA overall. */
export async function myResults(scope: Scope) {
  if (!(await isStudent(scope))) return null;
  const { rows } = await db.query<{ id: string; semester: number; course_code: string; course_name: string | null; credits: string; internal_marks: number; external_marks: number | null }>(
    `SELECT id,semester,course_code,course_name,credits,internal_marks,external_marks FROM student_result_entry
     WHERE institution_id=$1 AND student_id=$2 ORDER BY semester,course_code`, [scope.institution, scope.account]);
  const entries: ResultEntry[] = rows.map(r => ({ ...r, credits: Number(r.credits), ...grade(r.internal_marks, r.external_marks) }));
  const semesters: SemesterResult[] = [...new Set(entries.map(e => e.semester))].map(semester => {
    const courses = entries.filter(e => e.semester === semester);
    const s = sgpa(courses);
    return { semester, courses, sgpa: s?.sgpa ?? null, credits: s?.credits ?? 0, failed: courses.filter(c => !c.passed).length };
  });
  const overall = cgpa(semesters.filter(s => s.sgpa !== null).map(s => ({ sgpa: s.sgpa!, credits: s.credits })));
  return { semesters, overall, backlogs: entries.filter(e => !e.passed).map(e => ({ semester: e.semester, course_code: e.course_code, course_name: e.course_name })) };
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
}).refine(v => v.absent || v.external_marks !== undefined, { message: "Type your exam marks, or tick Absent." });

/** Adds a course result, or replaces the one with the same semester and subject code. */
export async function saveResultEntry(scope: Scope, raw: unknown) {
  const input = entryInput.parse(raw);
  const external = input.absent ? null : input.external_marks!;
  return transaction(async client => {
    if (scope.role !== "student" || !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [saved] } = await client.query<{ id: string }>(`INSERT INTO student_result_entry
        (institution_id,student_id,semester,course_code,course_name,credits,internal_marks,external_marks) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (institution_id,student_id,semester,course_code) DO UPDATE SET course_name=EXCLUDED.course_name,credits=EXCLUDED.credits,
        internal_marks=EXCLUDED.internal_marks,external_marks=EXCLUDED.external_marks,updated_at=clock_timestamp() RETURNING id`,
    [scope.institution, scope.account, input.semester, input.course_code, input.course_name || null, input.credits, input.internal_marks, external]);
    await audit(client, scope, saved.id, "results.entry_saved");
    return saved.id;
  });
}

/** Removes one of the student's own entries. */
export async function removeResultEntry(scope: Scope, raw: unknown) {
  const { entry } = z.object({ entry: z.uuid() }).parse(raw);
  return transaction(async client => {
    if (scope.role !== "student") throw unavailable();
    const removed = await client.query(`DELETE FROM student_result_entry WHERE institution_id=$1 AND student_id=$2 AND id=$3
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL)`, [scope.institution, scope.account, entry]);
    if (!removed.rowCount) throw new WorkflowError("That entry is already gone. Refresh the page.");
    await audit(client, scope, entry, "results.entry_removed");
  });
}
