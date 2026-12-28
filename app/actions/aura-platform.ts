"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { runEvaluation } from "../../lib/aura/evaluation";
import { importStatement, removeSpendCap, reviewDifference, setSpendCap } from "../../lib/aura/spend";
import { setAgentSetting } from "../../lib/aura/studio";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// AI-010 spending limits and provider statements; AI-015 evaluation runs; PL-016 per-college agent switches. The office
// acts; the domain services re-check.
function failure(error: unknown, fallback: string): ActionState {
  if (error instanceof WorkflowError) return { error: error.message };
  if (error instanceof z.ZodError) return { error: error.issues[0]?.message && !/^(Invalid|Expected|Too)/.test(error.issues[0].message) ? error.issues[0].message : fallback };
  console.error("AURA platform action failed", { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "This could not be saved. Refresh to check its status." };
}
const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value : undefined; };

export async function spendAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  let target = "";
  try {
    if (operation === "set-cap") {
      await setSpendCap(actor, { feature: text(form, "feature"), period: text(form, "period"), usd: text(form, "usd") });
      target = "&done=limit#limits";
    } else if (operation === "remove-cap") {
      await removeSpendCap(actor, { feature: text(form, "feature"), period: text(form, "period") });
      target = "&done=removed#limits";
    } else if (operation === "import-statement") {
      const id = await importStatement(actor, { reference: text(form, "reference"), provider: text(form, "provider"), from: text(form, "from"), to: text(form, "to"), csv: text(form, "csv") });
      target = `&statement=${id}&done=imported#statement`;
    } else if (operation === "review") {
      const statement = z.uuid().parse(text(form, "statement"));
      await reviewDifference(actor, { statement, sequence: text(form, "sequence"), note: text(form, "note") });
      target = `&statement=${statement}&done=reviewed#statement`;
    } else return { error: STALE };
  } catch (error) {
    return failure(error, "Check the details you entered.");
  }
  revalidatePath("/aura/spend");
  redirect(`/aura/spend?${workspaceQuery(actor)}${target}`);
}

export async function evaluationAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  let run: string;
  try {
    run = await runEvaluation(actor);
  } catch (error) {
    return failure(error, "The evaluation could not run.");
  }
  revalidatePath("/aura/evaluation");
  redirect(`/aura/evaluation?${workspaceQuery(actor)}&run=${run}&done=ran#results`);
}

export async function agentSettingAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  let saved: { agent: string; enabled: boolean };
  try {
    saved = await setAgentSetting(actor, { agent: text(form, "agent"), state: text(form, "state"), dailyLimit: text(form, "dailyLimit"), reason: text(form, "reason") });
  } catch (error) {
    return failure(error, "Check the details you entered.");
  }
  revalidatePath("/aura/studio");
  revalidatePath("/aura/agents", "layout");
  redirect(`/aura/studio?${workspaceQuery(actor)}&done=${saved.enabled ? "saved" : "off"}#settings`);
}
