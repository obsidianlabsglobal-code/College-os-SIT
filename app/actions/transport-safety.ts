"use server";
import {revalidatePath} from "next/cache";
import {z} from "zod";
import {WorkflowError} from "../../lib/assignments";
import {scope} from "../../lib/scope";
import {changeTransportSafety} from "../../lib/transport/safety-office";
import type {ActionState} from "./workflow";

export async function transportSafetyAction(_prior:ActionState,form:FormData):Promise<ActionState>{
  const s=await scope(form.get("institution"),form.get("role"));
  try{
    const operation=form.get("operation");
    await changeTransportSafety(s,{operation,procedure:form.get("procedure"),channel:form.get("channel"),
      guidance:form.get("guidance"),trip:form.get("trip"),driver:form.get("driver"),conductor:form.get("conductor")});
    revalidatePath("/transport/safety");
    revalidatePath("/transport");
    return {message:operation==="approve-guidance"?"Emergency guidance published.":operation==="decline-guidance"?"Proposal declined.":operation==="propose-guidance"?"Sent to the principal for review.":"Trip crew saved."};
  }catch(error){
    if(error instanceof WorkflowError)return {error:error.message};
    if(error instanceof z.ZodError)return {error:"Check the fields and try again."};
    throw error;
  }
}
