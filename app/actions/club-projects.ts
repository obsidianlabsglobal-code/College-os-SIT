"use server";

import { revalidatePath } from "next/cache";
import { WorkflowError } from "../../lib/assignments";
import { updateClubProject } from "../../lib/club-projects";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

export async function clubProjectAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  try {
    await updateClubProject(actor,Object.fromEntries(form));
  } catch(error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if ((error as {name?:string}).name==="ZodError") return {error:"Check the required fields and dates."};
    console.error("Club project write failed",{code:(error as {code?:string}).code??"unknown"});
    return {error:"The change could not be confirmed. Refresh and try again."};
  }
  revalidatePath("/clubverse","layout");
  return {message:"Saved."};
}
