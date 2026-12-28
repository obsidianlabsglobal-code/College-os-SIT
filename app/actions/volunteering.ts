"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { closeActivity, logHours, publishActivity, reviewHours } from "../../lib/volunteering";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = {
  "activity-publish": "Activity published. Students can now find it.", "activity-close": "Activity closed to new hours.",
  "hours-log": "Hours sent to the coordinator.", "hours-review": "Review recorded.",
};

/** Volunteering writes. Policy lives in lib/volunteering.ts. */
export async function volunteeringAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) ?? undefined;
  try {
    switch (operation) {
      case "activity-publish": await publishActivity(actor, { title: value("title"), description: value("description"), location: value("location"),
        starts: value("starts"), ends: value("ends"), club: value("club"), coordinator: value("coordinator") }); break;
      case "activity-close": await closeActivity(actor, { activity: value("activity") }); break;
      case "hours-log": await logHours(actor, { activity: value("activity"), served: value("served"), hours: value("hours"), summary: value("summary") }); break;
      case "hours-review": await reviewHours(actor, { entry: value("entry"), decision: value("decision"), note: value("note") ?? "" }); break;
      default: return { error: STALE };
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(issue => issue.code === "custom")?.message ?? "Check the required fields." };
    console.error("Volunteering write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
  revalidatePath("/volunteering");
  revalidatePath("/profile");
  return { message: messages[operation] };
}
