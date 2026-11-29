"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decidePlan, draftPlan, linkActionToPlan, MAX_GOALS, revisePlan } from "../../lib/improvement-plans";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

// Leadership oversight writes added by claude-builder-3 (LE-011 plans and the rows that follow). Each call goes through its domain service.
const messages: Record<string, string> = { "plan-draft": "Plan sent to the principal.", "plan-revise": "Revised plan sent to the principal.",
  "plan-decide": "Decision recorded.", "plan-link": "Action linked to the plan." };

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
    } else return { error: "This action is unavailable." };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => i.code === "custom" || i.code === "too_small" && i.path[0] === "goals")?.message ?? "Check the required fields." };
    console.error("Oversight write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
