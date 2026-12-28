"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeAlumni, changeAlumniRequest } from "../../lib/alumni";
import { changeChallenge, changeProposal } from "../../lib/industry-challenges";
import { changeCollaboration } from "../../lib/industry-collaboration";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// CR-021 / CR-026 / CR-027: one server action for the industry, alumni and collaboration forms on the Careers page.
const messages: Record<string, string> = {
  "partner-add": "Partner recorded.", "challenge-create": "Brief saved as a draft.", "challenge-publish": "Brief published to eligible students.",
  "challenge-close": "Brief closed.", "proposal-decide": "Decision recorded.", "proposal-start": "Proposal started. Share the join code with teammates.",
  "proposal-join": "You joined the proposal.", "proposal-leave": "You left the proposal.", "proposal-save": "Draft saved.", "proposal-submit": "Proposal submitted.",
  "proposal-withdraw": "Proposal withdrawn.", "alumni-add": "Alum recorded.", "alumni-withdraw-consent": "Consent withdrawn. Their offers are closed.",
  "offer-create": "Offer saved as a draft.", "offer-approve": "Offer approved and listed for students.", "offer-close": "Offer closed.",
  "request-decide": "Pairing decision recorded.", "alumni-request": "Request sent to the office.", "alumni-request-withdraw": "Request withdrawn.",
  "collab-propose": "Collaboration sent to the principal.", "collab-decide": "Decision recorded.", "collab-close": "Collaboration closed.",
  "participant-invite": "Invitation recorded. The student decides whether to take part.", share: "Disclosure recorded in the log.",
  "participant-respond": "Answer recorded.", "participant-withdraw": "You withdrew your consent.",
};

export async function industryAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const fields = Object.fromEntries([...form.entries()].filter(([name]) => !["institution", "role", "kinds"].includes(name)).map(([k, v]) => [k, String(v)]));
  const value = (name: string) => fields[name] || undefined;
  try {
    if (["partner-add", "challenge-create", "challenge-publish", "challenge-close", "proposal-decide"].includes(operation)) await changeChallenge(current, fields);
    else if (operation === "proposal-save" || operation === "proposal-submit")
      await changeProposal(current, { operation: "proposal-save", proposal: value("proposal"), title: fields.title ?? "", summary: fields.summary ?? "", submit: operation === "proposal-submit" });
    else if (operation.startsWith("proposal-")) await changeProposal(current, fields);
    else if (operation === "alumni-request") await changeAlumniRequest(current, { operation: "request", offer: value("offer"), note: fields.note ?? "" });
    else if (operation === "alumni-request-withdraw") await changeAlumniRequest(current, { operation: "request-withdraw", offer: value("offer") });
    else if (["alumni-add", "alumni-withdraw-consent", "offer-create", "offer-approve", "offer-close", "request-decide"].includes(operation)) await changeAlumni(current, fields);
    else if (operation === "collab-propose") await changeCollaboration(current, { ...fields, kinds: form.getAll("kinds").map(String) });
    else if (operation === "share") await changeCollaboration(current, { ...fields, student: value("student"), proposal: value("proposal") });
    else if (operation === "participant-respond") await changeCollaboration(current, { operation, collaboration: value("collaboration"), consent: fields.consent === "yes" });
    else if (["collab-decide", "collab-close", "participant-invite", "participant-withdraw"].includes(operation)) await changeCollaboration(current, fields);
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields and their lengths." };
    console.error("Industry write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/careers");
  return { message: messages[operation] ?? "Saved." };
}
