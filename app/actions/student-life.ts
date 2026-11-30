"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeOfficeDirectory } from "../../lib/office-directory";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = { "office-publish": "Office added to the directory.", "office-withdraw": "Office removed from the directory." };

/** Student-life writes (SL rows). Authorization and validation live in the lib services. */
export async function studentLifeAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const fields = Object.fromEntries([...form].filter(([key]) => !["institution", "role", "operation"].includes(key) && !key.startsWith("$")));
  const [area, verb] = operation.split(/-(.*)/s);
  try {
    if (area === "office") await changeOfficeDirectory(current, { ...fields, operation: verb });
    else return { error: "This action is unavailable." };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Student-life write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/policies");
  return { message: messages[operation] ?? "Saved." };
}
