"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { retireCatalog } from "../../lib/academics";
import { WorkflowError } from "../../lib/assignments";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

export async function catalogRetirementAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const [entity, id] = String(form.get("target") ?? "").split("|");
  const action = form.get("operation") === "restore" ? "restored" : "retired";
  try {
    await retireCatalog(current, { entity, id, action, reason: form.get("reason") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Choose a record and give a reason." };
    console.error("Catalog retirement failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: action === "retired" ? "Retired. Existing offerings and history are kept." : "Restored." };
}
