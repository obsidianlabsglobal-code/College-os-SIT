"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addSubject, renameSubject, retireSubject, setSubjectTeachers } from "../../lib/class-subjects";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const fail = (error: unknown): ActionState => {
  if (error instanceof WorkflowError) return { error: error.message };
  if (error instanceof z.ZodError) {
    const first = error.issues[0]?.message;  // our own messages are plain English; Zod's defaults are not
    return { error: first && !/^(Invalid|Too |Expected)/.test(first) ? first : "Check the subject name, code and teachers." };
  }
  console.error("Class subjects write failed", { code: (error as { code?: string }).code ?? "unknown" });
  return { error: "Could not confirm the change. Refresh to check the current record." };
};

/** One action for the class subjects page; the operation field picks the change. */
export async function classSubjectAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const text = (name: string) => String(form.get(name) ?? "");
  const teachers = form.getAll("teacher").map(String).filter(Boolean);
  let message: string;
  try {
    switch (form.get("operation")) {
      case "add": {
        const added = await addSubject(current, { section: text("section"), name: text("name"), code: text("code"), teachers });
        message = `Subject added. ${added.students === 1 ? "1 student was" : `${added.students} students were`} added to it.`;
        break;
      }
      case "teachers": {
        const { moved, left, started = 0 } = await setSubjectTeachers(current, { offering: text("offering"), teachers });
        message = "Teachers saved."
          + (moved ? ` ${moved === 1 ? "1 class is" : `${moved} classes are`} now in the new teacher’s name, with any that still need attendance.` : "")
          + (left > started ? ` ${left - started === 1 ? "1 coming class still has" : `${left - started} coming classes still have`} the earlier teacher: choose a teacher for ${left - started === 1 ? "it" : "them"} on Weekly timetable.` : "")
          + (started ? ` Nobody can take attendance for ${started === 1 ? "1 class that has" : `${started} classes that have`} already started. Save one teacher who was free at that time, then add any others.` : "");
        break;
      }
      case "rename": await renameSubject(current, { offering: text("offering"), name: text("name"), code: text("code") }); message = "Subject renamed."; break;
      case "retire": await retireSubject(current, { offering: text("offering"), action: "retired" }); message = "Subject retired. Its records stay readable."; break;
      case "restore": await retireSubject(current, { offering: text("offering"), action: "restored" }); message = "Subject restored."; break;
      default: return { error: STALE };
    }
  } catch (error) { return fail(error); }
  revalidatePath("/", "layout");
  return { message };
}
