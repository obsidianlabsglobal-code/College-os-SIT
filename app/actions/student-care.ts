"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addProctorMeeting, saveProctorSummary } from "../../lib/proctor-diary";
import { cancelParentMeeting, editParentMeeting, recordParentMeetingOutcome, scheduleParentMeeting } from "../../lib/parent-teacher";
import { addRaggingNote, changeCommittee, closeRaggingReport, recordUndertaking, reportRagging, revealRaggingReporter } from "../../lib/anti-ragging";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = {
  "diary-meeting": "Meeting saved with today’s attendance and marks.", "diary-summary": "Semester summary saved.",
  "ptm-schedule": "Meeting scheduled. Students in the section see it on Today.", "ptm-outcome": "Outcome saved.",
  "ptm-edit": "Meeting changed. Students in the section see the new details.",
  "ragging-report": "Thank you for telling us. Your report has reached the anti-ragging committee.",
  "committee-add": "Added to the committee.", "committee-remove": "Removed from the committee.", "ragging-note": "Note added.", undertaking: "Undertaking status saved.",
};
// Forms that disappear once the page refreshes confirm through ?done= on the page they return to.
const leaves: Record<string, string> = { "ragging-close": "closed", "ragging-reveal": "revealed" };

export async function studentCareAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) ?? undefined;
  try {
    if (operation === "diary-meeting") await addProctorMeeting(current, { assignment: value("assignment"), met_on: value("met_on"), topic: value("topic"),
      agreed_action: value("agreed_action"), parent_contact: value("parent_contact") });
    else if (operation === "diary-summary") await saveProctorSummary(current, { assignment: value("assignment"), semester: value("semester"), summary: value("summary") });
    else if (operation === "ptm-schedule") await scheduleParentMeeting(current, { section: value("section"), date: value("date"), time: value("time"),
      place: value("place"), agenda: value("agenda") });
    else if (operation === "ptm-edit") await editParentMeeting(current, { meeting: value("meeting"), date: value("date"), time: value("time"),
      place: value("place"), agenda: value("agenda") });
    else if (operation === "ptm-cancel") await cancelParentMeeting(current, { meeting: value("meeting"), reason: value("reason") });
    else if (operation === "ptm-outcome") await recordParentMeetingOutcome(current, { meeting: value("meeting"), student: value("student"),
      status: value("status"), note: value("note") });
    else if (operation === "ragging-report") await reportRagging(current, { what_happened: value("what_happened"), where_when: value("where_when"),
      anonymous: form.get("anonymous") === "yes" });
    else if (operation === "committee-add") await changeCommittee(current, { operation: "add", account: value("account") });
    else if (operation === "committee-remove") await changeCommittee(current, { operation: "remove", member: value("member") });
    else if (operation === "ragging-note") await addRaggingNote(current, { report: value("report"), body: value("body") });
    else if (operation === "ragging-close") await closeRaggingReport(current, { report: value("report"), outcome: value("outcome") });
    else if (operation === "ragging-reveal") await revealRaggingReporter(current, { report: value("report"), reason: value("reason") });
    else if (operation === "undertaking") await recordUndertaking(current, { student: value("student"), submitted: value("submitted"),
      submitted_on: value("submitted_on") || undefined });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(issue => !issue.message.startsWith("Invalid") && !issue.message.startsWith("Too"))?.message ?? "Check the required fields." };
    console.error("Student care write failed", { operation, code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  if (operation === "ptm-cancel") redirect(`/mentoring/ptm?${workspaceQuery(current)}&done=cancelled`);
  if (leaves[operation]) redirect(`/cases/anti-ragging?${workspaceQuery(current)}&done=${leaves[operation]}`);
  return { message: messages[operation] };
}
