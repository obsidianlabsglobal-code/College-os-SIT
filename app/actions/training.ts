"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { nominateTraining } from "../../lib/faculty-records";
import type { ActionState } from "./workflow";

// DH-016: the department head nominates teachers for a training activity.
export async function trainingAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    const ids = await nominateTraining(current, { department: form.get("department"), title: form.get("title"), target: form.get("target"),
      hours: form.get("hours"), faculty: form.getAll("faculty") });
    revalidatePath("/growth");
    return { message: `${ids.length} ${ids.length === 1 ? "teacher" : "teachers"} nominated. They see it in their development plans.` };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the activity, date, hours and at least one teacher." };
    console.error("Training nomination failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the nomination. Refresh before retrying." };
  }
}
