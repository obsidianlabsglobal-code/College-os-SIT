"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { changeResearchTeam, setResearchInvitePreference } from "../../lib/research-teams";
import type { ActionState } from "./workflow";

export async function researchTeamAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  try {
    const operation = form.get("operation");
    if (operation === "enable-invites" || operation === "disable-invites") {
      await setResearchInvitePreference(actor,operation === "enable-invites");
    } else {
      await changeResearchTeam(actor,{operation,project:form.get("project"),student:form.get("student"),
        title:form.get("title"),capacity:Number(form.get("capacity"))});
    }
  } catch (error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if (error instanceof z.ZodError) return {error:"Check the team details or selected student."};
    console.error("Research team write failed",{code:(error as {code?:string}).code??"unknown"});
    return {error:"Could not confirm the change. Refresh before retrying."};
  }
  revalidatePath("/growth");
  revalidatePath("/careers");
  return {message:"Saved."};
}
