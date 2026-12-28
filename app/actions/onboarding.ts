"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { usnMessage } from "../../lib/usn";
import { phoneMessage } from "../../lib/phone";
import { applyStudentImport, applyTeacherImport, previewStudentImport, previewTeacherImport } from "../../lib/roster-import";
import { decideJoinRequests, requestToJoin, undoApproval } from "../../lib/student-admission";
import { decideStaffRequests, requestStaffJoin, staffJoinRole } from "../../lib/staff-join";
import { acceptNotice, setConsentRequired } from "../../lib/consent";
import { rollSheetHref } from "../../lib/roll-entry";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { STALE } from "../../lib/workflow-error";
import type { ActionState } from "./workflow";

const fail = (error: unknown, fallback = "Check the required fields."): ActionState => {
  if (error instanceof WorkflowError) return { error: error.message, fields: error.fields };
  // A USN the server could not read gets its own plain message, not the generic one.
  if (error instanceof z.ZodError) return { error: error.issues.some(i => i.path[0] === "usn") ? usnMessage : error.issues.some(i => i.path[0] === "phone") ? phoneMessage : fallback };
  console.error("Onboarding write failed", { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "We could not confirm this. Press the button again, or refresh to see what is saved. Nothing is done twice." };
};

/** ID-012: where the list came from and who in the college authorized it, as typed on the form. */
const sourceFields = (form: FormData) => ({ system: String(form.get("source_system") ?? ""), authorizedBy: String(form.get("authorized_by") ?? "") });

/** ID-012: preview a teacher CSV (a file or pasted text); nothing but the preview is stored. */
export async function previewImportAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const file = form.get("file");
  const text = file instanceof File && file.size ? await file.text() : String(form.get("csv") ?? "");
  let id: string;
  try { id = (await previewTeacherImport(current, text, sourceFields(form))).id; } catch (error) { return fail(error, "The file could not be read as CSV."); }
  redirect(`/admin/roster-import?${workspaceQuery(current)}&import=${id}`);
}

export async function applyImportAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    const added = await applyTeacherImport(current, form.get("import"));
    revalidatePath("/", "layout");
    return { message: `${added} ${added === 1 ? "teacher" : "teachers"} added. They can now sign in with an email code.` };
  } catch (error) { return fail(error); }
}

export async function requestJoinAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account();
  const value = (name: string) => { const v = form.get(name); return typeof v === "string" && v.trim() ? v : undefined; };
  try {
    await requestToJoin({ id: user.id, email: user.email, emailVerified: !!(user as { emailVerified?: boolean }).emailVerified, name: user.name },
      { institution: value("institution"), name: value("name"), usn: value("usn"), semester: value("semester"), section: value("section"), phone: value("phone") });
  } catch (error) { return fail(error, "Check your USN (letters and digits), semester, section and phone."); }
  revalidatePath("/join/student");
  return { message: "Request sent. Your class mentor or a teacher of your section will check it." };
}

export async function decideJoinAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const requests = form.getAll("request").map(String);
  const decision = form.get("decision") === "rejected" ? "rejected" : "approved";
  if (!requests.length) return { error: "Select at least one request." };
  if (requests.length > 300) return { error: `You selected ${requests.length} students. Decide up to 300 at a time, for example one class at a time.` };
  try {
    const result = await decideJoinRequests(current, { requests, decision, reason: String(form.get("reason") ?? "").trim() || undefined });
    revalidatePath("/", "layout");
    return { message: decided(result, decision, "student", "students") };
  } catch (error) { return fail(error); }
}
const decided = ({ done, already }: { done: number; already: number }, decision: string, one: string, many: string) =>
  [done || !already ? `${done} ${done === 1 ? one : many} ${decision}.` : "", already ? `${already} ${already === 1 ? "was" : "were"} already ${decision}.` : ""].filter(Boolean).join(" ");

export async function undoApprovalAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try { await undoApproval(current, { request: form.get("request") }); } catch (error) { return fail(error); }
  revalidatePath("/", "layout");
  redirect(`/approvals/students?${workspaceQuery(current)}&done=undone`);
}

export async function acceptNoticeAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try { await acceptNotice(current, form.get("version")); } catch (error) { return fail(error); }
  redirect(`/?${workspaceQuery(current)}`);
}

