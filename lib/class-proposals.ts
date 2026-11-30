import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

const wall = z.iso.datetime({local:true,precision:-1}).refine(value => !value.endsWith("Z"));
const proposal = z.object({session:z.uuid(),revision:z.number().int().min(0),start:wall,end:wall,reason:z.string().trim().min(1).max(500)});
const authorized = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
 AND EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
 JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
 WHERE o.institution_id=s.institution_id AND o.id=s.offering_id)
 AND ($3='admin' OR ($3='faculty' AND s.faculty_id=$2 AND EXISTS (SELECT 1 FROM roster r
 WHERE (r.institution_id,r.offering_id,r.account_id,r.role)=(s.institution_id,s.offering_id,$2,'faculty') AND r.ended_at IS NULL)))`;

export async function proposeClassChange(scope:Scope,raw:unknown) {
  const input=proposal.parse(raw);
  if(scope.role!=="faculty")throw new WorkflowError("This class is unavailable.");
  return transaction(async client=>{
    const session=await client.query(`SELECT s.id FROM class_session s WHERE s.institution_id=$1 AND s.id=$4 AND ${authorized}
      AND s.state='published' AND lower(s.slot)>now() AND s.revision=$5 FOR UPDATE`,[scope.institution,scope.account,scope.role,input.session,input.revision]);
    if (session.rowCount) {
      const grant = await client.query(`SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL
        AND r.offering_id=(SELECT offering_id FROM class_session WHERE institution_id=$1 AND id=$3) FOR SHARE OF r,m`,[scope.institution,scope.account,input.session]);
      if (!grant.rowCount) throw new WorkflowError("This teaching assignment is unavailable.");
    }
    if(!session.rowCount)throw new WorkflowError("This class changed or is unavailable. Refresh before proposing a change.");
    const {rows:[saved]}=await client.query<{id:string}>(`INSERT INTO class_change_proposal (institution_id,session_id,session_revision,faculty_id,starts_at,ends_at,reason)
      SELECT $1,$2,$3,$4,$5::timestamp,$6::timestamp,$7 WHERE $6::timestamp>$5::timestamp
      AND $5::timestamp > (SELECT now() AT TIME ZONE timezone FROM institution WHERE id=$1)
      AND NOT EXISTS (SELECT 1 FROM class_change_proposal WHERE institution_id=$1 AND session_id=$2 AND status='pending') RETURNING id`,
      [scope.institution,input.session,input.revision,scope.account,input.start,input.end,input.reason]);
    if(!saved)throw new WorkflowError("Check the proposed time or review the pending proposal first.");
    await audit(client,scope,saved.id,"class.change_proposed",input.revision);
    return saved.id;
  });
}

export async function classProposals(scope:Scope,session:string) {
  return (await db.query<{id:string;status:string;reason:string;start:string;end:string;session_revision:number;decision_reason:string|null}>(`SELECT p.id,p.status,p.reason,
    to_char(p.starts_at,'YYYY-MM-DD"T"HH24:MI') AS start,to_char(p.ends_at,'YYYY-MM-DD"T"HH24:MI') AS end,p.session_revision,p.decision_reason
    FROM class_change_proposal p JOIN class_session s ON (s.institution_id,s.id)=(p.institution_id,p.session_id)
    WHERE s.institution_id=$1 AND s.id=$4 AND ${authorized} ORDER BY p.created_at DESC,p.id LIMIT 20`,[scope.institution,scope.account,scope.role,session])).rows;
}

export async function rejectClassProposal(scope:Scope,raw:unknown) {
  const input=z.object({id:z.uuid(),reason:z.string().trim().min(1).max(500)}).parse(raw);
  if(scope.role!=="admin")throw new WorkflowError("This proposal is unavailable.");
  return transaction(async client=>{
    const {rows:[saved]}=await client.query<{id:string}>(`UPDATE class_change_proposal p SET status='rejected',decided_at=clock_timestamp(),decided_by=$2,decision_reason=$5
      FROM class_session s WHERE (s.institution_id,s.id)=(p.institution_id,p.session_id) AND p.institution_id=$1 AND p.id=$4
      AND p.status='pending' AND ${authorized} RETURNING p.id`,[scope.institution,scope.account,scope.role,input.id,input.reason]);
    if(!saved)throw new WorkflowError("This proposal changed or is unavailable.");
    await audit(client,scope,saved.id,"class.change_rejected",0);
    return saved.id;
  });
}
