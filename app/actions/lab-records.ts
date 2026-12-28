"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addExperiment, copyLabTotals, saveLabMarks, setLabScheme } from "../../lib/lab-records";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

/** Lab record writes. Authorization and validation live in lib/lab-records. Cells arrive as c:/r:/v:<student>. */
export async function labRecordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  let message: string;
  try {
    if (operation === "lab-scheme") {
      await setLabScheme(current, { offering: value("offering"), conduct_max: value("conduct_max"), record_max: value("record_max"), viva_max: value("viva_max") });
      message = "Maximum marks saved.";
    } else if (operation === "lab-experiment") {
      await addExperiment(current, { offering: value("offering"), number: value("number"), title: value("title") });
      message = "Experiment added.";
    } else if (operation === "lab-marks") {
      const students = [...form.keys()].filter(k => k.startsWith("c:")).map(k => k.slice(2));
      const cell = (prefix: string, id: string) => String(form.get(`${prefix}:${id}`) ?? "");
      const changed = await saveLabMarks(current, { experiment: value("experiment"),
        entries: students.map(id => ({ student: id, conduct: cell("c", id), record: cell("r", id), viva: cell("v", id) })) });
      message = changed ? `Saved ${changed} student${changed === 1 ? "" : "s"}.` : "No changes to save.";
    } else if (operation === "lab-copy") {
      const { changed } = await copyLabTotals(current, { offering: value("offering") });
      message = changed ? `Copied ${changed} lab total${changed === 1 ? "" : "s"} into internal marks as a draft. Check and publish them on the internal marks page.` : "Internal marks already match the lab totals.";
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => !i.message.startsWith("Invalid") && !i.message.startsWith("Too"))?.message ?? "Check the details and try again." };
    console.error("Lab record write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/marks/lab");
  if (operation === "lab-experiment") redirect(`/marks/lab?${workspaceQuery(current)}&offering=${encodeURIComponent(value("offering") ?? "")}&done=experiment`);
  return { message };
}
