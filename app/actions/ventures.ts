"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { changeIdea, changeIncubation } from "../../lib/ventures";
import { changeDisclosure } from "../../lib/ip-disclosure";
import type { ActionState } from "./workflow";

async function run(form: FormData, write: (actor: Awaited<ReturnType<typeof scope>>, raw: Record<string, FormDataEntryValue>) => Promise<unknown>,
  invalid: string, done: string): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  try {
    await write(actor, Object.fromEntries(form));
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: invalid };
    console.error("Venture write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
  revalidatePath("/ventures");
  return { message: done };
}

export async function ideaAction(_state: ActionState, form: FormData): Promise<ActionState> {
  return run(form, changeIdea, "Check the form: fill every required field, keep text within its limit and use a college email address.", "Saved.");
}

export async function incubationAction(_state: ActionState, form: FormData): Promise<ActionState> {
  return run(form, changeIncubation, "Check the form: fill every required field, choose a decision and enter a valid date.", "Saved.");
}

export async function disclosureAction(_state: ActionState, form: FormData): Promise<ActionState> {
  return run(form, changeDisclosure, "Check the form: fill every required field, keep text within its limit and use a college email address.", "Saved.");
}
