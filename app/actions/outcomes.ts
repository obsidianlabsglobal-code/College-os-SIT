"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addProgrammeOutcome, decideCourseOutcome, proposeCourseOutcome, raiseCorrectiveAction, tagAssessment } from "../../lib/outcomes";
import { addConcept, decideConcept, tagPracticeQuestion } from "../../lib/concepts";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { programme: "Programme outcome added.", propose: "Sent to the department head.", decide: "Decision recorded.",
  tag: "Assessment tagged.", untag: "Tag removed.", corrective: "Corrective action raised. The owner reports progress on Improvement actions.",
  "concept-add": "Concept added. The department head approves it before it can be used in graded questions.",
  "concept-decide": "Concept decision recorded.", "concept-tag": "Question tagged with the concept.", "concept-untag": "Concept tag removed." };

export async function outcomesAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "programme") await addProgrammeOutcome(current, { code: value("code"), statement: value("statement") });
    else if (operation === "propose") await proposeCourseOutcome(current, { course: value("course"), code: value("code"), statement: value("statement"),
      mapping: form.getAll("po").map(String).filter(po => form.get(`level:${po}`)).map(po => ({ outcome: po, level: form.get(`level:${po}`) })) });
    else if (operation === "decide") await decideCourseOutcome(current, { outcome: value("outcome"), decision: value("decision"), reason: value("reason") });
    else if (operation === "tag" || operation === "untag") await tagAssessment(current, { assignment: value("assignment"), outcome: value("outcome"), tagged: operation === "tag" });
    else if (operation === "corrective") await raiseCorrectiveAction(current, { offering: value("offering"), outcome: value("outcome"), title: value("title"),
      measure: value("measure"), owner: value("owner"), due: value("due") });
    else if (operation === "concept-add") await addConcept(current, { outcome: value("outcome"), name: value("name"), description: value("description") });
    else if (operation === "concept-decide") await decideConcept(current, { concept: value("concept"), decision: value("decision"), reason: value("reason") });
    else if (operation === "concept-tag" || operation === "concept-untag") await tagPracticeQuestion(current, { quiz: value("quiz"), position: value("position"),
      concept: value("concept"), tagged: operation === "concept-tag" });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError && operation === "concept-decide") return { error: "Choose a decision and give a reason." };
    if (error instanceof z.ZodError && operation.startsWith("concept")) return { error: "Give the concept a name and choose an approved outcome." };
    if (error instanceof z.ZodError) return { error: "Check the code format (CO1, PO1), the statement and at least one mapped programme outcome." };
    console.error("Outcome write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
