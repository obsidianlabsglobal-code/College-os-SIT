"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addEntry, decideEntry, setPointsTarget, withdrawEntry } from "../../lib/degree-records";
import { parseDocument } from "../../lib/files";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = {
  add: "Sent for checking. You'll see here when it is approved.", withdraw: "Taken back.", decide: "Decision saved and the student told.",
  target: "Target saved.",
};

/** Activity points, internships and projects. Authorization and validation live in lib/degree-records.ts. */
export async function degreeRecordAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) ?? undefined;
  try {
    switch (operation) {
      case "add": {
        let proof;
        try { proof = await parseDocument(form.get("proof")); } catch (error) { throw new WorkflowError((error as Error).message); }
        await addEntry(current, { kind: value("kind"), category: value("category"), title: value("title"), organisation: value("organisation"),
          guide: value("guide"), started_on: value("started_on"), ended_on: value("ended_on"), hours: value("hours"), points: value("points"),
          details: value("details") }, proof);
        break;
      }
      case "withdraw": await withdrawEntry(current, String(value("id"))); break;
      case "decide": await decideEntry(current, { id: value("id"), decision: value("decision"), points: value("points"), note: value("note") }); break;
      case "target": await setPointsTarget(current, value("target")); break;
      default: return { error: STALE };
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Degree record write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not save that. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
