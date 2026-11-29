"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { changeGrant, changeGrantCall } from "../../lib/research-grants";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = {
  "call-create": "Call recorded.", "call-withdraw": "Call withdrawn.", create: "Draft application created.", edit: "Draft saved.",
  "add-line": "Budget line added.", "remove-line": "Budget line removed.", submit: "Sent to the department head.", withdraw: "Application withdrawn.",
  approve: "Approval recorded.", return: "Returned to the applicant as a draft.", award: "Funder's award recorded.", "not-award": "Funder's decision recorded.",
};

/** Grant calls and applications. Policy and transitions live in lib/research-grants.ts. */
export async function grantAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const fields = Object.fromEntries([...form.entries()].filter(([, entry]) => typeof entry === "string" && entry !== ""));
  try {
    if (operation === "call-create" || operation === "call-withdraw") await changeGrantCall(actor, { ...fields, operation: operation.slice(5) });
    else await changeGrant(actor, { ...fields, operation });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields. Amounts are whole rupees." };
    console.error("Grant write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
  revalidatePath("/growth");
  return { message: messages[operation] };
}
