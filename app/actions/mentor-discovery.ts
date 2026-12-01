"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { changeMentorDiscovery } from "../../lib/mentor-discovery";
import { WorkflowError } from "../../lib/assignments";
import { scope } from "../../lib/scope";
import type { ActionState } from "./workflow";

export async function mentorDiscoveryAction(_state: ActionState, form: FormData): Promise<ActionState> {
  const current = await scope(form.get("institution"),form.get("role"));
  try {
    await changeMentorDiscovery(current,{
      operation:form.get("operation"), expertise:form.get("expertise"), faculty:form.get("faculty"),
      message:form.get("message"), revision:Number(form.get("revision")), request:form.get("request"), decision:form.get("decision"),
    });
  } catch (error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if (error instanceof z.ZodError) return {error:"Check the details and try again."};
    console.error("Mentor discovery action failed", {code:(error as {code?:string}).code ?? "unknown"});
    return {error:"Could not confirm the change. Refresh to check the current state."};
  }
  revalidatePath("/mentoring");
  return {message:"Saved."};
}
