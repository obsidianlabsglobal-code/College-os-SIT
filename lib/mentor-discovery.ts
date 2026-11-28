import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

const accountId = z.string().min(1).max(100);
const inputSchema = z.discriminatedUnion("operation", [
  z.object({ operation:z.literal("offer"), expertise:z.string().trim().min(1).max(240) }),
  z.object({ operation:z.literal("withdraw") }),
  z.object({ operation:z.literal("approve"), faculty:accountId, revision:z.number().int().positive() }),
  z.object({ operation:z.literal("request"), faculty:accountId, message:z.string().trim().min(1).max(500) }),
  z.object({ operation:z.literal("decide"), request:z.uuid(), decision:z.enum(["accepted","declined"]) }),
]);
const unavailable = () => new WorkflowError("This mentoring action is unavailable or the record has changed.");
const active = (account: string, role: string) =>
  `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=${account} AND role=${role} AND ended_at IS NULL`;
const requiredRole = { offer:"faculty", withdraw:"faculty", approve:"admin", request:"student", decide:"faculty" };

export function changeMentorDiscovery(scope: Scope, raw: unknown) {
  const input = inputSchema.parse(raw);
  if (scope.role !== requiredRole[input.operation]) throw unavailable();
  return transaction(async client => {
    const { institution, account, role } = scope;
    if (!(await client.query(active("$2", "$3") + " FOR SHARE", [institution,account,role])).rowCount) throw unavailable();

    if (input.operation === "offer") {
      await client.query(`INSERT INTO mentor_listing(institution_id,faculty_id,expertise,state) VALUES($1,$2,$3,'pending')
        ON CONFLICT(institution_id,faculty_id) DO UPDATE SET expertise=EXCLUDED.expertise,state='pending',revision=mentor_listing.revision+1`,
      [institution,account,input.expertise]);
    } else if (input.operation === "withdraw") {
      const changed = await client.query("UPDATE mentor_listing SET state='withdrawn',revision=revision+1 WHERE institution_id=$1 AND faculty_id=$2 AND state<>'withdrawn'",[institution,account]);
      if (!changed.rowCount) throw unavailable();
    } else if (input.operation === "approve") {
      if (!(await client.query(active("$2", "'faculty'") + " FOR SHARE",[institution,input.faculty])).rowCount) throw unavailable();
      const changed = await client.query("UPDATE mentor_listing SET state='published' WHERE institution_id=$1 AND faculty_id=$2 AND revision=$3 AND state='pending'",
        [institution,input.faculty,input.revision]);
      if (!changed.rowCount) throw unavailable();
    } else if (input.operation === "request") {
      if (account === input.faculty || !(await client.query(active("$2", "'faculty'") + " FOR SHARE",[institution,input.faculty])).rowCount) throw unavailable();
      const { rowCount } = await client.query("SELECT 1 FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2 AND state='published' FOR SHARE",[institution,input.faculty]);
      if (!rowCount) throw unavailable();
      const { rows:[request] } = await client.query<{id:string}>(`INSERT INTO mentor_contact_request(institution_id,faculty_id,student_id,message)
        VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`,[institution,input.faculty,account,input.message]);
      if (!request) throw new WorkflowError("You already have a pending request with this mentor.");
      await audit(client,scope,request.id,"mentor.contact_requested",undefined,input.faculty);
      return request.id;
    } else {
      const { rowCount } = await client.query(`UPDATE mentor_contact_request r SET state=$4
        WHERE r.institution_id=$1 AND r.id=$2 AND r.faculty_id=$3 AND r.state='pending'
          AND EXISTS (${active("r.student_id", "'student'")})`,[institution,input.request,account,input.decision]);
      if (!rowCount) throw unavailable();
      await audit(client,scope,input.request,`mentor.contact_${input.decision}`);
      return input.request;
    }
    await audit(client,scope,institution,`mentor.listing_${input.operation}`, input.operation === "approve" ? input.revision : undefined,
      input.operation === "approve" ? input.faculty : account);
  });
}

const pageSize = 12;
export async function mentorDiscovery(scope: Scope, page = 1) {
  const { institution, account, role } = scope;
  if (!["student","faculty","admin"].includes(role)) return { listings:[], requests:[], more:false };
  const args = [institution,account,role];
  const offset = Number.isSafeInteger(page) && page >= 1 && page <= 10000 ? (page-1)*pageSize : null;
  const [listings,requests] = await Promise.all([
    offset === null ? {rows:[]} : db.query<{id:string;name:string;expertise:string;state:string;revision:number}>(`SELECT l.faculty_id AS id,u.name,l.expertise,l.state,l.revision
      FROM mentor_listing l JOIN "user" u ON u.id=l.faculty_id
      WHERE l.institution_id=$1 AND EXISTS (${active("$2","$3")}) AND EXISTS (${active("l.faculty_id","'faculty'")})
      AND (($3='student' AND l.state='published' AND l.faculty_id<>$2) OR ($3='admin' AND l.state='pending') OR ($3='faculty' AND l.faculty_id=$2))
      ORDER BY u.name,u.id LIMIT 13 OFFSET $4`,[...args,offset]),
    role === "admin" ? {rows:[]} : db.query<{id:string;name:string;message:string;state:string}>(`SELECT r.id,u.name,r.message,r.state
      FROM mentor_contact_request r JOIN "user" u ON u.id=CASE WHEN $3='student' THEN r.faculty_id ELSE r.student_id END
      WHERE r.institution_id=$1 AND EXISTS (${active("$2","$3")})
      AND EXISTS (${active("r.student_id","'student'")}) AND EXISTS (${active("r.faculty_id","'faculty'")})
      AND (($3='student' AND r.student_id=$2) OR ($3='faculty' AND r.faculty_id=$2))
      ORDER BY (r.state='pending') DESC,r.created_at DESC,r.id LIMIT 13 OFFSET $4`,[...args,offset]),
  ]);
  return { listings:listings.rows.slice(0,pageSize), requests:requests.rows.slice(0,pageSize),
    more:listings.rows.length>pageSize || requests.rows.length>pageSize };
}
