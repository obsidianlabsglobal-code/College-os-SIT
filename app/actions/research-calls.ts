"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { changeCall, noteInterest } from "../../lib/research-calls";
import type { ActionState } from "./workflow";

export async function researchCallAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const current = await scope(form.get("institution"),form.get("role"));
  const operation = form.get("operation");
  try {
    if (operation === "interest" || operation === "uninterest") {
      await noteInterest(current,{call:form.get("call"),interested:operation === "interest",project:form.get("project") || undefined});
    } else {
      await changeCall(current,{operation,call:form.get("call"),department:form.get("department"),kind:form.get("kind"),
        title:form.get("title"),sponsor:form.get("sponsor"),summary:form.get("summary"),deadline:form.get("deadline")});
    }
  } catch (error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if (error instanceof z.ZodError) return {error:"Check the type, title, sponsor, summary and closing date."};
    console.error("Research opportunity write failed",{code:(error as {code?:string}).code??"unknown"});
    return {error:"Could not confirm the change. Refresh before retrying."};
  }
  revalidatePath("/growth");
  return {message:operation === "interest" ? "Noted. Your department head can see it." : "Saved."};
}
