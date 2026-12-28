"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideCriterion, fileEvidence, proposeCriterion } from "../../lib/accreditation";
import { chargeRequest, decideBudget, draftBudget, MAX_HEADS, recordExpenditure, reviseBudget, voidExpenditure } from "../../lib/budgets";
import { parseUpload } from "../../lib/files";
import { setRenewalReminder, uploadAgreementDocument } from "../../lib/partnerships";
import { decidePlan, draftPlan, linkActionToPlan, MAX_GOALS, revisePlan } from "../../lib/improvement-plans";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// Leadership oversight writes added by claude-builder-3 (LE-011 plans and the rows that follow). Each call goes through its domain service.
const messages: Record<string, string> = { "plan-draft": "Plan sent to the principal.", "plan-revise": "Revised plan sent to the principal.",
  "plan-decide": "Decision recorded.", "plan-link": "Action linked to the plan.", "criterion-propose": "Criterion sent to the principal.",
  "criterion-decide": "Decision recorded.", "evidence-file": "Evidence filed under the criterion.", "agreement-document": "Agreement document uploaded.",
  "agreement-reminder": "Renewal reminder updated.", "budget-draft": "Budget sent to the principal.", "budget-revise": "Revised budget sent to the principal.",
  "budget-decide": "Decision recorded.", "budget-charge": "Purchase charged to the budget head.", "budget-spend": "Spending recorded.", "budget-void": "Entry voided." };

/** Budget heads from numbered form fields; rows left empty are ignored. */
function heads(form: FormData) {
  const rows = [];
  for (let n = 1; n <= MAX_HEADS; n += 1) {
    const name = String(form.get(`head${n}`) ?? "").trim(), amount = String(form.get(`amount${n}`) ?? "").trim();
    const department = String(form.get(`department${n}`) ?? "").trim();
    if (name || amount) rows.push({ name, amount, department: department || undefined });
  }
  return rows;
}

/** Goal and target pairs from numbered form fields; rows left empty are ignored. */
function goals(form: FormData) {
  const rows = [];
  for (let n = 1; n <= MAX_GOALS; n += 1) {
    const goal = String(form.get(`goal${n}`) ?? "").trim(), target = String(form.get(`target${n}`) ?? "").trim();
    if (goal || target) rows.push({ goal, target });
  }
  return rows;
}

export async function oversightAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "plan-draft") await draftPlan(current, { title: value("title"), purpose: value("purpose"), department: value("department"),
      starts: value("starts"), ends: value("ends"), goals: goals(form) });
    else if (operation === "plan-revise") await revisePlan(current, { plan: value("plan"), revision: value("revision"), title: value("title"), purpose: value("purpose"),
      starts: value("starts"), ends: value("ends"), goals: goals(form) });
    else if (operation === "plan-decide") await decidePlan(current, { plan: value("plan"), revision: value("revision"), decision: value("decision"), reason: value("reason") });
    else if (operation === "plan-link") {
      const [plan, goal] = String(value("goal") ?? "").split("|");
      await linkActionToPlan(current, { action: value("action"), plan, goal });
    } else if (operation === "criterion-propose") await proposeCriterion(current, { framework: value("framework"), code: value("code"), title: value("title"),
      description: value("description"), applicability: value("applicability") });
    else if (operation === "criterion-decide") await decideCriterion(current, { criterion: value("criterion"), decision: value("decision"), reason: value("reason") });
    else if (operation === "evidence-file") await fileEvidence(current, { evidence: value("evidence"), criterion: value("criterion") });
    else if (operation === "agreement-document") {
      const file = await parseUpload(form.get("file")).catch((error: Error) => { throw new WorkflowError(error.message); });
      await uploadAgreementDocument(current, { agreement: value("agreement"), note: value("note") }, file);
    } else if (operation === "agreement-reminder") await setRenewalReminder(current, { agreement: value("agreement"), days: value("days") });
    else if (operation === "budget-draft") await draftBudget(current, { financial_year: value("financial_year"), title: value("title"), heads: heads(form) });
    else if (operation === "budget-revise") await reviseBudget(current, { budget: value("budget"), revision: value("revision"), title: value("title"), heads: heads(form) });
    else if (operation === "budget-decide") await decideBudget(current, { budget: value("budget"), revision: value("revision"), decision: value("decision"), reason: value("reason") });
    else if (operation === "budget-charge") await chargeRequest(current, { request: value("request"), head: value("head") });
    else if (operation === "budget-spend") await recordExpenditure(current, { head: value("head"), amount: value("amount"), spent_on: value("spent_on"),
      reference: value("reference"), description: value("description"), request: value("request") });
    else if (operation === "budget-void") await voidExpenditure(current, { entry: value("entry"), reason: value("reason") });
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => i.code === "custom" || ((i.code === "too_small" || i.code === "too_big") && ["goals", "heads", "reason", "days", "remind_days"].includes(String(i.path[0]))))?.message ?? "Check the required fields." };
    console.error("Oversight write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
