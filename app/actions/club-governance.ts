"use server";

import { revalidatePath } from "next/cache";
import { WorkflowError } from "../../lib/assignments";
import { updateRecognition } from "../../lib/club-recognition";
import { updateClubElection } from "../../lib/club-elections";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

export async function clubGovernanceAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  const input=Object.fromEntries(form);
  try {
    if (["recognition-policy","invite-founder","accept-founder","withdraw-founder"].includes(String(input.operation))) await updateRecognition(actor,input);
    else await updateClubElection(actor,input);
  } catch(error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if ((error as {name?:string}).name==="ZodError") return {error:"Check the required fields and voting dates."};
    console.error("Club governance write failed",{ code:(error as {code?:string}).code??"unknown" });
    return {error:"The change could not be confirmed. Refresh and try again."};
  }
  revalidatePath("/clubverse","layout");
  return {message:"Saved."};
}
