"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { agentFormInput, decideAgentRun, findAgent, prepareAgentRun } from "../../lib/aura/agents/runtime";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

export async function auraAgentAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  const agentId = String(form.get("agent") ?? "");
  let run: string | null = null;
  try {
    if (operation === "prepare") {
      const agent = findAgent(agentId, actor.role);
      if (!agent) return { error: "This AURA agent is unavailable in this workspace." };
      run = await prepareAgentRun(actor, agent.id, agentFormInput(agent, form));
    } else if (operation === "confirm" || operation === "cancel") {
      await decideAgentRun(actor, z.uuid().parse(form.get("run")), operation === "confirm" ? "confirmed" : "cancelled");
    } else {
      return { error: "This AURA operation is unavailable." };
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      const field = findAgent(agentId, actor.role)?.fields.find(item => item.name === issue?.path[0]);
      return { error: field ? `Check ${field.label.toLowerCase()}: ${issue.message}` : "Check the details and try again." };
    }
    console.error("AURA agent action failed", { operation: String(operation), code: (error as { code?: string }).code ?? "unknown" });
    return { error: "AURA could not finish this. Refresh to check its saved status." };
  }
  revalidatePath("/aura/agents");
  if (run) redirect(`/aura/agents?${workspaceQuery(actor)}&agent=${encodeURIComponent(agentId)}#run-${run}`);
  return { message: operation === "confirm" ? "Confirmed and saved." : "Preview cancelled. Nothing was saved." };
}
