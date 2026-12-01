"use server";

import { revalidatePath } from "next/cache";
import { WorkflowError } from "../../lib/assignments";
import { officeAffiliateChange,updateAffiliateMembership } from "../../lib/club-affiliates";
import { updateClubRecords } from "../../lib/club-records";
import { account,scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

function failure(error:unknown) {
  if (error instanceof WorkflowError) return {error:error.message};
  if ((error as {name?:string}).name==="ZodError") return {error:"Check the required fields and dates."};
  console.error("Club record write failed",{code:(error as {code?:string}).code??"unknown"});
  return {error:"The change could not be confirmed. Refresh and try again."};
}
export async function clubRecordAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  try { await updateClubRecords(actor,Object.fromEntries(form)); }
  catch(error) { return failure(error); }
  revalidatePath("/clubverse","layout");
  return {message:"Saved."};
}
export async function affiliateOfficeAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  try { await officeAffiliateChange(actor,Object.fromEntries(form)); }
  catch(error) { return failure(error); }
  revalidatePath("/clubverse/affiliates");
  return {message:"Saved."};
}
export async function affiliateMemberAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const user=await account();
  try { await updateAffiliateMembership(user.id,Object.fromEntries(form)); }
  catch(error) { return failure(error); }
  revalidatePath("/clubverse/affiliates");
  return {message:"Saved."};
}
