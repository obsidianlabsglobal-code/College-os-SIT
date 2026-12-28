"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { addCaseNote, assignCase, closeCase, confirmCase, decideResponseWindow, openCase, proposeResponseWindow, reopenCase, startCase, supportCase, takeBackLetter } from "../../lib/cases";
import { fieldErrors, summary } from "../../lib/field-errors";
import { sendLetter } from "../../lib/letters";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { sendKey } from "../../lib/send-once";
import { STALE } from "../../lib/workflow-error";
import { roleLabels } from "../../lib/role-labels";
import { maxFileBytes, parseEvidence, type Upload } from "../../lib/files";
import type { ActionState } from "./workflow";

const messages: Record<string, string> = { support: "Your support is recorded.", reopen: "Reopened and returned to its owner.", open: "Case opened.", assign: "Case assigned.", start: "Case started.", note: "Note added.", close: "Case closed.",
  letter: "Sent to the office. You can take it back until somebody there takes it up.", confirm: "Thank you. The repair is confirmed as fixed.", "propose-window": "Proposal sent to the principal.", "decide-window": "Decision recorded." };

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
        title: value("title"), body: value("body") }, await evidence("photo", false), sendKey(form));
    } else if (operation === "letter") {
      const user = await account(), college = (await workspaces(user.id)).find(w => w.id === current.institution);
      await sendLetter(current, { type: value("type"), recipient: value("recipient"), from: value("from"), through: value("through"), reason: value("reason") },
        { person: user.name, affiliation: roleLabels[current.role], institution: college?.name ?? "" }, sendKey(form));
    } else if (operation === "take-back") await takeBackLetter(current, { case: value("case") });
    else if (operation === "assign") await assignCase(current, { case: value("case"), assignee: value("assignee") });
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
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message, fields: error.fields };
    if (error instanceof z.ZodError) { const fields = fieldErrors(error, { student: "subject" }); return { error: summary(fields), fields }; }
    console.error("Case write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "We could not confirm this. What you typed is still here. Press the button again; nothing is sent twice." };
  }
  revalidatePath("/", "layout");
  // The button leaves with the letter's old state, so the page says it.
  if (operation === "take-back") redirect(`/cases?${workspaceQuery(current)}&kind=letter&done=taken-back`);
  return { message: messages[operation], next: operation === "letter" ? { href: `/cases?${workspaceQuery(current)}&kind=letter`, label: "See where it stands" } : undefined };
}
