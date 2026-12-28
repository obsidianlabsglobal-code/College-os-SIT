"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { scope, workspaceQuery } from "../../lib/scope";
import { assignCover, decideLeave, endCover, recordAbsence, requestLeave, saveLeavePolicy, takeBackLeave } from "../../lib/staff-leave";
import { fieldErrors, summary } from "../../lib/field-errors";
import { sendKey } from "../../lib/send-once";
import { STALE } from "../../lib/workflow-error";
import type { ActionState } from "./workflow";

const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value.trim() : ""; };

// Staff leave and class cover. Each write goes through lib/staff-leave.ts; the page then shows
// the result with the ?done= notice, because the form that was used is gone after the refresh.
export async function leaveAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const query = workspaceQuery(current);
  const operation = form.get("operation");
  let destination: string;
  try {
    if (operation === "request") {
      await requestLeave(current, { kind: text(form, "kind"), from: text(form, "from"), to: text(form, "to") || text(form, "from"),
        halfDay: form.get("half") === "on", reason: text(form, "reason") }, sendKey(form));
      destination = `/leave?${query}&done=requested`;
    } else if (operation === "take-back") {
      await takeBackLeave(current, { leave: form.get("leave") });
      destination = `/leave?${query}&done=withdrawn`;
    } else if (operation === "decide") {
      const state = await decideLeave(current, { leave: form.get("leave"), decision: form.get("decision"), note: text(form, "note") });
      destination = `/leave?${query}&done=${state}`;
    } else if (operation === "absence") {
      const leave = await recordAbsence(current, { teacher: text(form, "teacher"), date: text(form, "date"), halfDay: form.get("half") === "on", reason: text(form, "reason") });
      destination = `/leave/cover?${query}&leave=${leave}&done=absence`;
    } else if (operation === "cover") {
      await assignCover(current, { leave: form.get("leave"), session: form.get("session"), substitute: text(form, "substitute") });
      destination = `/leave/cover?${query}&leave=${form.get("leave")}&done=covered`;
    } else if (operation === "uncover") {
      await endCover(current, { session: form.get("session") });
      destination = `/leave/cover?${query}&leave=${form.get("leave")}&done=uncovered`;
    } else if (operation === "policy") {
      await saveLeavePolicy(current, { revision: Number(form.get("revision")), principalAfter: Number(form.get("after")),
        kinds: text(form, "kinds").split("\n").map(kind => kind.trim()).filter(Boolean) });
      destination = `/leave?${query}&done=policy`;
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message, fields: error.fields };
    if (error instanceof z.ZodError) { const fields = fieldErrors(error, { halfDay: "half", principalAfter: "after" });
      if (!text(form, "to") && fields.from) delete fields.to;  // the last day may stay empty, so only the first day is missing
      return { error: summary(fields), fields }; }
    console.error("Leave write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "We could not confirm this. What you typed is still here. Press the button again; nothing is sent twice." };
  }
  revalidatePath("/", "layout");
  redirect(destination);
}
