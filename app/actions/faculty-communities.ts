"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeFacultyGroup } from "../../lib/faculty-communities";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

const fields = ["operation", "name", "purpose", "group", "invitee", "decision", "member", "body", "title", "draft", "revision", "comment"] as const;
const messages: Record<string, string> = {
  create: "Group created.", invite: "Invitation sent.", respond: "Response saved.", remove: "Removed from the group.", leave: "You left the group.",
  post: "Posted.", submit: "Draft sent for review.", revise: "New revision saved.", review: "Review saved.", release: "Released.",
};

export async function facultyGroupAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const input = Object.fromEntries(fields.map(name => [name, typeof form.get(name) === "string" ? form.get(name) : undefined]));
  let result;
  try {
    result = await changeFacultyGroup(current, input);
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the details and try again." };
    console.error("Faculty group action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/communities");
  if (result.existing) return { message: input.operation === "release" ? `Already released as version ${result.version}.` : "Already invited or a member." };
  if (input.operation === "release") return { message: `Released as version ${result.version}.` };
  return { message: messages[String(input.operation)] ?? "Saved." };
}
