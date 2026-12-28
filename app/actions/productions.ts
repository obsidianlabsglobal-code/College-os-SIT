"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addRehearsal, addRole, decideRequest, recordProduction, requestRole } from "../../lib/cultural-productions";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = {
  production: "Production recorded. Students can now find it.", rehearsal: "Rehearsal added.", part: "Part added.",
  request: "Request sent to the club.", decide: "Decision recorded.",
};

/** Cultural production writes. Policy lives in lib/cultural-productions.ts. */
export async function productionAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const actor = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) ?? undefined;
  try {
    switch (operation) {
      case "production": await recordProduction(actor, { club: value("club"), title: value("title"), summary: value("summary"), venue: value("venue"),
        performs: value("performs") }); break;
      case "rehearsal": await addRehearsal(actor, { production: value("production"), starts: value("starts"), ends: value("ends"), location: value("location") }); break;
      case "part": await addRole(actor, { production: value("production"), kind: value("kind"), name: value("name"), places: value("places") }); break;
      case "request": await requestRole(actor, { role: value("part"), note: value("note") }); break;
      case "decide": {
        const [role, student] = String(form.get("request") ?? "").split("|");
        await decideRequest(actor, { role, student, decision: value("decision"), reason: value("reason") });
        break;
      }
      default: return { error: STALE };
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(issue => issue.code === "custom")?.message ?? "Check the required fields." };
    console.error("Production write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
  revalidatePath("/clubverse/productions");
  // A sent request replaces the student's "Ask for a part" form, so the page shows the result from ?done=request.
  if (operation === "request" || operation === "decide") redirect(`/clubverse/productions?${workspaceQuery(actor)}&done=${operation}`);
  return { message: messages[operation] };
}
