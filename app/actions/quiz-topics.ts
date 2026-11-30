"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { linkQuizTopic } from "../../lib/question-bank";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

// AGFT-005: a teacher links a practice-quiz question to a question-bank topic, or clears the link.
export async function quizTopicAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    await linkQuizTopic(current, { quiz: form.get("quiz"), position: form.get("position"), topic: String(form.get("topic") ?? "") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Choose a topic and try again." };
    console.error("Quiz topic link failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the quiz." };
  }
  revalidatePath("/", "layout");
  return { message: "Topic saved." };
}
