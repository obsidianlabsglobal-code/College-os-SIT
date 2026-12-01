"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeLearning } from "../../lib/learning";
import { scheduleRevision } from "../../lib/revision-evidence";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = { "goal-add": "Goal added.", "goal-done": "Goal marked done.", save: "Saved to My learning.",
  unsave: "Removed from saved materials.", reflect: "Reflection saved.", "reflection-share": "Sharing updated.", "card-add": "Card added.",
  "card-review": "Review recorded.", "card-edit": "Card updated.", "card-remove": "Card removed.", "deck-rename": "Deck renamed.", "plan-add": "Study block added to your plan.", "plan-done": "Study block marked done.", "plan-remove": "Study block removed.", focus: "Focus session recorded." };

export async function learningAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const optional = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  try {
    await changeLearning(current, { operation, title: form.get("title"), target: optional("target"), goal: optional("goal"),
      resource: form.get("resource"), body: form.get("body"), shared: form.get("shared") === "on" || form.get("shared") === "true",
      reflection: form.get("reflection"), deck: form.get("deck"), name: form.get("name"), front: form.get("front"), back: form.get("back"),
      card: form.get("card"), day: form.get("day"), start: form.get("start"), block: form.get("block"), knew: form.get("knew") === "true", minutes: Number(form.get("minutes")), topic: optional("topic") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the details and try again." };
    console.error("Learning action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/learning");
  revalidatePath("/courses/[id]", "page");
  return { message: messages[operation] ?? "Saved." };
}

/** PL-006: put one of the student's own evidence-based revision suggestions into their study plan. */
export async function revisionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const optional = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  try {
    await scheduleRevision(current, { evidence: form.get("evidence"), day: form.get("day"), start: form.get("start"),
      minutes: Number(form.get("minutes")), topic: optional("topic"), goal: optional("goal") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the details and try again." };
    console.error("Revision scheduling failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/learning");
  return { message: "Revision added to your plan." };
}
