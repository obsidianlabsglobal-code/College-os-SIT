"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { cancelEquipmentRequest, changeLifecycle, decideDisposal, decideEquipmentRequest, endorseEquipmentRequest, handOverEquipment, requestEquipment } from "../../lib/equipment";
import { scope } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// OP-003 / OP-005: equipment requests, hand-over and the equipment lifecycle.
const messages: Record<string, string> = { request: "Request sent.", endorse: "Recorded for the office.", decide: "Decision recorded.", "hand-over": "Handed over. The loan is open.",
  cancel: "Request cancelled.", lifecycle: "Equipment record updated.", disposal: "Decision recorded." };

export async function equipmentAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "request") await requestEquipment(current, { item: value("item"), purpose: value("purpose"), from: value("from"), to: value("to"), supervisor: value("supervisor") }, sendKey(form));
    else if (operation === "endorse") await endorseEquipmentRequest(current, { request: value("request"), decision: value("decision"), reason: value("reason") });
    else if (operation === "decide") await decideEquipmentRequest(current, { request: value("request"), decision: value("decision"), reason: value("reason") });
    else if (operation === "hand-over") await handOverEquipment(current, value("request"));
    else if (operation === "cancel") await cancelEquipmentRequest(current, value("request"));
    else if (operation === "lifecycle") await changeLifecycle(current, { item: value("item"), to: value("to"), reason: value("reason") });
    else if (operation === "disposal") await decideDisposal(current, { change: value("change"), decision: value("decision"), reason: value("reason") });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.some(i => i.message.startsWith("The return date")) ? "The return date must be on or after the start." : "Check the required fields." };
    console.error("Equipment write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
