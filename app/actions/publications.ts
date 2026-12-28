"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addPublication, removePublication } from "../../lib/publications";
import { saveIndexResult } from "../../lib/literature-index";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value : undefined; };

// FC-022: add or remove a publication in the department library, or save one record from the external index into it.
export async function publicationAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  let message = "Saved.";
  try {
    if (form.get("operation") === "add") {
      const saved = await addPublication(current, Object.fromEntries(["department", "kind", "title", "authors", "year", "venue", "volume", "issue", "pages",
        "identifier", "access", "sharing", "source", "sourceNote"].map(name => [name, text(form, name)])));
      message = saved.created ? "Publication added to the library." : "This publication is already in the department library.";
    } else if (form.get("operation") === "save-index") {
      const saved = await saveIndexResult(current, Object.fromEntries(["result", "department", "sharing", "access"]
        .map(name => [name, text(form, name) || undefined]).filter(([, value]) => value !== undefined)));
      message = saved.created ? "Saved to the library with its source and retrieval time." : "This publication is already in the department library.";
    } else if (form.get("operation") === "remove") {
      await removePublication(current, { publication: form.get("publication") });
      message = "Publication removed from the library.";
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) {
      const first = error.issues[0]?.message;
      return { error: first && !/^(Invalid|Expected|Too)/.test(first) ? first : "Check the details and try again." };
    }
    console.error("Publication action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/publications");
  return { message };
}
