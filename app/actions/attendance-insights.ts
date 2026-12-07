"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { saveAttendanceMinimum } from "../../lib/attendance-insights";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

export async function attendanceMinimumAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    await saveAttendanceMinimum(current, { percent: form.get("percent"), revision: form.get("revision") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Enter a whole number from 1 to 100." };
    console.error("Attendance minimum write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current value." };
  }
  revalidatePath("/", "layout");
  return { message: "Attendance minimum saved. Every subject without its own target now uses it." };
}
