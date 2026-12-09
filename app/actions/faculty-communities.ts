"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { parseDocument } from "../../lib/files";
import { changeFacultyGroup } from "../../lib/faculty-communities";
import { redirect } from "next/navigation";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { groupMessages as messages } from "../communities/messages";

const fields = ["operation", "name", "purpose", "group", "invitee", "decision", "member", "body", "title", "draft", "revision", "comment", "kind", "abstract"] as const;

export async function facultyGroupAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const input = Object.fromEntries(fields.map(name => [name, typeof form.get(name) === "string" ? form.get(name) : undefined]));
  let result;
  try {
    // Posts, new drafts and revisions may carry one private PDF or text file; other forms have no file field.
    const file = ["post", "submit", "revise"].includes(String(input.operation))
      ? await parseDocument(form.get("file")).catch((error: Error) => { throw new WorkflowError(error.message); }) : null;
    result = await changeFacultyGroup(current, input, file);
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(issue => issue.code === "custom")?.message ?? "Check the details and try again." };
    console.error("Faculty group action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/communities");
  // Many of these forms leave the page once the change is saved (an accepted invitation, a released draft), so the
  // page shows the confirmation from a fixed list.
  const operation = String(input.operation);
  const done = result.existing ? (operation === "release" ? "already_released" : "existing") : Object.hasOwn(messages, operation) ? operation : "saved";
  // Invitations are answered and groups created or left from the list; everything else happens inside a group.
  const inGroup = !["create", "respond", "leave"].includes(operation) && z.uuid().safeParse(input.group).success;
  const group = inGroup ? `&group=${input.group}` : "";
  const version = Number.isInteger(result.version) && operation === "release" ? `&version=${result.version}` : "";
  redirect(`/communities?${workspaceQuery(current)}${group}&done=${done}${version}`);
}
