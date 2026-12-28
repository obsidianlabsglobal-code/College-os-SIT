"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeConceptNote, forgetTutorQuestion, saveTutorQuestion } from "../../lib/course-tutor";
import { changeGuidedSet } from "../../lib/guided-questions";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const value = (form: FormData, name: string) => { const v = form.get(name); return typeof v === "string" && v.trim() ? v : undefined; };
const messages: Record<string, string> = {
  keep: "Kept in your questions. Only you can see it.", forget: "Removed from your questions.",
  "note-create": "Draft explanation saved. Publish it when it is ready.", "note-edit": "Explanation updated.",
  "note-publish": "Explanation published to the course.", "note-withdraw": "Explanation withdrawn.",
  "guided-create": "Draft guided questions saved. Publish them when they are ready.", "guided-publish": "Guided questions published to the course.",
  "guided-withdraw": "Guided questions withdrawn.",
};

/** Steps of a new guided question set: s<n>-prompt, s<n>-hint and up to four key points s<n>-p<m>-label / -phrases (comma separated). */
function steps(form: FormData) {
  const count = Math.min(Number(form.get("count")) || 0, 12);
  return Array.from({ length: count }, (_, s) => ({
    prompt: form.get(`s${s}-prompt`), hint: form.get(`s${s}-hint`),
    points: [0, 1, 2, 3].map(p => ({ label: String(form.get(`s${s}-p${p}-label`) ?? "").trim(),
      phrases: String(form.get(`s${s}-p${p}-phrases`) ?? "").split(/[,\n]/).map(x => x.trim()).filter(Boolean) }))
      .filter(point => point.label || point.phrases.length),
  }));
}

/** PL-001..003 course tutor writes. Authorization and validation live in lib/course-tutor and lib/guided-questions. */
export async function tutorAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  let redirectTo: string | null = null;
  try {
    if (operation === "keep") await saveTutorQuestion(current, { kind: value(form, "kind"), question: value(form, "question"), offering: value(form, "offering") });
    else if (operation === "forget") await forgetTutorQuestion(current, value(form, "question"));
    else if (operation.startsWith("note-")) {
      const op = operation.slice(5);
      await changeConceptNote(current, op === "create" || op === "edit" ? { operation: op, offering: value(form, "offering"), note: value(form, "note"),
        concept: value(form, "concept"), explanation: value(form, "explanation"), sources: form.getAll("sources").map(String) }
        : { operation: op, note: value(form, "note") });
    } else if (operation === "guided-create") {
      await changeGuidedSet(current, { operation: "create", offering: value(form, "offering"), topic: value(form, "topic"), intro: value(form, "intro"), steps: steps(form) });
    } else if (operation === "guided-publish" || operation === "guided-withdraw") {
      await changeGuidedSet(current, { operation: operation.slice(7), set: value(form, "set") });
    } else if (operation === "guided-start") {
      const { id } = await changeGuidedSet(current, { operation: "start", set: value(form, "set") });
      redirectTo = `/aura/tutor/guided/${value(form, "set")}?${workspaceQuery(current)}&attempt=${id}#step`;
    } else if (operation === "guided-answer") {
      const { id } = await changeGuidedSet(current, { operation: "answer", attempt: value(form, "attempt"), position: Number(form.get("position")), answer: value(form, "answer") });
      redirectTo = `/aura/tutor/guided/${value(form, "set")}?${workspaceQuery(current)}&attempt=${id}#step`;
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: operation === "guided-create"
      ? "Check every step: it needs a question, a hint and at least one key point with a phrase." : operation === "guided-answer" ? "Write an answer first." : "Check the highlighted details and try again." };
    console.error("Course tutor write failed", { operation, code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/aura/tutor", "page");
  revalidatePath("/aura/tutor/guided/[set]", "page");
  if (redirectTo) redirect(redirectTo);
  return { message: messages[operation] ?? "Saved." };
}
