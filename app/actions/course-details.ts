"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { setCourseDetails } from "../../lib/catalog";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

// AGST-005: office records a course's credits and prerequisites.
export async function courseDetailsAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    await setCourseDetails(current, { course: form.get("course"), credits: String(form.get("credits") ?? ""), prerequisites: form.getAll("prerequisites").map(String) });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Enter credits in half steps up to 40, or leave it empty." };
    console.error("Course details failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: "Credits and prerequisites saved." };
}
