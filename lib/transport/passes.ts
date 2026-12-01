import {z} from "zod";
import type {Scope} from "../scope";
import {db,transaction} from "../db";
import {audit,WorkflowError} from "../assignments";
import {accountInActiveDepartmentSql} from "../active-departments";
import {holdRiderDepartment,holdTransportMember,transportMemberSql} from "./catalog";

const form=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("issue-pass"),student:z.string().trim().min(1).max(100),from:z.iso.date(),to:z.iso.date()}),
  z.object({operation:z.literal("revoke-pass"),pass:z.uuid()})
]);
const unavailable=()=>new WorkflowError("That transport pass or rider is unavailable.");
export async function changeTransportPass(s:Scope,raw:unknown){
  const i=form.parse(raw);
  return transaction(async c=>{
    await holdTransportMember(c,s,"transport");
    if(i.operation==="revoke-pass"){
      const {rows:[item]}=await c.query<{student_id:string}>(`
        UPDATE transport_pass SET revoked_at=clock_timestamp(),revoked_by=$3
        WHERE institution_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING student_id`,[s.institution,i.pass,s.account]);
      if(!item)throw unavailable();
      await audit(c,s,i.pass,"transport.pass_revoked",undefined,item.student_id);
      return i.pass;
    }
    const days=(Date.parse(i.to)-Date.parse(i.from))/86_400_000;
    if(!Number.isInteger(days)||days<0||days>365)throw new WorkflowError("Choose ordered pass dates no more than one year apart.");
    const rider:Scope={institution:s.institution,account:i.student,role:"student"};
    await holdTransportMember(c,rider,"student",true);
    await holdRiderDepartment(c,rider);
    const {rows:[choice]}=await c.query<{route_id:string}>(`
      SELECT p.route_id FROM transport_choice p JOIN transport_route r ON (r.institution_id,r.id)=(p.institution_id,p.route_id)
      WHERE p.institution_id=$1 AND p.student_id=$2 AND r.active AND r.published_revision IS NOT NULL FOR UPDATE OF p`,[s.institution,i.student]);
    if(!choice)throw unavailable();
    const {rows:[pass]}=await c.query<{id:string}>(`
      INSERT INTO transport_pass(institution_id,student_id,route_id,valid_from,valid_to,issued_by)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (institution_id,student_id) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
      [s.institution,i.student,choice.route_id,i.from,i.to,s.account]);
    if(!pass)throw new WorkflowError("Revoke the rider’s previous pass before issuing another.");
    await audit(c,s,pass.id,"transport.pass_issued",undefined,i.student);
    return pass.id;
  });
}
type PassStatus="valid"|"expired"|"pending"|"revoked"|"route_changed";
type PassRow={id:string;route:string;student:string;starts:string;ends:string;status:PassStatus};
const statusSql=`CASE WHEN p.revoked_at IS NOT NULL THEN 'revoked' WHEN p.route_id IS DISTINCT FROM c.route_id OR NOT r.active THEN 'route_changed'
  WHEN p.valid_from>(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date THEN 'pending'
  WHEN p.valid_to<(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date THEN 'expired' ELSE 'valid' END`;
const passRows=`SELECT p.id,p.student_id AS student,r.label AS route,to_char(p.valid_from,'YYYY-MM-DD') AS starts,
    to_char(p.valid_to,'YYYY-MM-DD') AS ends,${statusSql} AS status
  FROM transport_pass p JOIN transport_route r ON (r.institution_id,r.id)=(p.institution_id,p.route_id)
  LEFT JOIN transport_choice c ON (c.institution_id,c.student_id)=(p.institution_id,p.student_id)`;
export async function riderTransportPass(s:Scope){
  if(s.role!=="student")return null;
  return (await db.query<PassRow>(`${passRows} WHERE p.institution_id=$1 AND p.student_id=$2
    AND EXISTS (${transportMemberSql("$2","'student'")}) AND ${accountInActiveDepartmentSql("$2")}
    ORDER BY (p.revoked_at IS NULL) DESC,p.issued_at DESC,p.id LIMIT 1`,[s.institution,s.account])).rows[0]??null;
}
export async function officeTransportPasses(s:Scope){
  if(s.role!=="transport")return {eligible:[] as {id:string;name:string;route:string}[],passes:[] as PassRow[]};
  const args=[s.institution,s.account];
  const [eligible,passes]=await Promise.all([
    db.query<{id:string;name:string;route:string}>(`SELECT c.student_id AS id,u.name,r.label AS route
      FROM transport_choice c JOIN "user" u ON u.id=c.student_id JOIN transport_route r ON (r.institution_id,r.id)=(c.institution_id,c.route_id)
      WHERE c.institution_id=$1 AND r.active AND r.published_revision IS NOT NULL AND EXISTS (${transportMemberSql("$2","'transport'")})
      AND EXISTS (${transportMemberSql("c.student_id","'student'")}) AND ${accountInActiveDepartmentSql("c.student_id")} ORDER BY u.name LIMIT 300`,args),
    db.query<PassRow>(`${passRows} WHERE p.institution_id=$1 AND EXISTS (${transportMemberSql("$2","'transport'")})
      ORDER BY (p.revoked_at IS NULL) DESC,p.issued_at DESC,p.id LIMIT 300`,args)
  ]);
  return {eligible:eligible.rows,passes:passes.rows};
}
