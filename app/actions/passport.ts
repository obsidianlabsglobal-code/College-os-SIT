"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { issuePassport, revokePassport } from "../../lib/passport";
import { redirect } from "next/navigation";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// INV-012: the student issues or revokes a passport. The link is shown once in the confirmation message; only its
// fingerprint is stored.
export async function passportAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  let message = "Saved.", revoked = false;
  try {
    if (form.get("operation") === "issue") {
      const issued = await issuePassport(current, {
        purpose: form.get("purpose"), days: form.get("days"), showName: form.get("showName") === "yes",
        items: form.getAll("item").filter(value => typeof value === "string"), request: form.get("request"),
      });
      const origin = process.env.BETTER_AUTH_URL ? new URL(process.env.BETTER_AUTH_URL).origin : "";
      message = `Passport issued. Copy this link now; it is shown only once: ${origin}/passport/${issued.token}`;
    } else if (form.get("operation") === "revoke") {
      await revokePassport(current, { passport: form.get("passport") });
      revoked = true;
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) {
      const first = error.issues[0]?.message;
      return { error: first && !/^(Invalid|Expected|Too)/.test(first) ? first : "Check the details and try again." };
    }
    console.error("Passport action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/passport");
  // The revoke button leaves with the active passport, so the page shows the confirmation.
  if (revoked) redirect(`/passport?${workspaceQuery(current)}&done=revoked`);
  return { message };
}
