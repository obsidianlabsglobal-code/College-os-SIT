"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { changeLearning } from "../../lib/personal-learning";
import { WorkflowError } from "../../lib/assignments";
import type { ActionState } from "./workflow";

export async function learningAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  try {
    await changeLearning(actor,{
      operation:form.get("operation"),id:form.get("id"),title:form.get("title"),kind:form.get("kind"),date:form.get("date"),
      minutes:Number(form.get("minutes")),goal:form.get("goal")||null,offering:form.get("offering"),question:form.get("question"),
      version:Number(form.get("version")),explanation:form.get("explanation"),answer:form.get("answer"),
    });
  } catch (error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if (error instanceof z.ZodError) return {error:"Check the form and try again."};
    console.error("Learning write failed",{code:(error as {code?:string}).code??"unknown"});
    return {error:"The change could not be confirmed. Refresh to check before trying again."};
  }
  revalidatePath("/learning");
  revalidatePath("/learning/practice");
  return {message:"Saved."};
}
