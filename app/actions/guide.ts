"use server";

import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { revalidatePath } from "next/cache";
import { hideFirstSteps, saveWalkthrough } from "../../lib/guide";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

/** ID-017: record that the member finished, skipped or turned off the walkthrough. False when it could not be saved. */
export async function walkthroughAction(institution: string, role: string, outcome: string) {
  const current = await scope(institution, role);
  try {
    await saveWalkthrough(current, { outcome });
    return true;
  } catch (error) {
    if (!(error instanceof WorkflowError || error instanceof z.ZodError)) console.error("Walkthrough save failed", { code: (error as { code?: string }).code ?? "unknown" });
    return false;
  }
}

/** Hide the "Start here" card on Today for good in this role; the page refreshes without it. */
export async function hideFirstStepsAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    await hideFirstSteps(current, { hide: true });
  } catch (error) {
    if (!(error instanceof WorkflowError || error instanceof z.ZodError)) console.error("Hiding first steps failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not hide this. Try again." };
  }
  revalidatePath("/");
  return { message: "Hidden." };
}
