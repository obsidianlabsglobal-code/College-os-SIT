"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addActionMilestone, completeActionMilestone } from "../../lib/improvement";
import { completeMaintenance, scheduleMaintenance } from "../../lib/equipment-maintenance";
import { decideEvidence, submitEvidence } from "../../lib/accreditation";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

// HOD and leadership writes (LE-010 milestones and the rows that follow). Each call goes through its domain service.
const messages: Record<string, string> = { "milestone-add": "Milestone added.", "milestone-done": "Milestone marked done.",
  "maintenance-schedule": "Service scheduled.", "maintenance-complete": "Service recorded.",
  "evidence-submit": "Evidence sent to the principal.", "evidence-decide": "Decision recorded." };

export async function leadershipAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "milestone-add") await addActionMilestone(current, { action: value("action"), title: value("title"), due: value("due") });
    else if (operation === "milestone-done") await completeActionMilestone(current, value("milestone"));
    else if (operation === "maintenance-schedule") await scheduleMaintenance(current, { item: value("item"), task: value("task"), due: value("due") });
    else if (operation === "maintenance-complete") await completeMaintenance(current, { service: value("service"), outcome: value("outcome"), note: value("note") });
    else if (operation === "evidence-submit") {
      const [kind, source] = String(value("source") ?? "").split(":");
      await submitEvidence(current, { criterion: value("criterion"), claim: value("claim"), kind, source });
    } else if (operation === "evidence-decide") await decideEvidence(current, { evidence: value("evidence"), decision: value("decision"), reason: value("reason") });
    else return { error: "This action is unavailable." };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Leadership write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
