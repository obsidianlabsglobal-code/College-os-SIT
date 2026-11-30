"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { orderPortfolio } from "../../lib/student-life";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

// AGST-015: a student moves a portfolio entry; the form carries the whole new order, which the service checks.
export async function portfolioOrderAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  try {
    await orderPortfolio(current, { order: form.getAll("order").map(String) });
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Refresh the page and try again." };
    console.error("Portfolio order failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check your portfolio." };
  }
  revalidatePath("/", "layout");
  return { message: "Portfolio order saved." };
}
