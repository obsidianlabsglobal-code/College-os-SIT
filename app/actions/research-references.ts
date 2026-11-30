"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeResearchReference } from "../../lib/faculty-records";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

// AGFT-010: the project lead adds or removes a reference.
export async function researchReferenceAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  try {
    await changeResearchReference(current, operation === "remove" ? { operation, reference: form.get("reference") }
      : { operation, project: form.get("project"), citation: String(form.get("citation") ?? ""), link: String(form.get("link") ?? "") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Enter the citation, and a web address starting with https:// if you add one." };
    console.error("Research reference failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the project." };
  }
  revalidatePath("/", "layout");
  return { message: operation === "remove" ? "Reference removed." : "Reference added." };
}
