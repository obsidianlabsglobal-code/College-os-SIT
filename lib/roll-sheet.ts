import { z } from "zod";
import { changeClass, facultyAttendanceWork, sessionDetail } from "./academic-day";
import { WorkflowError } from "./assignments";
import { db } from "./db";
import { confirmation, countMarks, fullMarks, sameMarks, type Counts, type Marks } from "./roll-entry";
import type { Scope } from "./scope";

// The quick roll sheet's reads and its one write. The write is changeClass, unchanged: who may mark, when, revisions, reasons
// and audit stay its rules. This adds the check that the teacher confirmed these exact numbers, and plain words for a refusal.

/** Classes that have started in the last 7 days and still need this teacher's attendance, newest first, with the database's time. */
export async function waitingClasses(scope: Scope) {
  const { rows: [clock] } = await db.query<{ now: Date; today: string }>(
    "SELECT now() AS now,(now() AT TIME ZONE timezone)::date::text AS today FROM institution WHERE id=$1", [scope.institution]);
  if (!clock) return { now: new Date(), waiting: [] };
  const work = await facultyAttendanceWork(scope, clock.today);
  // A class another teacher is covering is theirs to record.
  return { now: clock.now, waiting: work.filter(c => c.state === "published" && (!c.substitute_id || c.substitute_id === scope.account)) };
}

export type RollSave = { session: unknown; revision: unknown; marks: Marks; reason: string; confirmed: unknown };
export type RollResult =
  | { kind: "saved"; counts: Counts; already?: boolean }
  /** The numbers confirmed are not the numbers being sent: nothing is saved, the teacher checks again. */
  | { kind: "review"; counts: Counts }
  /** Nothing is saved. `stale`: the class or its record is newer than this page. */
  | { kind: "refused"; message: string; stale: boolean };

export async function saveRollSheet(scope: Scope, input: RollSave): Promise<RollResult> {
  const counts = countMarks(input.marks);
  if (input.confirmed !== confirmation(counts)) return { kind: "review", counts };
  try {
    await changeClass(scope, { operation: "attendance", session: input.session, revision: Number(input.revision), reason: input.reason,
      marks: Object.entries(input.marks).map(([student, status]) => ({ student, status })) });
    return { kind: "saved", counts };
  } catch (error) {
    if (error instanceof z.ZodError) return { kind: "refused", stale: false, message: input.reason.length > 500 ? "Use a shorter reason, up to 500 letters."
      : "These marks could not be read. Refresh the page and try again." };
    if (!(error instanceof WorkflowError)) throw error;
    return explain(scope, input, counts, error.message);
  }
}

/** Why a save was refused, from the class as it is now. The same marks sent twice (a double press, or an answer lost on the way) count as saved. */
async function explain(scope: Scope, input: RollSave, counts: Counts, refusal: string): Promise<RollResult> {
  const id = z.uuid().safeParse(input.session);
  const detail = id.success ? await sessionDetail(scope, id.data) : null;
  const stale = (message: string): RollResult => ({ kind: "refused", stale: true, message });
  if (!detail) return stale("This class is no longer in your timetable, so attendance was not saved. Ask your head of department if that looks wrong.");
  const { row, learners } = detail;
  if (row.state === "cancelled") return stale("This class was cancelled while you were marking, so attendance was not saved.");
  if (row.substitute_id && row.substitute_id !== scope.account) return stale("Another teacher is covering this class, so they record its attendance. Yours was not saved.");
  if (row.revision !== Number(input.revision)) {
    if (row.state !== "conducted") return stale("The timetable for this class changed while you were marking, so nothing is saved yet. Load the latest class, check it, then save.");
    return sameMarks(fullMarks(learners, Object.fromEntries(learners.map(l => [l.student, l.status ?? undefined]))), input.marks)
      ? { kind: "saved", counts, already: true }
      : stale("Attendance for this class was already saved from another phone or by another teacher. Yours was not saved over it. Load the latest to compare.");
  }
  if (learners.length !== Object.keys(input.marks).length || learners.some(l => !(l.student in input.marks))) {
    return stale("The class list changed while you were marking, so nothing is saved yet. Load the latest list, check it, then save.");
  }
  if (row.start > new Date()) return stale("Attendance opens when the class starts, so nothing is saved yet.");
  return { kind: "refused", stale: false, message: refusal };
}
