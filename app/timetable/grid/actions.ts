"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../../lib/assignments";
import { scope } from "../../../lib/scope";
import { clearSlot, publishSection, savePeriods, saveSlot } from "../../../lib/timetable-grid";
import { setTermEnd } from "../../../lib/term-end";
import type { ActionState } from "../../actions/workflow";

const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" && value.trim() ? value.trim() : undefined; };

export async function timetableGridAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  let message: string;
  try {
    if (operation === "periods") {
      const labels = form.getAll("label"), starts = form.getAll("start"), ends = form.getAll("end"), kinds = form.getAll("kind");
      await savePeriods(current, { revision: Number(form.get("revision")),
        periods: labels.map((label, i) => ({ label, start: starts[i], end: ends[i], kind: kinds[i] })) });
      message = "Period times saved.";
    } else if (operation === "slot") {
      const result = await saveSlot(current, {
        section: form.get("section"), day: Number(form.get("day")), period: Number(form.get("period")), span: Number(form.get("span") ?? 1),
        offering: form.get("offering"), faculty: form.get("faculty"), room: text(form, "room"), batch: text(form, "batch"),
        series: text(form, "series"), reason: text(form, "reason"), also: form.getAll("also").map(Number),
      });
      message = result?.created ? `Saved as ${result.created === 1 ? "a draft" : `${result.created} drafts`}. Publish the week when the class is ready.`
        : "Change published for the coming classes. Past classes keep their record.";
    } else if (operation === "clear") {
      const result = await clearSlot(current, { section: form.get("section"), series: form.get("series"), reason: text(form, "reason") });
      message = result.cancelled ? `Removed. ${result.cancelled} coming class${result.cancelled === 1 ? " is" : "es are"} cancelled; past classes keep their record.` : "Draft removed.";
    } else if (operation === "publish") {
      const result = await publishSection(current, { section: form.get("section") });
      message = `Published ${result?.series} weekly class${result?.series === 1 ? "" : "es"}. Students and teachers see them now.`;
    } else if (operation === "term-end") {
      const result = await setTermEnd(current, { term: form.get("term"), ends: text(form, "ends") ?? null });
      message = result.cancelled || result.removed
        ? `Term end saved. ${result.cancelled} class${result.cancelled === 1 ? "" : "es"} after it cancelled${result.removed ? `, ${result.removed} draft${result.removed === 1 ? "" : "s"} removed` : ""}. Classes with attendance are kept.`
        : "Term end saved. New weekly classes stop on this date.";
    } else return { error: "This timetable action is unavailable." };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(issue => issue.message && !issue.message.startsWith("Invalid"))?.message ?? "Check the highlighted fields." };
    console.error("Timetable grid write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current timetable." };
  }
  revalidatePath("/", "layout");
  return { message };
}
