"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeQuiz } from "../../lib/quizzes";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = { create: "Draft quiz saved. Publish it when it is ready.", publish: "Quiz published to the course.", withdraw: "Quiz withdrawn." };

/** PL-008 practice quiz writes. Authorization and validation live in lib/quizzes. */
export async function quizAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const count = Math.min(Number(form.get("count")) || 0, 30);
  let id: string;
  try {
    id = await changeQuiz(current, operation === "create" ? {
      operation, offering: form.get("offering"), title: form.get("title"),
      questions: Array.from({ length: count }, (_, i) => {
        // Blank optional options are dropped, so the marked answer is re-indexed; marking a blank option gives -1 and fails validation.
        const kept = [0, 1, 2, 3, 4].map(o => ({ o, text: String(form.get(`q${i}-option${o}`) ?? "").trim() })).filter(x => x.text);
        return { prompt: form.get(`q${i}-prompt`), options: kept.map(x => x.text),
          answer: kept.findIndex(x => x.o === Number(form.get(`q${i}-answer`))), explanation: form.get(`q${i}-explanation`) };
      }),
    } : operation === "attempt" ? {
      operation, quiz: form.get("quiz"),
      answers: Array.from({ length: count }, (_, i) => form.get(`a${i}`) === null ? -1 : Number(form.get(`a${i}`))),
    } : { operation, quiz: form.get("quiz") });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: operation === "attempt" ? "Answer every question before you check your answers." : "Check every question: it needs a prompt, at least two options, a correct answer and an explanation." };
    console.error("Quiz write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/courses/[id]", "page");
  revalidatePath("/courses/[id]/quizzes/[quiz]", "page");
  if (operation === "attempt") redirect(`/courses/${form.get("offering")}/quizzes/${form.get("quiz")}?${workspaceQuery(current)}&attempt=${id}#result`);
  return { message: messages[operation] ?? "Saved." };
}
