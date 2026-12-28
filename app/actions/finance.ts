"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideFee, importFeeTransactions, recordFee, resolveFeeLine } from "../../lib/fee-office";
import { changeInvoice } from "../../lib/finance-invoices";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// AD-013 and AD-030: fee reconciliation and finance office invoices. The domain modules own every check.
const messages: Record<string, string> = {
  "fee-record": "Fee recorded and sent to the principal.", "fee-decide": "Decision recorded.", "fee-resolve": "Line settled.",
  "invoice-record": "Invoice recorded and sent to the principal.", "invoice-approve": "Invoice approved.", "invoice-return": "Invoice returned to the office.",
  "invoice-resend": "Invoice sent to the principal again.", "invoice-pay": "Invoice marked paid.", "invoice-reconcile": "Invoice reconciled.", "invoice-cancel": "Invoice cancelled.",
};

async function fileText(form: FormData) {
  const file = form.get("file");
  if (file instanceof File && file.size > 0) {
    if (file.size > 40000) throw new WorkflowError("The file is larger than 40,000 characters.");
    return { fileName: file.name.slice(0, 120) || "fee-system file", text: await file.text() };
  }
  return { fileName: "Pasted transactions", text: String(form.get("contents") ?? "") };
}

export async function financeAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => { const v = form.get(name); return typeof v === "string" ? v : undefined; };
  let message = messages[operation];
  try {
    if (operation === "fee-record") await recordFee(current, { usn: value("usn"), code: value("code"), label: value("label"), amount: value("amount"), due: value("due") });
    else if (operation === "fee-decide") await decideFee(current, { record: value("record"), decision: value("decision"), reason: value("reason") });
    else if (operation === "fee-import") {
      const result = await importFeeTransactions(current, await fileText(form));
      message = `Imported ${result.lines} ${result.lines === 1 ? "line" : "lines"}: ${result.matched} matched, ${result.exceptions} to resolve.`;
    } else if (operation === "fee-resolve") await resolveFeeLine(current, { import: value("import"), line: value("line"), resolution: value("resolution"),
      record: value("record") || undefined, reason: value("reason") });
    else if (operation.startsWith("invoice-")) await changeInvoice(current, { operation: operation.slice(8), invoice: value("invoice"), expected: value("expected"),
      vendor: value("vendor"), number: value("number"), description: value("description"), amount: value("amount"), invoiceDate: value("invoiceDate"),
      due: value("due"), note: value("note"), payment: value("payment"), paidOn: value("paidOn"), statement: value("statement"), purchase: value("purchase") });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.map(issue => issue.message).find(text => /^(Enter|Use|Give|Write)\b/.test(text)) ?? "Check the required fields." };
    console.error("Finance write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message };
}
