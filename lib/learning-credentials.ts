import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const text = (max: number) => z.string().trim().min(1).max(max);
const member = `SELECT 1 FROM membership m WHERE m.institution_id=$1
  AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL`;
const activeStudent = `EXISTS (SELECT 1 FROM membership sm JOIN roster r USING (institution_id,account_id,role)
  JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
  WHERE sm.institution_id=k.institution_id AND sm.account_id=k.student_id AND sm.role='student'
    AND sm.ended_at IS NULL AND r.ended_at IS NULL AND d.active)`;
const unavailable = () => new WorkflowError("This credential is unavailable or has already changed.");

const command = z.discriminatedUnion("operation", [
  z.object({operation:z.literal("credential-submit"), title:text(140), issuer:text(140), earnedOn:z.iso.date(), source:z.url({protocol:/^https$/}).max(2048).refine(value => {
    const url = new URL(value);
    return !url.username && !url.password;
  })}),
  z.object({operation:z.literal("credential-withdraw"), id:z.uuid()}),
  z.object({operation:z.literal("credential-review"), id:z.uuid(), decision:z.enum(["verified","returned"]), reason:text(500)}),
]);

export function changeCredential(scope: Scope, raw: unknown) {
  const input = command.parse(raw);
  if (scope.role !== (input.operation === "credential-review" ? "admin" : "student")) throw unavailable();
  return transaction(async client => {
    const key = [scope.institution,scope.account,scope.role];
    if (!(await client.query(member + " FOR SHARE",key)).rowCount) throw unavailable();
    if (scope.role === "student" && !(await client.query(`SELECT 1 FROM (SELECT $1::uuid AS institution_id,$2::text AS student_id) k WHERE ${activeStudent}`,key.slice(0,2))).rowCount)
      throw unavailable();
    let id: string | undefined;
    if (input.operation === "credential-submit") {
      id = (await client.query<{id:string}>(`INSERT INTO learning_credential (institution_id,student_id,title,issuer,earned_on,evidence_url)
        SELECT id,$2,$3,$4,$5,$6 FROM institution WHERE id=$1 AND $5::date <= (clock_timestamp() AT TIME ZONE timezone)::date RETURNING id`,
      [scope.institution,scope.account,input.title,input.issuer,input.earnedOn,input.source])).rows[0]?.id;
      if (!id) throw new WorkflowError("Choose a date that has already passed or is today.");
    } else if (input.operation === "credential-withdraw") {
      id = (await client.query<{id:string}>(`UPDATE learning_credential SET withdrawn_at=clock_timestamp()
        WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND withdrawn_at IS NULL RETURNING id`,
      [scope.institution,scope.account,input.id])).rows[0]?.id;
    } else {
      id = (await client.query<{id:string}>(`UPDATE learning_credential k SET decision=$3,reason=$4,reviewed_by=$5,reviewed_at=clock_timestamp()
        WHERE institution_id=$1 AND id=$2 AND decision IS NULL AND withdrawn_at IS NULL AND ${activeStudent} RETURNING id`,
      [scope.institution,input.id,input.decision,input.reason,scope.account])).rows[0]?.id;
    }
    if (!id) throw unavailable();
    await audit(client,scope,id,`career.${input.operation}`);
  });
}

export async function learningCredentials(scope: Scope) {
  if (scope.role !== "student" && scope.role !== "admin") return [];
  return (await db.query<{id:string;title:string;issuer:string;earned_on:string;evidence_url:string;decision:"verified"|"returned"|null;reason:string|null;student:string|null}>(`
    SELECT k.id,k.title,k.issuer,k.earned_on::text,k.evidence_url,k.decision,k.reason,CASE WHEN $3='admin' THEN ${studentName("$1", "u.id", "u.name")} END AS student
    FROM learning_credential k JOIN "user" u ON u.id=k.student_id
    WHERE k.institution_id=$1 AND k.withdrawn_at IS NULL AND EXISTS (${member})
      AND ${activeStudent} AND (($3='admin' AND k.decision IS NULL) OR ($3='student' AND k.student_id=$2))
    ORDER BY k.submitted_at DESC,k.id LIMIT 50`,[scope.institution,scope.account,scope.role])).rows;
}
