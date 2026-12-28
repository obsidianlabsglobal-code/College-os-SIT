"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { scope, workspaceQuery } from "../../lib/scope";
import { moveClasses, placeStudent, previewMove, undoMove, type MoveInput, type MovePlan } from "../../lib/semester-move";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

export type MoveState = { error?: string; plan?: MovePlan };

const fail = (error: unknown): { error: string } => {
  if (error instanceof WorkflowError) return { error: error.message };
  if (error instanceof z.ZodError) {
    const first = error.issues[0]?.message;  // our own messages are plain English; Zod's defaults are not
    return { error: first && !/^(Invalid|Too |Expected|Unrecognized)/.test(first) ? first : "Check the dates, subjects and students." };
  }
  console.error("Semester move failed", { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "Could not confirm the change. Open the page again to see what is saved." };
};

/** The steps' form as the service reads it. Every class's fields carry the class id in their name. */
function moveInput(form: FormData): MoveInput {
  const text = (name: string) => String(form.get(name) ?? "");
  return { lastDay: text("last"), firstDay: text("first"), term: text("term"), classes: form.getAll("section").map(String).map(id => ({
    section: id, from: text(`from:${id}`), semester: text(`semester:${id}`) as unknown as number, subjects: text(`subjects:${id}`), copyFrom: text(`copy:${id}`) || undefined,
    retire: form.getAll(`retire:${id}`).map(String),
    leaveOut: form.getAll(`leave:${id}`).map(String).map(student => ({ student, reason: text(`reason:${id}:${student}`) as "left", note: text(`note:${id}:${student}`) || undefined })),
  })) };
}

/** Shows what the move would change, or makes it when the form carries the fingerprint of what was shown. */
export async function semesterMoveAction(_state: MoveState, form: FormData): Promise<MoveState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const input = moveInput(form), seen = form.get("seen");
  let plan: MovePlan;
  try {
    if (!seen) return { plan: await previewMove(current, input) };
    plan = await moveClasses(current, input, seen);
  } catch (error) { return fail(error); }
  revalidatePath("/", "layout");
  redirect(`/admin/semester?${workspaceQuery(current)}&section=${plan.classes[0].section}&done=moved`);
}

/** One action for a class that has moved: undo the move, bring a student along, or take one out. */
export async function semesterRecordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const text = (name: string) => String(form.get(name) ?? "");
  let message = "", undone = false;
  try {
    switch (form.get("operation")) {
      case "undo": {
        const { taken } = await undoMove(current, { move: text("move") });
        undone = !taken;
        message = `The class is back in its old term. ${taken} old weekly ${taken === 1 ? "class" : "classes"} could not come back because the time is taken now. Check Weekly timetable.`;
        break;
      }
      case "bring": message = `The student is now in ${await placeStudent(current, { move: text("move"), student: text("student"), outcome: "moved" })}’s new semester.`; break;
      case "take-out": message = `The student is no longer in ${await placeStudent(current, { move: text("move"), student: text("student"), outcome: "left_out", reason: text("reason"), note: text("note") || undefined })}’s new semester.`; break;
      default: return { error: STALE };
    }
  } catch (error) { return fail(error); }
  revalidatePath("/", "layout");
  if (undone) redirect(`/admin/semester?${workspaceQuery(current)}&done=undone`);
  return { message };
}
