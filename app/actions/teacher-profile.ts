"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addWork, changeWork, removeWork, saveProfile } from "../../lib/faculty-profile";
import { fieldErrors, summary } from "../../lib/field-errors";
import { scope, workspaceQuery } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import { STALE } from "../../lib/workflow-error";
import type { ActionState } from "./workflow";

/** A teacher changes their own profile. The forms for saved things close when the page refreshes, so those answer through ?done=. */
export async function teacherProfileAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role")), operation = String(form.get("operation"));
  const sent = Object.fromEntries([...form].filter((x): x is [string, string] => typeof x[1] === "string"));
  try {
    if (operation === "details") await saveProfile(current, sent);
    else if (operation === "add") await addWork(current, sent, sendKey(form));
    else if (operation === "change") await changeWork(current, sent);
    else if (operation === "remove") await removeWork(current, sent);
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message, fields: error.fields };
    if (error instanceof z.ZodError) { const fields = fieldErrors(error); return { error: fields.item || fields.seen ? STALE : summary(fields), fields }; }
    console.error("Teacher profile write failed", { operation, code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check your profile." };
  }
  revalidatePath("/teacher-profile");
  if (operation === "add") return { message: "Added to your profile." };
  redirect(`/teacher-profile?${workspaceQuery(current)}&done=${operation}${operation === "details" ? "" : "#work"}`);
}
