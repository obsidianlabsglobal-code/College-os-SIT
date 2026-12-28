"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { addDeskMember, advanceRequest, assignRequest, createRequest, draftNotice, publishNotice, removeDeskMember, requestCategories, rerouteRequest, setRequestRoute, takeBackRequest, withdrawNotice } from "../../lib/connected";
import { WorkflowError } from "../../lib/assignments";
import { fieldErrors, summary } from "../../lib/field-errors";
import { scope, workspaceQuery } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import { STALE } from "../../lib/workflow-error";
import { parseDocuments } from "../../lib/files";
import type { ActionState } from "./workflow";

const words = (empty: string, most: number) => z.string(empty).trim().min(1, empty).max(most, `Use at most ${most.toLocaleString("en-IN")} letters.`);
const noticeInput = z.object({ audience: z.string("Choose who should read it.").regex(/^(college|department|offering|section|building)(?::(.{1,120}))?$/, "Choose who should read it."),
  title: words("Give the notice a title.", 160), body: words("Write the notice.", 8000), kind: z.enum(["general","operational"]),
  expires: z.iso.date("Choose the last day to show it.").optional() });
const requestInput = z.object({ description: words("Say what you need and why.", 4000), category: z.enum(requestCategories, "Choose the kind of request.") });

export async function connected(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"),form.get("role"));
  let message = "Saved.", after: string | undefined;
  try {
    switch (form.get("operation")) {
      case "draft-notice": {
        // Audience: "college", "department:<id>", "offering:<id>", "section:<id>" or "building:<name>". The service checks who may use it.
        const typed = noticeInput.parse({ audience: form.get("audience") ?? "college", title: form.get("title") ?? undefined, body: form.get("body") ?? undefined,
          kind: form.get("kind") ?? "general", expires: form.get("expires") || undefined });
        const [, to, value] = typed.audience.match(/^([a-z]+)(?::(.*))?$/)!, draft = form.get("draft-only") === "on";
        const files = await parseDocuments(form.getAll("files"),3).catch((error: Error) => { throw new WorkflowError(error.message, { files: error.message }); });
        // Posted straight away unless the author asked to keep it as a draft (8 Dec: drafts went unnoticed).
        await draftNotice(current,typed.title,typed.body,
          to === "department" || to === "offering" ? z.uuid().parse(value) : undefined,
          { kind: typed.kind, expires: typed.expires, building: to === "building" ? value : undefined, section: to === "section" ? z.uuid().parse(value) : undefined,
            forGuardians: form.get("for-guardians") === "on", files }, { key: sendKey(form), publish: !draft });
        message = draft ? "Saved as a draft. Nobody can read it until you publish it." : "Posted. People can read it now. You can withdraw it from the list if something is wrong.";
        break;
      }
      case "publish-notice":
        await publishNotice(current,z.uuid().parse(form.get("id")));
        break;
      case "withdraw-notice":
        await withdrawNotice(current,z.uuid().parse(form.get("id")));
        after = `/notices?${workspaceQuery(current)}&done=withdrawn`;
        break;
      case "create-request": {
        const typed = requestInput.parse({ description: form.get("description") ?? undefined, category: form.get("category") || "enrollment_letter" });
        await createRequest(current,typed.description,typed.category,sendKey(form));
        message = "Sent to the office. It is in Your requests with where it stands. You can take it back until somebody takes it up.";
        break;
      }
      case "take-back-request":
        await takeBackRequest(current,z.uuid().parse(form.get("id")));
        after = `/requests?${workspaceQuery(current)}&done=taken-back`;
        break;
      // OP-012: desks, routing and moving a request to another desk.
      case "desk-add":
        await addDeskMember(current,{ desk: form.get("desk"), account: form.get("account") });
        break;
      case "desk-remove":
        await removeDeskMember(current,form.get("id"));
        break;
      case "desk-route":
        await setRequestRoute(current,{ category: form.get("category"), desk: form.get("desk") });
        break;
      case "reroute-request":
        await rerouteRequest(current,{ id: form.get("id"), desk: form.get("desk") });
        break;
      case "advance-request":
        await advanceRequest(current,z.uuid().parse(form.get("id")),
          z.enum(["in_progress","resolved","declined"]).parse(form.get("status")),
          z.string().trim().max(4000).optional().parse(form.get("outcome") ?? undefined));
        break;
      case "assign-request":
        await assignRequest(current,z.uuid().parse(form.get("id")),z.string().trim().min(1).max(200).parse(form.get("assignee")));
        break;
      default:
        throw new WorkflowError(STALE);
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message, fields: error.fields };
    if (error instanceof z.ZodError) { const fields = fieldErrors(error); return { error: summary(fields), fields }; }
    console.error("Campus workflow write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "We could not confirm this. What you typed is still here. Press the button again; nothing is sent twice." };
  }
  revalidatePath("/", "layout");
  // The button leaves with the record's old state, so the page says it.
  if (after) redirect(after);
  return { message };
}
