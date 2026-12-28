"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { parseDocument } from "../../lib/files";
import { lockExperiment, reviewContribution, reviewOutput, reviseExperiment, startExperiment, submitContribution, submitOutput,
  withdrawContribution } from "../../lib/research-records";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = {
  "output-submit": "Output sent to the supervisor.", "output-review": "Review recorded.", "experiment-start": "Experiment record started.",
  "experiment-revise": "New revision saved. Earlier revisions are kept.", "experiment-lock": "Revision locked.",
  "contribution-submit": "Contribution sent to the reviewer.", "contribution-review": "Review recorded.",
  "contribution-withdraw": "Consent withdrawn. The contribution is no longer shown anywhere.",
};

/** Research project workspace writes (milestone outputs, experiment records, contributions). Policy lives in lib/research-records.ts. */
export async function researchRecordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) ?? undefined;
  const number = (name: string) => Number(form.get(name));
  const record = { method: value("method"), materials: value("materials"), observations: value("observations"), evidence: value("evidence") };
  try {
    const file = async () => { try { return await parseDocument(form.get("file")); } catch (error) { throw new WorkflowError((error as Error).message); } };
    switch (operation) {
      case "output-submit": await submitOutput(actor, { milestone: value("milestone"), summary: value("summary") }, await file()); break;
      case "output-review": await reviewOutput(actor, { output: value("output"), decision: value("decision"), note: value("note") ?? "" }); break;
      case "experiment-start": await startExperiment(actor, { project: value("project"), title: value("title"), ...record }); break;
      case "experiment-revise": await reviseExperiment(actor, { experiment: value("experiment"), expected: number("expected"), note: value("note"), ...record }); break;
      case "experiment-lock": await lockExperiment(actor, { experiment: value("experiment"), expected: number("expected") }); break;
      case "contribution-submit": await submitContribution(actor, { project: value("project"), title: value("title"), description: value("description"),
        consent: value("consent") }, await file()); break;
      case "contribution-review": await reviewContribution(actor, { contribution: value("contribution"), decision: value("decision"), note: value("note") ?? "" }); break;
      case "contribution-withdraw": await withdrawContribution(actor, { contribution: value("contribution") }); break;
      default: return { error: STALE };
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(issue => issue.code === "custom")?.message
      ?? (operation === "contribution-submit" ? "Fill in every field and tick the consent box." : "Check the required fields.") };
    console.error("Research record write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
  revalidatePath("/research/[id]", "page");
  revalidatePath("/profile");
  revalidatePath("/careers");
  return { message: messages[operation] };
}
