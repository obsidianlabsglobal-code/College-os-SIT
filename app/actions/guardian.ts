"use server";

import { revalidatePath } from "next/cache";
import { WorkflowError } from "../../lib/assignments";
import {
  acceptGuardianInvitation, cancelGuardianMeeting, checkGuardianIdentity, confirmGuardianLink, decideGuardianMeeting, endGuardianLink, grantGuardianAccess,
  inviteGuardian, leaveGuardianLink, raiseGuardianRequest, recordGuardianMeeting, recordGuardianPolicyApproval, recordGuardianRelationship,
  replyToGuardian, requestGuardianMeeting, revokeGuardianGrant, sendGuardianMessage, withdrawGuardianPolicy,
} from "../../lib/guardian";
import { account, scope } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import type { ActionState } from "./workflow";

const text = (form: FormData, key: string) => { const value = form.get(key); return typeof value === "string" ? value : undefined; };

function failure(error: unknown): ActionState {
  if (error instanceof WorkflowError) return { error: error.message };
  if ((error as Error).name === "ZodError") return { error: "Check the form and try again." };
  console.error("Guardian access change failed", { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "The service could not confirm the change. Refresh to check its status." };
}

/** GU-001 to GU-011 inside a college workspace: the office's switch and checks, the student's links and grants, teachers' replies. */
export async function guardianWorkspace(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  let message: string;
  try {
    switch (form.get("operation")) {
      case "approve-policy":
        await recordGuardianPolicyApproval(current, { approvedBy: text(form, "approved-by"), approvedOn: text(form, "approved-on"),
          version: text(form, "version"), reference: text(form, "reference") });
        message = "Approval recorded. Guardian access is on.";
        break;
      case "withdraw-policy":
        await withdrawGuardianPolicy(current, { reason: text(form, "reason") });
        message = "Guardian access is off.";
        break;
      case "record-relationship":
        await recordGuardianRelationship(current, { student: text(form, "student"), email: text(form, "email"), relationship: text(form, "relationship") });
        message = "Relationship recorded. The student must confirm it.";
        break;
      case "check-identity":
        await checkGuardianIdentity(current, { link: text(form, "link"), evidence: text(form, "evidence"), outcome: text(form, "outcome") });
        message = "Identity check recorded.";
        break;
      case "invite":
        await inviteGuardian(current, { email: text(form, "email"), relationship: text(form, "relationship") });
        message = "Invitation saved. Ask your guardian to sign in with that email.";
        break;
      case "confirm":
        await confirmGuardianLink(current, text(form, "link"));
        message = "Relationship confirmed.";
        break;
      case "end-link":
        await endGuardianLink(current, text(form, "link"));
        message = "Link ended. Nothing more is shared.";
        break;
      case "grant":
        if (!form.getAll("types").length) return { error: "Choose at least one thing to share." };
        await grantGuardianAccess(current, { link: text(form, "link"), types: form.getAll("types").map(String),
          categories: form.getAll("categories").map(String), purpose: text(form, "purpose"), days: text(form, "days") });
        message = "Access granted.";
        break;
      case "revoke":
        await revokeGuardianGrant(current, text(form, "grant"));
        message = "Access revoked. Your guardian can no longer see it.";
        break;
      case "reply":
        await replyToGuardian(current, { link: text(form, "link"), body: text(form, "body") });
        message = "Reply sent.";
        break;
      case "decide-meeting":
        await decideGuardianMeeting(current, { meeting: text(form, "meeting"), decision: text(form, "decision"),
          place: text(form, "place") || undefined, note: text(form, "note") || undefined });
        message = "Meeting answered.";
        break;
      case "record-meeting":
        await recordGuardianMeeting(current, { meeting: text(form, "meeting"), held: text(form, "held") === "yes" });
        message = "Meeting recorded.";
        break;
      default:
        return { error: "Check the form and try again." };
    }
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/guardians");
  return { message };
}

/** The guardian's own actions, as the signed-in account only (never a college workspace). */
export async function guardianSelf(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account();
  const actor = { id: user.id, email: user.email };
  let message: string;
  try {
    switch (form.get("operation")) {
      case "accept":
        await acceptGuardianInvitation(actor, { link: text(form, "link"), name: text(form, "name") });
        message = "Accepted. The college office will check your identity next.";
        break;
      case "leave":
        await leaveGuardianLink(actor, text(form, "link"));
        message = "You have left this link.";
        break;
      case "raise-request":
        await raiseGuardianRequest(actor, { link: text(form, "link"), category: text(form, "category"), description: text(form, "description") }, sendKey(form));
        message = "Request sent to the college office.";
        break;
      case "message":
        await sendGuardianMessage(actor, { link: text(form, "link"), faculty: text(form, "faculty"), body: text(form, "body") });
        message = "Message sent.";
        break;
      case "request-meeting":
        await requestGuardianMeeting(actor, { link: text(form, "link"), faculty: text(form, "faculty"), topic: text(form, "topic"), at: text(form, "at") });
        message = "Meeting requested.";
        break;
      case "cancel-meeting":
        await cancelGuardianMeeting(actor, { link: text(form, "link"), meeting: text(form, "meeting") });
        message = "Meeting cancelled.";
        break;
      default:
        return { error: "Check the form and try again." };
    }
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/guardian", "layout");
  return { message };
}
