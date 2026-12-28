"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addLabItem, closeMaintenance, placeEquipment, recordMaintenance } from "../../lib/lab-desk";
import { applyImport, discardImport, reviewImportRow, stageCatalogue } from "../../lib/library-import";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { "lab-place": "Equipment placed in the lab.", "lab-item": "Item added to the lab.", "lab-maintenance": "Maintenance recorded.",
  "lab-close": "Maintenance closed.", "import-row": "Choice saved.", "import-discard": "File discarded. Nothing was added." };

/** AD-025 / AD-026: lab desk and library catalogue writes. Authority and validation live in the domain services. */
export async function deskAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  let message = messages[operation];
  try {
    if (operation === "lab-place") await placeEquipment(current, { lab: value("lab"), equipment: value("equipment") });
    else if (operation === "lab-item") await addLabItem(current, { lab: value("lab"), name: value("name") });
    else if (operation === "lab-maintenance") await recordMaintenance(current, { equipment: value("equipment"), kind: value("kind"), note: value("note"),
      out_of_service: form.get("out_of_service") === "on" });
    else if (operation === "lab-close") await closeMaintenance(current, { record: value("record"), outcome: value("outcome") });
    else if (operation === "import-stage") {
      const file = form.get("file");
      const text = file instanceof File && file.size ? await file.text() : String(form.get("text") ?? "");
      const filename = file instanceof File && file.size ? file.name : "Pasted catalogue";
      const staged = await stageCatalogue(current, { source: value("source"), filename, text });
      message = `${staged.rows} ${staged.rows === 1 ? "book" : "books"} loaded for review, ${staged.duplicates} marked as possible duplicates. Nothing is added until the office applies the file.`;
    }
    else if (operation === "import-row") await reviewImportRow(current, { import: value("import"), line: value("line"), action: value("action") });
    else if (operation === "import-apply") {
      const done = await applyImport(current, value("import"));
      message = `Applied: ${done.added} new, ${done.merged} added to existing holdings, ${done.skipped} skipped.`;
    }
    else if (operation === "import-discard") await discardImport(current, value("import"));
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Desk write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message };
}
