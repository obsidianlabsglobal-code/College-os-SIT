"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeCollaboration } from "../../lib/faculty-collaboration";
import { redirect } from "next/navigation";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

const text = (form: FormData, name: string) => {
  const value = form.get(name);
  return typeof value === "string" ? value : undefined;
};

export async function collaborationAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  // The share form sends the item as "kind:id" from one list.
  const [kind, item] = (text(form, "item") ?? "").split(":");
  let result;
  try {
    result = await changeCollaboration(current, {
      operation: text(form, "operation"), kind, item, collaborator: text(form, "collaborator"), note: text(form, "note"),
      share: text(form, "share"), decision: text(form, "decision"), reason: text(form, "reason"),
    });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the details and try again." };
    console.error("Collaboration action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/collaboration");
  // Decided and revoked shares leave the page, taking their form with them, so the page shows the confirmation.
  const done = result.existing ? "existing" : text(form, "operation") === "decide" ? (result.state === "active" ? "approved" : "declined") : result.state;
  redirect(`/collaboration?${workspaceQuery(current)}&done=${encodeURIComponent(done)}`);
}
