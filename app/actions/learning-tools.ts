"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeConceptMap } from "../../lib/concept-maps";
import { changeKnowledgeHub } from "../../lib/knowledge-hub";
import { correctSuggestions } from "../../lib/learning-recommendations";
import { changeRecovery, tagQuizOutcome } from "../../lib/learning-recovery";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";

// PL-009 / PL-010 / PL-012 / PL-013 writes. Authorization and validation live in the lib modules.
const field = (form: FormData, name: string) => { const v = form.get(name); return v === null ? undefined : String(v); };
const optional = (form: FormData, name: string) => field(form, name)?.trim() || undefined;

async function run(work: () => Promise<unknown>, message: string, paths: string[]): Promise<ActionState> {
  try {
    await work();
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => i.code === "custom")?.message ?? "Check the details and try again." };
    console.error("Learning tool write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  for (const path of paths) revalidatePath(path);
  return { message };
}

const conceptMessages: Record<string, string> = { "concept-add": "Concept added.", "concept-edit": "Concept updated.", "concept-remove": "Concept removed.",
  "link-add": "Concepts linked.", "link-remove": "Link removed.", "source-add": "Material linked.", "source-remove": "Material unlinked.",
  "goal-link": "Goal linked.", "goal-unlink": "Goal unlinked." };
export async function conceptAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  return run(() => changeConceptMap(current, { operation, title: field(form, "title"), note: optional(form, "note"), concept: field(form, "concept"),
    from: field(form, "from"), to: field(form, "to"), label: optional(form, "label"), resource: field(form, "resource"), goal: field(form, "goal") }),
  conceptMessages[operation] ?? "Saved.", ["/learning/concepts"]);
}

const hubMessages: Record<string, string> = { "collection-add": "Collection added.", "collection-rename": "Collection renamed.", "collection-remove": "Collection removed.",
  "reference-add": "Reference added.", "link-add": "Link added.", "reference-edit": "Reference updated.", "reference-remove": "Reference removed." };
export async function hubAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  // One picker holds every readable record as "kind:id".
  const [kind, target] = (field(form, "pick") ?? ":").split(":");
  return run(() => changeKnowledgeHub(current, { operation, name: field(form, "name"), collection: field(form, "collection"), reference: field(form, "reference"),
    kind: field(form, "kind") ?? kind, target: field(form, "target") ?? target, url: field(form, "url")?.trim(), title: field(form, "title"),
    note: optional(form, "note"), tags: optional(form, "tags") }),
  hubMessages[operation] ?? "Saved.", ["/learning/hub"]);
}

const suggestionMessages: Record<string, string> = { understood: "Marked as already understood. Suggestions from it are hidden.", dismiss: "Suggestion dismissed.", undo: "Correction undone." };
export async function suggestionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  return run(() => correctSuggestions(current, { operation, input: field(form, "input"), target: field(form, "target"), correction: field(form, "correction") }),
    suggestionMessages[operation] ?? "Saved.", ["/learning/suggestions"]);
}

export async function recoveryAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  if (operation === "tag" || operation === "untag")
    return run(() => tagQuizOutcome(current, { quiz: field(form, "quiz"), outcome: field(form, "outcome"), tagged: operation === "tag" }),
      operation === "tag" ? "Outcome tagged." : "Tag removed.", ["/courses/[id]/quizzes/[quiz]"]);
  const count = Math.min(Number(form.get("count")) || 0, 10);
  let id = "";
  const result = await run(async () => {
    id = await changeRecovery(current, { operation, offering: field(form, "offering"), outcome: field(form, "outcome"), recovery: field(form, "recovery"),
      answers: Array.from({ length: count }, (_, n) => form.get(`a${n}`) === null ? -1 : Number(form.get(`a${n}`))) });
  }, operation === "stop" ? "Practice stopped." : "Saved.", ["/learning/recovery", "/learning/suggestions"]);
  if (result.error) return result;
  revalidatePath("/learning/recovery/[id]", "page");
  if (operation === "stop") return result;
  redirect(`/learning/recovery/${id}?${workspaceQuery(current)}${operation === "start" ? "" : "#result"}`);
}
