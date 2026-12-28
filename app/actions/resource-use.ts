"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { correctResourceUse, recordResourceUse } from "../../lib/resource-use";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { "resource-record": "Figure recorded with its source.", "resource-correct": "Correction recorded as a new version." };

/** OP-017 resource-use writes. Authorization and validation live in lib/resource-use. */
export async function resourceUseAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  const source = { quantity: value("quantity"), source_kind: value("source_kind"), source_ref: value("source_ref"), read_on: value("read_on") };
  try {
    if (operation === "resource-record") await recordResourceUse(current, { building: value("building"), month: value("month"), resource: value("resource"), ...source });
    else if (operation === "resource-correct") await correctResourceUse(current, { entry: value("entry"), version: value("version"), reason: value("reason"), ...source });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: operation === "resource-correct" ? "Give the corrected figure, its source, reference, date and a reason."
      : "Choose a building, month and resource, and give the figure with its source, reference and date." };
    console.error("Resource use write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/sustainability");
  return { message: messages[operation] };
}
