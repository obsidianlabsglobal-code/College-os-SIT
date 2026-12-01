"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { changeOpening } from "../../lib/research-openings";
import type { ActionState } from "./workflow";

export async function researchOpeningAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const current = await scope(form.get("institution"),form.get("role"));
  try {
    const expected = z.string().regex(/^\d+$/).transform(Number).parse(form.get("expected"));
    await changeOpening(current,{expected,operation:form.get("operation"),project:form.get("project"),
      title:form.get("title"),summary:form.get("summary"),deadline:form.get("deadline"),room:form.get("room") || undefined});
  } catch (error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if (error instanceof z.ZodError) return {error:"Check the title, summary and closing date."};
    console.error("Research opening write failed",{code:(error as {code?:string}).code??"unknown"});
    return {error:"Could not confirm the change. Refresh before retrying."};
  }
  revalidatePath("/growth");
  revalidatePath("/careers");
  return {message:"Saved."};
}
