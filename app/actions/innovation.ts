"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideExperiment, findExperiment, runExperiment, setParticipation } from "../../lib/innovation/runtime";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

function failure(error: unknown): ActionState {
  if (error instanceof WorkflowError) return { error: error.message };
  if (error instanceof z.ZodError) return { error: error.issues[0]?.message && !/^(Invalid|Expected)/.test(error.issues[0].message) ? error.issues[0].message : "Check the details you entered." };
  console.error("Innovation action failed", { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "This could not be finished. Refresh to check what was saved." };
}

export async function innovationAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const key = String(form.get("experiment") ?? "");
  const operation = form.get("operation");
  const experiment = findExperiment(key);
  if (!experiment) return { error: "This experiment is unavailable in this workspace." };
  let measured: string | null = null, decided: string | null = null, message = "Saved.";
  try {
    if (operation === "measure") {
      const declared = new Set(experiment.fields.map(field => field.name));
      measured = await runExperiment(actor, experiment.key, Object.fromEntries([...form].filter(([name, value]) => declared.has(name) && typeof value === "string")));
    } else if (operation === "decide") {
      decided = z.uuid().parse(form.get("measurement"));
      await decideExperiment(actor, decided, { decision: form.get("decision"), reason: form.get("reason") });
    } else if (operation === "join" || operation === "withdraw") {
      await setParticipation(actor, experiment.key, operation === "join");
      message = operation === "join" ? "You have joined this pilot. You can withdraw at any time." : "You have withdrawn. Your records are no longer included.";
    } else return { error: "This operation is unavailable." };
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/innovation", "layout");
  if (measured) redirect(`/innovation/${experiment.key}?${workspaceQuery(actor)}&measurement=${measured}#result`);
  // The decision form is replaced by the recorded decision, so the page shows the confirmation.
  if (decided) redirect(`/innovation/${experiment.key}?${workspaceQuery(actor)}&measurement=${decided}&done=decided#result`);
  return { message };
}
