"use server";

import { revalidatePath } from "next/cache";
import { WorkflowError } from "../../../lib/assignments";
import { checkIn } from "../../../lib/club-checkin";
import { scope } from "../../../lib/scope";
import type { ActionState } from "../../actions/workflow";

export async function checkinAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  try {
    await checkIn(actor, { event: form.get("event"), code: form.get("code") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if ((error as { name?: string }).name === "ZodError") return { error: "This check-in code is incomplete. Scan it again." };
    console.error("Club check-in failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "The check-in could not be confirmed. Refresh and try again." };
  }
  revalidatePath("/clubverse", "layout");
  return { message: "You are checked in. An officer still verifies attendance." };
}
