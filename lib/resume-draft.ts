import { z } from "zod";
import { audit,WorkflowError } from "./assignments";
import { db,transaction } from "./db";
import type { Scope } from "./scope";

const own = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL";
const input = z.object({ body:z.string().trim().min(1).max(12000), expected:z.number().int().nonnegative() });
export async function savedResumeDraft(scope: Scope) {
  if (scope.role !== "student") return null;
  const {rows:[draft]} = await db.query<{body:string;revision:number;updated_at:Date}>(`SELECT body,revision,updated_at FROM resume_draft
    WHERE institution_id=$1 AND student_id=$2 AND EXISTS (${own})`,[scope.institution,scope.account]);
  return draft ?? null;
}

export function saveResumeDraft(scope:Scope, raw:unknown) {
  const request = input.parse(raw);
  if (scope.role !== "student") throw new WorkflowError("Only the student can edit this résumé.");
  return transaction(async client => {
    const owner=[scope.institution,scope.account];
    if (!(await client.query(own+" FOR SHARE",owner)).rowCount) throw new WorkflowError("Only the student can edit this résumé.");
    const {rows:[saved]}=await client.query<{id:string;revision:number}>(`INSERT INTO resume_draft (institution_id,student_id,body)
      SELECT $1,$2,$3 WHERE $4=0 OR EXISTS (SELECT 1 FROM resume_draft WHERE institution_id=$1 AND student_id=$2)
      ON CONFLICT (institution_id,student_id) DO UPDATE SET body=EXCLUDED.body,
        revision=resume_draft.revision+1,updated_at=clock_timestamp()
      WHERE resume_draft.revision=$4 RETURNING id,revision`,[...owner,request.body,request.expected]);
    if (!saved) throw new WorkflowError("This draft has changed in another tab. Copy your edits, then reload and review the saved version.");
    await audit(client,scope,saved.id,"career.resume_draft_saved",saved.revision);
  });
}
