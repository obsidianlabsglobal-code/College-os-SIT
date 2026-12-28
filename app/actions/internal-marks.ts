"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { fieldErrors, summary } from "../../lib/field-errors";
import { deleteAssessment, publishAssessment, saveMarks, startAssessment, type MarkConflict, type SavedMarks } from "../../lib/internal-marks";
import { savedWords } from "../../lib/marks-words";
import { scope, workspaceQuery } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import { STALE } from "../../lib/workflow-error";
import type { ActionState } from "./workflow";

export type MarksState = ActionState & { conflicts?: MarkConflict[] };

/** SA-015 internal marks writes. Authorization and validation live in lib/internal-marks. A changed box arrives as m:<student>, what it
 * held before as w:<student>, and a wish to take a draft mark away as x:<student>. publish=yes: the person saw the summary and confirmed it. */
export async function internalMarksAction(_state: ActionState, form: FormData): Promise<MarksState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  const entries = () => [...form.entries()].filter(([key]) => key.startsWith("m:")).map(([key, cell]) => { const student = key.slice(2), was = form.get(`w:${student}`);
    return { student, value: String(cell), was: was === null ? undefined : String(was), remove: form.get(`x:${student}`) === "yes" || undefined }; });
  const publish = form.get("publish") === "yes" ? { confirm: "yes", seen: value("seen") } : undefined;
  let result: SavedMarks | undefined, started: string | undefined;
  try {
    if (operation === "marks-start") ({ assessment: started, ...result } = await startAssessment(current, { offering: value("offering"), name: value("name"), max_marks: value("max_marks"), weight: value("weight"),
      held_on: value("held_on"), entries: entries(), publish }, sendKey(form)));
    else if (operation === "marks-save" && publish && !entries().length) await publishAssessment(current, { assessment: value("assessment"), ...publish });
    else if (operation === "marks-save") result = await saveMarks(current, { assessment: value("assessment"), reason: value("reason"), entries: entries(), publish });
    else if (operation === "marks-delete") await deleteAssessment(current, { assessment: value("assessment"), seen: form.get("seen") ?? undefined });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message, fields: error.fields };
    if (error instanceof z.ZodError) { const fields = fieldErrors(error); return { error: summary(fields), fields }; }
    console.error("Internal marks write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "We could not confirm the save. What you typed is still here. Press the button again; nothing is saved twice." };
  }
  revalidatePath("/marks");
  const page = `/marks?${workspaceQuery(current)}&offering=${encodeURIComponent(value("offering") ?? "")}`, open = (id: string) => `${page}&assessment=${encodeURIComponent(id)}`;
  // Published now: the page says so, because the form that asked for it has changed.
  const shown = `&done=published${result ? `&n=${result.saved + result.same}` : ""}`;
  // A new test opens on its own address, so the next save is a change to it and not another test.
  if (started) redirect(`${open(started)}${result!.published ? shown : `&done=started&n=${result!.saved + result!.same}`}`);
  if (operation === "marks-delete") redirect(`${page}&done=deleted`);
  if (!result || result.published) redirect(`${open(value("assessment") ?? "")}${shown}`);
  return { message: savedWords(result), conflicts: result.conflicts };
}
