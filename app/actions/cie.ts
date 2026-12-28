"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { CIE_ROWS, decideCie, proposeCie } from "../../lib/cie";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { "cie-propose": "Sent to the department head for approval.", "cie-decide": "Decision recorded." };

/** SA-015 CIE component writes. Authorization and validation live in lib/cie. Blank component rows are ignored. */
export async function cieAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  try {
    if (operation === "cie-propose") await proposeCie(current, { offering: value("offering"), note: value("note"),
      components: Array.from({ length: CIE_ROWS }, (_, i) => i).filter(i => value(`c${i}-name`)).map(i => ({
        name: value(`c${i}-name`), kind: value(`c${i}-kind`), max_marks: value(`c${i}-max`), weight: value(`c${i}-weight`), sitting: value(`c${i}-sitting`) })) });
    else if (operation === "cie-decide") await decideCie(current, { plan: value("plan"), decision: value("decision"), reason: value("reason") });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => !i.message.startsWith("Invalid") && !i.message.startsWith("Too"))?.message
      ?? "Check each component: a name, a kind, maximum marks from 1 to 200 and a weight from 1 to 100." };
    console.error("CIE write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/exams");
  return { message: messages[operation] };
}
