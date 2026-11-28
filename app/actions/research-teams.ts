"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { scope } from "../../lib/scope";
import { WorkflowError } from "../../lib/assignments";
import { changeResearchTeam } from "../../lib/research-teams";
import type { ActionState } from "./workflow";

export async function researchTeamAction(_state:ActionState,form:FormData):Promise<ActionState> {
  const actor=await scope(form.get("institution"),form.get("role"));
  try {
    await changeResearchTeam(actor,{operation:form.get("operation"),project:form.get("project"),
      title:form.get("title"),capacity:Number(form.get("capacity"))});
  } catch (error) {
    if (error instanceof WorkflowError) return {error:error.message};
    if (error instanceof z.ZodError) return {error:"Enter a team name and a capacity from 2 to 20."};
    console.error("Research team write failed",{code:(error as {code?:string}).code??"unknown"});
    return {error:"Could not confirm the change. Refresh before retrying."};
  }
  revalidatePath("/growth");
  revalidatePath("/careers");
  return {message:"Saved."};
}
