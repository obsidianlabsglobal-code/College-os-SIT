"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeAdoption } from "../../lib/adoption";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

// ID-013: adoption decisions, owner confirmation, staff training and staff help requests.
const messages: Record<string, string> = { decide: "Decision recorded. It waits for the owner to confirm it.", confirm: "Thank you. You confirmed this decision.",
  session: "Training session recorded. The people invited see it on their App use in the college page.", attendance: "Attendance saved.",
  request: "Request sent. The office will reply here.", answer: "Reply saved. The person sees it on their App use in the college page." };

export async function adoptionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const text = (name: string) => String(form.get(name) ?? "");
  try {
    await changeAdoption(current, { operation, area: text("area"), choice: text("choice"), system: text("system"), owner: text("owner"), reason: text("reason"),
      decision: text("decision"), topic: text("topic"), day: text("day"), runBy: text("runBy"), members: form.getAll("members").map(String),
      session: text("session"), member: text("member"), attendance: text("attendance"), body: text("body"), request: text("request"), answer: text("answer") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: operation === "session" ? "Check the topic, date, who ran it and at least one person invited."
      : operation === "decide" ? "Choose the area, the decision and the owner, and give a reason." : "Check the details and try again." };
    console.error("Adoption action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/admin/adoption");
  revalidatePath("/admin/pilot-health");
  revalidatePath("/adoption");
  // The confirm button leaves with the decision it confirmed, so the page shows the result from ?done=confirm.
  if (operation === "confirm") redirect(`/adoption?${workspaceQuery(current)}&done=confirm`);
  return { message: messages[operation] ?? "Saved." };
}
