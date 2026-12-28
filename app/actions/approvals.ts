"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { grantApprovalRule, revokeApprovalRule } from "../../lib/approval-rules";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

/** AD-016: lend or revoke a delegation rule. Authority and validation live in lib/approval-rules.ts. */
export async function approvalRuleAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "rule-grant") await grantApprovalRule(current, { kind: value("kind"), delegate: value("delegate"), days: value("days"), reason: value("reason"), department: value("department") });
    else if (operation === "rule-revoke") await revokeApprovalRule(current, value("rule"));
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Choose a person, a number of days from 1 to 180 and a reason." };
    console.error("Approval rule write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: operation === "rule-grant" ? "Rule lent until its expiry." : "Rule revoked." };
}
