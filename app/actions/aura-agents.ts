"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideAgentRun, findAgent, runAgent } from "../../lib/aura/catalog/runtime";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

const reserved = new Set(["institution", "role", "operation", "agent", "run"]);

function failure(error: unknown, fallback: string): ActionState {
  if (error instanceof WorkflowError) return { error: error.message };
  if (error instanceof z.ZodError) return { error: error.issues[0]?.message && !/^(Invalid|Expected)/.test(error.issues[0].message) ? error.issues[0].message : fallback };
  console.error("AURA agent action failed", { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "AURA could not finish this. Refresh to check its saved status." };
}

export async function runAgentAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const key = String(form.get("agent") ?? "");
  let run: string;
  try {
<<<<<<< HEAD
    const agent = findAgent(key, actor.role);
    if (!agent) return { error: "This AURA agent is unavailable in this workspace." };
    // Only the agent's declared fields are passed on; framework fields (such as React's $ACTION_ inputs) never reach its strict input.
    const declared = new Set(agent.fields.map(field => field.name));
    const fields = Object.fromEntries([...form].filter(([name, value]) => declared.has(name) && !reserved.has(name) && typeof value === "string"));
=======
    if (!findAgent(key, actor.role)) return { error: "This AURA agent is unavailable in this workspace." };
    const fields = Object.fromEntries([...form].filter(([name, value]) => !reserved.has(name) && !name.startsWith("$ACTION") && typeof value === "string"));
>>>>>>> cc/int-aura
    run = await runAgent(actor, key, fields);
  } catch (error) {
    return failure(error, "Check the details you entered.");
  }
  revalidatePath("/aura/agents", "layout");
  redirect(`/aura/agents/${encodeURIComponent(key)}?${workspaceQuery(actor)}&run=${run}#result`);
}

export async function decideAgentAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  let message: string;
  try {
    const run = z.uuid().parse(form.get("run"));
    if (operation === "confirm") {
      const edits = Object.fromEntries([...form].filter(([name, value]) => /^draft\.[A-Za-z][A-Za-z0-9]*$/.test(name) && typeof value === "string")
        .map(([name, value]) => [name.slice(6), String(value)]));
      const saved = await decideAgentRun(actor, run, "confirmed", edits);
      message = saved && "message" in saved ? String(saved.message) : "Saved.";
    } else if (operation === "cancel") {
      await decideAgentRun(actor, run, "cancelled");
      message = "Draft discarded. Nothing was saved.";
    } else return { error: "This AURA operation is unavailable." };
  } catch (error) {
    return failure(error, "Check the draft before saving.");
  }
  revalidatePath("/aura/agents", "layout");
  return { message };
}
