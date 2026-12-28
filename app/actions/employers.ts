"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeEmployer } from "../../lib/placement-employers";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// AD-028: office-managed employer records for placement drives. lib/placement-employers.ts owns every check.
const messages: Record<string, string> = { create: "Employer recorded.", update: "Employer details saved.", archive: "Employer archived.", link: "Drive linked to the employer." };

export async function employerAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => { const v = form.get(name); return typeof v === "string" ? v : undefined; };
  if (!messages[operation]) return { error: STALE };
  try {
    await changeEmployer(current, { operation, employer: value("employer"), listing: value("listing"), name: value("name"), sector: value("sector"),
      contactName: value("contactName"), contactEmail: value("contactEmail"), contactPhone: value("contactPhone") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.map(issue => issue.message).find(text => /^Enter\b/.test(text)) ?? "Check the required fields." };
    console.error("Employer write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
