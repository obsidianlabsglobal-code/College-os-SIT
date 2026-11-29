"use server";

import { revalidatePath } from "next/cache";
import { WorkflowError } from "../../lib/assignments";
import { updateClubFinance } from "../../lib/club-finance";
import { updateClubEquipment } from "../../lib/club-equipment";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

export async function clubFinanceAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  const input=Object.fromEntries(form);
  try {
    if (String(input.operation).startsWith("equipment-")) await updateClubEquipment(actor,input);
    else await updateClubFinance(actor,input);
  } catch(error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if ((error as {name?:string}).name==="ZodError") return {error:"Check the required fields and enter a valid amount."};
    console.error("Club finance or equipment write failed",{ code:(error as {code?:string}).code??"unknown" });
    return {error:"The change could not be confirmed. Refresh and try again."};
  }
  revalidatePath("/clubverse","layout");
  return {message:"Saved."};
}
