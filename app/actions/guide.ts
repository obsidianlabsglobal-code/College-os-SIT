"use server";

import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { saveWalkthrough } from "../../lib/guide";
import { scope } from "../../lib/scope";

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
