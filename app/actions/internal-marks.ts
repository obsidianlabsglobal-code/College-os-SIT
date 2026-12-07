"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { createAssessment, deleteAssessment, publishAssessment, saveMarks } from "../../lib/internal-marks";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

/** SA-015 internal marks writes. Authorization and validation live in lib/internal-marks. Grid cells arrive as m:<student>. */
export async function internalMarksAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  let message: string;
  try {
    if (operation === "marks-create") {
      await createAssessment(current, { offering: value("offering"), name: value("name"), max_marks: value("max_marks"), weight: value("weight"), held_on: value("held_on") });
      message = "Assessment added. Enter marks below.";
    } else if (operation === "marks-save") {
      const entries = [...form.entries()].filter(([key]) => key.startsWith("m:")).map(([key, cell]) => ({ student: key.slice(2), value: String(cell) }));
      const changed = await saveMarks(current, { assessment: value("assessment"), reason: value("reason"), entries });
      message = changed ? `Saved ${changed} change${changed === 1 ? "" : "s"}.` : "No changes to save.";
    } else if (operation === "marks-publish") {
      await publishAssessment(current, { assessment: value("assessment"), confirm: value("confirm") });
      message = "Published. Students on this course can now see their marks.";
    } else if (operation === "marks-delete") {
      await deleteAssessment(current, { assessment: value("assessment") });
      message = "Draft assessment deleted.";
    } else return { error: "This action is unavailable." };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => !i.message.startsWith("Invalid") && !i.message.startsWith("Too"))?.message
      ?? "Check the details: a name, maximum marks from 1 to 200, and a weight from 1 to 100 if you give one." };
    console.error("Internal marks write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/marks");
  // Publishing or deleting removes the form that holds the message, so say it on the page instead.
  const offering = encodeURIComponent(value("offering") ?? "");
  if (operation === "marks-publish") redirect(`/marks?${workspaceQuery(current)}&offering=${offering}&assessment=${encodeURIComponent(value("assessment") ?? "")}&done=published`);
  if (operation === "marks-delete") redirect(`/marks?${workspaceQuery(current)}&offering=${offering}&done=deleted`);
  return { message };
}
