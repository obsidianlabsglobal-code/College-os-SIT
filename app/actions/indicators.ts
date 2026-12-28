"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideIndicators, indicatorCatalogue, proposeIndicators } from "../../lib/indicators";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { "indicators-propose": "Sent to the principal for approval.", "indicators-decide": "Decision recorded." };

/** LE-003 indicator-set writes. Authorization and validation live in lib/indicators. Only ticked indicators are proposed. */
export async function indicatorsAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  try {
    if (operation === "indicators-propose") await proposeIndicators(current, { note: value("note"),
      indicators: Object.keys(indicatorCatalogue).filter(k => form.get(`use:${k}`)).map(k => ({ indicator: k, target: value(`target:${k}`) })) });
    else if (operation === "indicators-decide") await decideIndicators(current, { set: value("set"), decision: value("decision"), reason: value("reason") });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: operation === "indicators-decide" ? "Choose a decision and give a reason."
      : "Tick at least one indicator and give each ticked one a target from 0 to 100." };
    console.error("Indicator write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
