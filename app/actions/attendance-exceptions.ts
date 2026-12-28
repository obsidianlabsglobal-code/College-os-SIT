"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideException, requestException } from "../../lib/attendance-exceptions";
import { scope } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

/** SA-006 / SA-007 attendance exception writes. Authorization and validation live in lib/attendance-exceptions. */
export async function exceptionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  try {
    if (operation === "request") await requestException(current, { from: form.get("from"), to: form.get("to"), kind: form.get("kind"), reason: form.get("reason") }, sendKey(form));
    else if (operation === "decide") await decideException(current, { exception: form.get("exception"), decision: form.get("decision"), reason: form.get("reason") });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the dates and reason. The last day must be on or after the first." };
    console.error("Attendance exception failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/attendance-exceptions");
  revalidatePath("/timetable");
  return { message: operation === "request" ? "Request sent to the HOD." : "Decision recorded. The student sees it on their attendance exceptions page." };
}
