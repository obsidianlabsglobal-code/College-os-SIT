"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { answerFeedback, cancelRound, CLOSED, myFeedback, openRound, questions, replyToClass, takeBackFeedback } from "../../lib/course-feedback";
import { fieldErrors, summary } from "../../lib/field-errors";
import { scope, workspaceQuery } from "../../lib/scope";
import { STALE } from "../../lib/workflow-error";
import type { ActionState } from "./workflow";

/** A student's own form. It works without the page's scripts, so every answer is an address. Nothing is logged here: a line with a time would
 * say who answered when (lib/course-feedback.ts). */
export async function answerFeedbackAction(form: FormData): Promise<void> {
  const current = await scope(form.get("institution"), form.get("role")), course = String(form.get("course")), query = workspaceQuery(current);
  const list = (done: string) => `/feedback?${query}&done=${done}`;
  let to = list("saved");
  try {
    if (form.get("operation") === "take-back") {
      await takeBackFeedback(current, course);
      to = list("taken-back");
    } else {
      const { lineLeftOut } = await answerFeedback(current, { course, answers: questions.map(q => form.get(q.key) ?? undefined), words: form.get("words") ?? "" });
      const next = (await myFeedback(current)).courses.find(c => !c.answered && c.id !== course);
      to = lineLeftOut ? list("no-line") : next ? `/feedback/${next.id}?${query}&done=next` : to;
    }
  } catch (error) {
    if (error instanceof ZodError) to = `/feedback/${encodeURIComponent(course)}?${query}&done=missing`;
    else if (error instanceof WorkflowError) to = list(error.message === CLOSED ? "closed" : "not-saved");
    else throw error;
  }
  revalidatePath("/feedback");
  redirect(to);
}

/** Opening and stopping a round (a head), and the teacher's line to the class. Policy lives in lib/course-feedback.ts. */
export async function feedbackAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  let message: string;
  try {
    switch (form.get("operation")) {
      case "open": {
        const n = await openRound(current, { courses: form.getAll("course"), classes: form.getAll("class"), opens: form.get("opens") ?? "", closes: form.get("closes") ?? "" });
        message = `Opened for ${n} ${n === 1 ? "course" : "courses"}. Students get one alert on the first day and one the day before it closes.`;
        break;
      }
      case "stop": await cancelRound(current, form.get("round")); message = "Stopped. The answers so far are deleted and nobody saw them."; break;
      case "reply": await replyToClass(current, { course: form.get("course"), words: form.get("words") ?? "" }); message = "Saved. Your class can read it now."; break;
      default: return { error: STALE };
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof ZodError) { const fields = fieldErrors(error); return { error: summary(fields), fields }; }
    console.error("Course feedback failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/feedback");
  return { message };
}
