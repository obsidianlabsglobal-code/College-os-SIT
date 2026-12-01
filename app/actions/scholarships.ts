"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { advanceApplication, applyForScholarship, changeScheme } from "../../lib/scholarships";
import type { ActionState } from "./workflow";

const done: Record<string, string> = { post: "Scheme posted.", withdraw: "Done.", apply: "Application sent to the office.",
  route: "Sent to the principal.", decide: "Decision recorded." };

export async function scholarshipAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const field = (name: string) => form.get(name) ?? undefined;
  try {
    if (operation === "post" || (operation === "withdraw" && form.get("scheme"))) {
      await changeScheme(current, { operation, scheme: field("scheme"), name: field("name"), sponsor: field("sponsor"), summary: field("summary"),
        min_semester: field("min_semester"), max_semester: field("max_semester"), closes_on: field("closes_on"),
        min_marks_percent: field("min_marks_percent") });
    } else if (operation === "apply") {
      await applyForScholarship(current, { scheme: field("scheme"), statement: field("statement") });
    } else {
      await advanceApplication(current, { operation, application: field("application"), note: field("note"), decision: field("decision"), reason: field("reason") });
    }
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields. The highest semester cannot be below the lowest, and the lowest marks must be a whole number from 1 to 100." };
    console.error("Scholarship write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh before retrying." };
  }
  revalidatePath("/scholarships");
  revalidatePath("/approvals/delegated");
  return { message: done[operation] ?? "Saved." };
}
