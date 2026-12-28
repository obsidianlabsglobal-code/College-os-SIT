"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { WorkflowError } from "../../lib/assignments";
import { changeFeed, decideSuggestion } from "../../lib/research-feeds";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";
import { STALE } from "../../lib/workflow-error";

const text = (form: FormData, name: string) => { const value = form.get(name); return typeof value === "string" ? value : undefined; };
const pick = (form: FormData, names: string[]) => Object.fromEntries(names.map(name => [name, text(form, name)]).filter(([, value]) => value !== undefined));

// FC-021: the office or a department head adds or removes an outside opportunity feed; the department head shares or
// dismisses a feed suggestion.
export async function researchFeedAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"), form.get("role"));
  const operation = form.get("operation");
  let message: string;
  try {
    if (operation === "feed-add") {
      await changeFeed(current, { operation: "add", ...pick(form, ["department", "label", "url"]) });
      message = "Feed added.";
    } else if (operation === "feed-remove") {
      await changeFeed(current, { operation: "remove", ...pick(form, ["feed"]) });
      message = "Feed removed. Its waiting suggestions are hidden.";
    } else if (operation === "suggestion-share") {
      await decideSuggestion(current, { operation: "share", ...pick(form, ["item", "kind", "title", "sponsor", "summary", "deadline"]) });
      message = "Shared with teachers in the department.";
    } else if (operation === "suggestion-dismiss") {
      await decideSuggestion(current, { operation: "dismiss", ...pick(form, ["item"]) });
      message = "Suggestion dismissed.";
    } else return { error: STALE };
  } catch (error) {
    if (error instanceof WorkflowError) return { error: error.message };
    if (error instanceof z.ZodError) {
      const first = error.issues[0]?.message;
      return { error: first && !/^(Invalid|Expected|Too)/.test(first) ? first : "Check the details and try again." };
    }
    console.error("Research feed action failed", { code: (error as { code?: string }).code ?? "unknown" });
    return { error: "Could not confirm the change. Refresh to check the current state." };
  }
  revalidatePath("/growth");
  return { message };
}
