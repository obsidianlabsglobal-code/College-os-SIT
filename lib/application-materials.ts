import { z } from "zod";
import { audit,WorkflowError } from "./assignments";
import { db,transaction } from "./db";
import type { Scope } from "./scope";

const currentStudent = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL";
const listing = z.uuid();
const command = z.discriminatedUnion("operation",[
  z.object({operation:z.literal("material-add"),listing,label:z.string().trim().min(1).max(160)}),
  z.object({operation:z.literal("material-mark"),listing,id:z.uuid(),done:z.boolean()}),
  z.object({operation:z.literal("material-remove"),listing,id:z.uuid()}),
]);
const unavailable=()=>new WorkflowError("This application or checklist item is unavailable.");

export async function myApplicationMaterials(scope:Scope) {
  if (scope.role!=="student") return [];
  return (await db.query<{id:string;listing_id:string;label:string;done:boolean;required:boolean}>(`SELECT id,listing_id,label,done_at IS NOT NULL AS done,
      requirement_id IS NOT NULL AS required
    FROM application_material WHERE institution_id=$1 AND student_id=$2 AND EXISTS (${currentStudent})
    ORDER BY created_at,id`,[scope.institution,scope.account])).rows;
}

export function changeApplicationMaterial(scope:Scope,raw:unknown) {
  if(scope.role!=="student") throw unavailable();
  const input=command.parse(raw);
  return transaction(async client=>{
    const owner=[scope.institution,scope.account];
    if (!(await client.query(currentStudent+" FOR SHARE",owner)).rowCount) throw unavailable();
    const key=[...owner,input.listing];
    const draft=await client.query(`SELECT 1 FROM opportunity_application
      WHERE institution_id=$1 AND student_id=$2 AND listing_id=$3 AND state='saved' FOR UPDATE`,key);
    if(!draft.rowCount) throw new WorkflowError("Only a saved application checklist can change.");
    let id:string|undefined;
    if(input.operation==="material-add"){
      id=(await client.query<{id:string}>(`INSERT INTO application_material (institution_id,student_id,listing_id,label)
        SELECT $1,$2,$3,$4 WHERE (SELECT count(*) FROM application_material WHERE institution_id=$1 AND student_id=$2 AND listing_id=$3)<20
        RETURNING id`,[...key,input.label])).rows[0]?.id;
      if(!id) throw new WorkflowError("This checklist already has 20 items.");
    }else if(input.operation==="material-mark"){
      id=(await client.query<{id:string}>(`UPDATE application_material SET done_at=CASE WHEN $5 THEN clock_timestamp() END
        WHERE institution_id=$1 AND student_id=$2 AND listing_id=$3 AND id=$4 RETURNING id`,[...key,input.id,input.done])).rows[0]?.id;
    }else{
      const {rows:[item]}=await client.query<{required:boolean}>(`SELECT requirement_id IS NOT NULL AS required FROM application_material
        WHERE institution_id=$1 AND student_id=$2 AND listing_id=$3 AND id=$4 FOR UPDATE`,[...key,input.id]);
      if(item?.required) throw new WorkflowError("The listing requires this material, so it stays on your checklist.");
      id=(await client.query<{id:string}>(`DELETE FROM application_material
        WHERE institution_id=$1 AND student_id=$2 AND listing_id=$3 AND id=$4 RETURNING id`,[...key,input.id])).rows[0]?.id;
    }
    if(!id) throw unavailable();
    await audit(client,scope,id,`career.${input.operation}`);
  });
}
