"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeDiscussion } from "../../lib/discussions";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = { start: "Thread posted to the course.", reply: "Reply posted.", hide: "Post hidden from students." };

/** SL-017 course discussion writes. Authorization and validation live in lib/discussions. */
export async function discussionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const fields = Object.fromEntries([...form].filter(([key]) => !["institution", "role"].includes(key) && !key.startsWith("$")));
  try {
    await changeDiscussion(current, fields);
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: operation === "hide" ? "Give a short reason for hiding this post." : "Write a title and a message of up to 4000 characters." };
    console.error("Discussion write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/courses/[id]/discussion", "page");
  return { message: messages[operation] ?? "Saved." };
}
