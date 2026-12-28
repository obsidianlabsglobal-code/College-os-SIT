"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { replyToDepartmentNote, decideClubEventEndorsement, nameClubCoordinator, sendClubDepartmentNote } from "../../lib/club-departments";
import { reviewSportActivity } from "../../lib/sport-oversight";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

function failure(error: unknown, area: string): ActionState {
  if (error instanceof WorkflowError) return { error: error.message };
  if (error instanceof z.ZodError) return { error: "Check the required fields." };
  console.error(`${area} write failed`, { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "Could not confirm the change. Refresh to check the current record." };
}
const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value : undefined; };

/** DH-020: the HOD's coordination of clubs linked to their department. */
export async function departmentClubAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = text(form, "operation");
  const club = text(form, "club");
  try {
    if (operation === "reply") {
      await replyToDepartmentNote(current,{club,note:text(form,"note"),body:text(form,"body")});
      revalidatePath("/department-clubs");revalidatePath("/clubverse","layout");
      return {message:"Reply recorded. The department can read it."};
    }
    if (operation === "coordinator") await nameClubCoordinator(current, { club, teacher: text(form, "teacher") ?? "" });
    else if (operation === "endorse") await decideClubEventEndorsement(current, { club, event: text(form, "event"), decision: text(form, "decision"), reason: text(form, "reason") });
    else if (operation === "note") await sendClubDepartmentNote(current, { club, kind: text(form, "kind"), body: text(form, "body") });
    else return { error: STALE };
  } catch (error) {
    return failure(error, "Department club");
  }
  revalidatePath("/department-clubs");
  revalidatePath("/clubverse", "layout");
  const done = operation === "endorse" ? (text(form, "decision") === "returned" ? "returned" : "endorsed") : operation === "coordinator" ? (text(form, "teacher") ? "coordinator" : "coordinator_cleared") : "note";
  redirect(`/department-clubs?${workspaceQuery(current)}&done=${done}${z.uuid().safeParse(club).success ? `#club-${club}` : ""}`);
}

/** DH-021: the HOD's review of sports activity in their department's scope. */
export async function sportOversightAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const decision = text(form, "decision");
  try {
    if (text(form, "operation") !== "review") return { error: STALE };
    await reviewSportActivity(current, { kind: text(form, "kind"), id: text(form, "id"), department: text(form, "department"), decision, reason: text(form, "reason") });
  } catch (error) {
    return failure(error, "Sports oversight");
  }
  revalidatePath("/sports", "layout");
  const day = z.iso.date().safeParse(text(form, "day"));
  redirect(`/sports/department?${workspaceQuery(current)}${day.success ? `&day=${day.data}` : ""}&done=${decision === "concern" ? "concern" : "reviewed"}`);
}
