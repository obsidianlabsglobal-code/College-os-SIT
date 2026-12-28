"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { decideTravel, requestTravel, withdrawTravel } from "../../lib/sports-travel";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const messages: Record<string, string> = { request: "Travel request sent to the office.", decide: "Decision recorded.", withdraw: "Travel request withdrawn." };

export async function sportsTravelAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = String(form.get("operation"));
  const value = (name: string) => form.get(name) || undefined;
  try {
    if (operation === "request") {
      const [team, tournament] = String(value("entry") ?? "").split("|");
      await requestTravel(current, { team, tournament, destination: value("destination"), purpose: value("purpose"), departs: value("departs"), returns: value("returns") });
    } else if (operation === "decide") await decideTravel(current, { travel: value("travel"), decision: value("decision"), reason: value("reason") });
    else if (operation === "withdraw") await withdrawTravel(current, value("travel"));
    else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Check the required fields." };
    console.error("Sports travel write failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current record." };
  }
  revalidatePath("/", "layout");
  return { message: messages[operation] };
}
