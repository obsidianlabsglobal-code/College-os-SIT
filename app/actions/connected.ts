"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { addDeskMember, advanceRequest, assignRequest, createRequest, draftNotice, publishNotice, removeDeskMember, requestCategories, rerouteRequest, setRequestRoute } from "../../lib/connected";
import { WorkflowError } from "../../lib/assignments";
import { scope } from "../../lib/scope";
import { parseDocuments } from "../../lib/files";
import type { ActionState } from "./workflow";

export async function connected(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"),form.get("role"));
  try {
    switch (form.get("operation")) {
      case "draft-notice": {
        // Audience: "college", "department:<id>", "offering:<id>", "section:<id>" or "building:<name>". The service checks who may use it.
        const [, to, value] = z.string().regex(/^(college|department|offering|section|building)(?::(.{1,120}))?$/).parse(form.get("audience") ?? "college")
          .match(/^([a-z]+)(?::(.*))?$/)!;
        const id = await draftNotice(current,z.string().trim().min(1).max(160).parse(form.get("title")),
          z.string().trim().min(1).max(8000).parse(form.get("body")),
          to === "department" || to === "offering" ? z.uuid().parse(value) : undefined,
          { kind: z.enum(["general","operational"]).parse(form.get("kind") ?? "general"), expires: z.iso.date().optional().parse(form.get("expires") || undefined),
            building: to === "building" ? z.string().trim().min(1).max(120).parse(value) : undefined,
            section: to === "section" ? z.uuid().parse(value) : undefined,
            forGuardians: form.get("for-guardians") === "on",
            files: await parseDocuments(form.getAll("files"),3).catch((error: Error) => { throw new WorkflowError(error.message); }) });
        // Publish straight away unless the author asked to keep it as a draft (8 Dec: drafts went unnoticed).
        if (form.get("draft-only") !== "on") await publishNotice(current,id);
        break;
      }
      case "publish-notice":
        await publishNotice(current,z.uuid().parse(form.get("id")));
        break;
      case "create-request":
        await createRequest(current,z.string().trim().min(1).max(4000).parse(form.get("description")),
          z.enum(requestCategories).parse(form.get("category") || "enrollment_letter"));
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
        throw new WorkflowError("This action is unavailable.");
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the form and try again." };
    console.error("Campus workflow write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "The service could not confirm the change. Refresh to check its status." };
  }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}
