"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addCaseNote, assignCase, closeCase, confirmCase, decideResponseWindow, openCase, proposeResponseWindow, reopenCase, startCase, supportCase } from "../../lib/cases";
import { scope } from "../../lib/scope";
import { maxFileBytes, parseEvidence, type Upload } from "../../lib/files";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = { support: "Your support is recorded.", reopen: "Reopened and returned to its owner.", open: "Case opened.", assign: "Case assigned.", start: "Case started.", note: "Note added.", close: "Case closed.",
  confirm: "Thank you. The repair is confirmed as fixed.", "propose-window": "Proposal sent to the principal.", "decide-window": "Decision recorded." };

export async function caseAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) ?? undefined;
  // OP-007 / OP-015: evidence files are checked by their bytes before anything is saved.
  const evidence = async (name: string, pdf: boolean) => {
    const files: Upload[] = [];
    for (const entry of form.getAll(name)) {
      try { const file = await parseEvidence(entry, pdf); if (file) files.push(file); } catch (error) { throw new WorkflowError((error as Error).message); }
    }
    if (files.reduce((sum, file) => sum + file.bytes.length, 0) > maxFileBytes) throw new WorkflowError("Attached files can be up to 4 MiB in total.");
    return files;
  };
  try {
    if (operation === "open") {
      const [student, department] = String(value("subject") ?? "").split("|");
      await openCase(current, { kind: value("kind"), student, department: department || value("department"), assignment: value("assignment"),
        title: value("title"), body: value("body") }, await evidence("photo", false));
    } else if (operation === "assign") await assignCase(current, { case: value("case"), assignee: value("assignee") });
    else if (operation === "support") await supportCase(current, value("case"));
    else if (operation === "reopen") await reopenCase(current, { case: value("case"), reason: value("reason") });
    else if (operation === "confirm") await confirmCase(current, value("case"));
    else if (operation === "propose-window") await proposeResponseWindow(current, { hours: value("hours"), reason: value("reason") });
    else if (operation === "decide-window") await decideResponseWindow(current, { decision: value("decision"), revision: value("revision") });
    else if (operation === "start") await startCase(current, value("case"));
    else if (operation === "note") await addCaseNote(current, { case: value("case"), body: value("body") });
    else if (operation === "close") {
      const [file, extra] = await evidence("evidence", true);
      if (extra) return { error: "Attach one file as evidence." };
      await closeCase(current, { case: value("case"), outcome: value("outcome"), reason: value("reason") }, file ?? null);
    }
    else return { error: "This action is unavailable." };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Case write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
