"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideLabAllocation, requestLabAllocation, setLabDepartment } from "../../lib/department-labs";
import { scope, workspaceQuery } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

// DH-018: lab allocation requests (HOD), decisions on them and lab records (office). Each form leaves the page once it
// is saved, so the page shows a fixed confirmation for the done key and returns to the same day or week.
export async function departmentLabAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => typeof form.get(name) === "string" && form.get(name) !== "" ? String(form.get(name)) : undefined;
  let done: string;
  try {
    if (operation === "request") {
      await requestLabAllocation(current, { room: value("room"), offering: value("offering"), purpose: value("purpose"), repeat: value("repeat"),
        first_on: value("first_on"), last_on: value("last_on"), starts: value("starts"), minutes: value("minutes") });
      done = "requested";
    } else if (operation === "decide") {
      await decideLabAllocation(current, { allocation: value("allocation"), decision: value("decision"), reason: value("reason") });
      done = value("decision") === "approved" ? "approved" : "declined";
    } else if (operation === "assign") {
      await setLabDepartment(current, { resource: value("resource"), department: String(form.get("department") ?? "") });
      done = "assigned";
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Department lab write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/facilities");
  const keep = ["date", "span"].map(name => z.string().regex(/^[\w-]{1,10}$/).safeParse(form.get(`view_${name}`)))
    .map((parsed, n) => parsed.success ? `&${["date", "span"][n]}=${parsed.data}` : "").join("");
  redirect(`/facilities/labs?${workspaceQuery(current)}${keep}&done=${done}`);
}
