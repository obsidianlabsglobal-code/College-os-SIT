"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { removeResultEntry, saveChangedMarks, saveResultEntry, saveResultTry, saveReviewDate } from "../../lib/vtu-results";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

/** A student's own result entries. Authorization and validation live in lib/vtu-results. */
export async function resultsAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  let done: string;
  try {
    if (operation === "save") {
      await saveResultEntry(current, { semester: value("semester"), course_code: value("course_code"), course_name: value("course_name"), credits: value("credits"),
        internal_marks: value("internal_marks"), external_marks: value("external_marks"), absent: value("absent") });
      done = "saved";
    } else if (operation === "try") {
      await saveResultTry(current, { entry: value("entry"), attempt: value("attempt"), internal_marks: value("internal_marks"), external_marks: value("external_marks"), absent: value("absent") });
      done = "try";
    } else if (operation === "review-date") {
      await saveReviewDate(current, { result: value("result"), last_day: value("last_day") });
      done = "date";
    } else if (operation === "review-marks") {
      await saveChangedMarks(current, { result: value("result"), external_marks: value("external_marks") });
      done = "marks";
    } else if (operation === "remove") {
      await removeResultEntry(current, { entry: value("entry") });
      done = "removed";
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => !i.message.startsWith("Invalid") && !i.message.startsWith("Too"))?.message
      ?? "Check the details: marks from 0 to 50, credits from 0 to 20 and a semester from 1 to 8." };
    console.error("Result entry write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not save. Refresh the page to check your entries." };
  }
  revalidatePath("/results");
  redirect(`/results?${workspaceQuery(current)}&done=${done}`);
}
