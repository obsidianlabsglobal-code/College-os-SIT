"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { reconcileStudentList } from "../../lib/import-reconciliation";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

/** ID-012: compare an outside system's student list with the college's students. Read and report only. */
export async function reconcileAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const file = form.get("file");
  const text = file instanceof File && file.size ? await file.text() : String(form.get("csv") ?? "");
  let id: string;
  try {
    id = await reconcileStudentList(current, text, { system: String(form.get("source_system") ?? ""), authorizedBy: String(form.get("authorized_by") ?? "") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "The file could not be read as CSV." };
    console.error("Reconciliation failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not save the comparison. Refresh to check the current record." };
  }
  redirect(`/admin/reconcile?${workspaceQuery(current)}&run=${id}`);
}
