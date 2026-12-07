"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { signCourseFile } from "../../lib/course-file";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

/** The department head's course file sign-off. Authorization lives in lib/course-file. */
export async function courseFileAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const offering = String(form.get("offering") ?? "");
  try {
    await signCourseFile(current, { offering, note: String(form.get("note") ?? "") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Write a short sign-off note (up to 1000 characters)." };
    console.error("Course file sign-off failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the sign-off. Refresh to check the current record." };
  }
  redirect(`/courses/${encodeURIComponent(offering)}/file?${workspaceQuery(current)}&done=signed`);
}
