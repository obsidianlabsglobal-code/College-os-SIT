"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideCondonation, freezeEligibility, requestCondonation, reviewCondonation, saveEligibilityRule } from "../../lib/see-eligibility";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

/** SA-016 / SA-007 eligibility writes. Authorization and validation live in lib/see-eligibility. */
export async function eligibilityAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => String(form.get(name) ?? "").trim() || undefined;
  let done: string;
  try {
    if (operation === "rule-save") {
      await saveEligibilityRule(current, { scheme: value("scheme"), revision: value("revision"), cie_max_marks: value("cie_max_marks"), cie_min_percent: value("cie_min_percent"),
        attendance_min_percent: value("attendance_min_percent"), condonation_floor_percent: value("condonation_floor_percent"), confirmed: value("confirmed"), source: value("source") });
      done = "rule";
    } else if (operation === "condonation-request") {
      await requestCondonation(current, { offering: value("offering"), student: value("student"), reason: value("reason") });
      done = "requested";
    } else if (operation === "condonation-review") {
      await reviewCondonation(current, { condonation: value("condonation"), decision: value("decision"), reason: value("reason") });
      done = value("decision") === "recommend" ? "recommended" : "declined";
    } else if (operation === "condonation-decide") {
      await decideCondonation(current, { condonation: value("condonation"), decision: value("decision"), reason: value("reason") });
      done = value("decision") === "approve" ? "approved" : "declined";
    } else if (operation === "freeze") {
      await freezeEligibility(current, { offering: value("offering"), confirm: value("confirm") });
      done = "frozen";
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues.find(i => !i.message.startsWith("Invalid") && !i.message.startsWith("Too"))?.message
      ?? "Check the details: percentages from 0 to 100, a CIE maximum from 1 to 200, and a reason of up to 500 characters." };
    console.error("Eligibility write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/eligibility");
  const offering = value("offering");
  redirect(`/eligibility?${workspaceQuery(current)}${offering ? `&offering=${encodeURIComponent(offering)}` : ""}&done=${done}`);
}