export async function consentRequiredAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try { await setConsentRequired(current, form.get("required") === "true"); } catch (error) { return fail(error); }
  revalidatePath("/", "layout");
  return { message: "Saved." };
}

export async function previewStudentImportAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const file = form.get("file");
  const text = file instanceof File && file.size ? await file.text() : String(form.get("csv") ?? "");
  let id: string;
  try { id = (await previewStudentImport(current, text, form.get("mode"), sourceFields(form))).id; } catch (error) { return fail(error, "The file could not be read as CSV."); }
  redirect(`/admin/roster-import?${workspaceQuery(current)}&students=${id}`);
}

export async function applyStudentImportAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    const added = await applyStudentImport(current, form.get("import"));
    revalidatePath("/", "layout");
    return { message: `${added} ${added === 1 ? "student" : "students"} added.` };
  } catch (error) { return fail(error); }
}

export async function correctRecordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const { correctRecord } = await import("../../lib/student-records");
  try {
    await correctRecord(current, { account: form.get("account"), field: form.get("field"), value: String(form.get("value") ?? ""), reason: form.get("reason") });
  } catch (error) { return fail(error, "Check the value: USN is 6–16 letters or digits, semester 1–10, phone 7–16 digits."); }
  revalidatePath("/", "layout");
  return { message: "Corrected. The previous value is kept in the history." };
}

/** AD-005: request a correction of the name on this college's records, or decide one as a second office member or the principal. */
export async function nameCorrectionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const { decideNameCorrection, requestNameCorrection } = await import("../../lib/student-records");
  const operation = String(form.get("operation"));
  try {
    if (operation === "name-request") await requestNameCorrection(current, { account: form.get("account"), name: String(form.get("name") ?? ""), reason: form.get("reason") });
    else if (operation === "name-decide") await decideNameCorrection(current, { correction: form.get("correction"), decision: form.get("decision"), reason: form.get("reason") });
    else return { error: STALE };
  } catch (error) { return fail(error, "Check the name (2 to 120 letters) and give a reason."); }
  revalidatePath("/", "layout");
  return { message: operation === "name-request" ? "Correction requested. Another office member or the principal decides it." : "Decision recorded." };
}

/** Staff join link: the signed-in person asks for a staff role at the college; the office decides. */
export async function requestStaffJoinAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await account();
  const value = (name: string) => { const v = form.get(name); return typeof v === "string" && v.trim() ? v : undefined; };
  const role = staffJoinRole(form.get("role"));
  if (!role) return { error: "This join link is not valid." };
  try {
    await requestStaffJoin({ id: user.id, email: user.email, emailVerified: !!(user as { emailVerified?: boolean }).emailVerified },
      { institution: value("institution"), role, name: value("name"), designation: value("designation"), department: value("department"),
        sections: form.getAll("sections").map(String).filter(Boolean), mentor: value("mentor"), phone: value("phone") });
  } catch (error) { return fail(error, "Check your name, department, classes and phone."); }
  revalidatePath(`/join/${role}`);
  return { message: "Request sent. The college office will check it, then you can open NEXUS." };
}

export async function decideStaffJoinAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const requests = form.getAll("request").map(String);
  const decision = form.get("decision") === "rejected" ? "rejected" : "approved";
  if (!requests.length) return { error: "Select at least one request." };
  try {
    const result = await decideStaffRequests(current, { requests, decision, reason: String(form.get("reason") ?? "").trim() || undefined,
      subjects: form.getAll("subject").map(String).filter(Boolean) });
    revalidatePath("/", "layout");
    return { message: decided(result, decision, "person", "people") };
  } catch (error) { return fail(error); }
}

/** A teacher records attendance for a class that is not on the timetable: add that one class, then open its roll sheet. */
export async function recordHeldClassAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const { recordHeldClass } = await import("../../lib/quick-attendance");
  let created: { session: string; day: string };
  try {
    created = await recordHeldClass(current, { offering: form.get("offering"), date: form.get("date"), start: form.get("start"), end: form.get("end") });
  } catch (error) { return fail(error, "Choose a class, the date and the start and end times."); }
  revalidatePath("/", "layout");
  redirect(rollSheetHref(current, created.session));
}
