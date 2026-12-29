"use server";

import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { fieldErrors, summary } from "../../lib/field-errors";
import { endOutsideKey, makeOutsideKey } from "../../lib/outside-key";
import { scope } from "../../lib/scope";

export type OutsideKeyState = { error?: string; message?: string; key?: string };

/** Makes or takes back a key for other software. A new key is in this one answer and nowhere else (lib/outside-key.ts). */
export async function outsideKeyAction(_state: OutsideKeyState, form: FormData): Promise<OutsideKeyState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    if (form.get("operation") === "take-back") {
      await endOutsideKey(current, form.get("id"));
      revalidatePath("/admin/software");
      return { message: "Taken back. It no longer works." };
    }
    if (form.get("operation") !== "make") return { error: "Choose what to do." };
    const key = await makeOutsideKey(current, { name: form.get("name") ?? "", draft: form.get("draft") === "on" });
    revalidatePath("/admin/software");
    return { key };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof ZodError) return { error: summary(fieldErrors(error)) };
    console.error("Key for other software failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
}
