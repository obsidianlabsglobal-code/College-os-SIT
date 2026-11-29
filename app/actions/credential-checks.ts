"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { recordCredentialCheck } from "../../lib/credential-verification";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

const value = (form: FormData, name: string) => { const v = form.get(name); return typeof v === "string" && v.trim() ? v : undefined; };

/** CR-025: the office records its outcome for a presented credential. The checks are recomputed by lib/credential-verification. */
export async function credentialCheckAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    await recordCredentialCheck(current, { code: value(form, "code"), holder: value(form, "holder"), issuer: value(form, "issuer"), kind: value(form, "kind"),
      issuedOn: value(form, "issued"), text: value(form, "text"), requestedBy: value(form, "requested"), outcome: value(form, "outcome"), note: value(form, "note") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Choose an outcome and write a note of up to 1,000 characters." };
    console.error("Credential check failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the record. Refresh to check the current state." };
  }
  revalidatePath("/certificates/verification", "page");
  revalidatePath("/certificates", "page");
  return { message: "Outcome recorded with the checks shown." };
}
