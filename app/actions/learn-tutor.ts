"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { moveStudyBlock } from "../../lib/study-plan-move";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

/** Bible row 42: move a study block to another day or start time, from the move form or by dragging it on the week grid. */
export async function planMoveAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    await moveStudyBlock(current, { block: form.get("block"), day: form.get("day"), start: form.get("start") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: "This block cannot be moved there. Pick today or a day in the next 60 days." };
    if (error instanceof z.ZodError) return { error: "Check the date and time and try again." };
    console.error("Study block move failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/learning");
  return { message: "Study block moved." };
}
