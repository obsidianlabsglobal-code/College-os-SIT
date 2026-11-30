"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideClassChange, decideDutyChange } from "../../lib/class-change-requests";
import { scope } from "../../lib/scope";
import { setTeachingLimit } from "../../lib/teaching-limits";
import type { ActionState } from "./workflow";

// AGFT-007 office decisions on class-change and invigilation requests, and AGHD-002 teaching-hour limits.
export async function classChangeAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  try {
    if (operation === "teaching-limit") {
      await setTeachingLimit(current, { faculty: form.get("faculty"), hours: Number(form.get("hours")) });
      revalidatePath("/timetable");
      return { message: "Teaching-hour limit saved." };
    }
    const decision = { request: form.get("request"), decision: form.get("decision"), reason: String(form.get("reason") ?? "") || undefined };
    if (operation === "duty-change") await decideDutyChange(current, decision);
    else await decideClassChange(current, decision);
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: operation === "teaching-limit" ? "Enter a weekly limit between 1 and 40 hours, in half hours." : "Check the decision and reason." };
    console.error("Class change write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: "Decision recorded." };
}
