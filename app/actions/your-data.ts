"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { carryOutErasure, prepareErasure, stopErasure } from "../../lib/erasure";
import { scope } from "../../lib/scope";
import { answerDeletion, askDeletion, setPrivacyContact, takeBack, withdrawDeletion } from "../../lib/your-data";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = { "take-back": "Taken back.", "delete-ask": "Sent to the college office. You will see their answer here.", "delete-withdraw": "Request taken back.",
  "erase-prepare": "Checked. Nothing is deleted yet. A second person of the office, or the principal, sees it under My work.", "erase-now": "Deleted. The person's name, contact details and words are gone.", "erase-stop": "Stopped. Nothing was deleted.",
  "delete-answer": "Answer sent. The person sees it on their Your data page.", contact: "Contact saved. Everyone sees it on their Your data page." };

export async function yourDataAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "take-back") await takeBack(current, value("choice"));
    else if (operation === "delete-ask") await askDeletion(current, { what: value("what"), details: value("details") });
    else if (operation === "delete-withdraw") await withdrawDeletion(current, value("request"));
    else if (operation === "delete-answer") await answerDeletion(current, { request: value("request"), decision: value("decision"), answer: value("answer") });
    else if (operation === "erase-prepare") await prepareErasure(current, { request: value("request"), name: value("name") });
    else if (operation === "erase-now") await carryOutErasure(current, { request: value("request"), name: value("name") });
    else if (operation === "erase-stop") await stopErasure(current, value("request"));
    else if (operation === "contact") await setPrivacyContact(current, { name: value("name"), reach: value("reach") });
    else return { error: "This action is unavailable." };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) { const first = error.issues[0]?.message ?? ""; return { error: /^(Invalid|Too |Expected)/.test(first) || !first ? "Check the form and try again." : first }; }
    console.error("Privacy write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/settings", "layout");
  revalidatePath("/admin/privacy");
  return { message: messages[operation] };
}
