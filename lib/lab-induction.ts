import type { PoolClient } from "pg";
import { z } from "zod";
import { audit,WorkflowError } from "./assignments";
import { db,transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const memberSql = (account:string,role:string,department:string) => `SELECT 1 FROM membership m JOIN roster r USING (institution_id,account_id,role)
  JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
  WHERE m.institution_id=$1 AND m.account_id=${account} AND m.role=${role} AND m.ended_at IS NULL
    AND r.ended_at IS NULL AND c.department_id=${department} AND d.active`;
const lockRoom=(client:PoolClient,institution:string,roomId:string)=>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`booking:${institution}:${roomId}`]);
const adminSql = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL";
const room = z.uuid();
const student = z.string().min(1).max(100);
const command = z.discriminatedUnion("operation",[
  z.object({operation:z.literal("lab-policy"),room,department:z.uuid()}),
  z.object({operation:z.literal("lab-clear-policy"),room}),
  z.object({operation:z.literal("lab-verify"),room,student,validThrough:z.iso.date()}),
  z.object({operation:z.literal("lab-revoke"),room,student}),
]);

export function changeLabInduction(scope:Scope,raw:unknown) {
  if(scope.role!=="admin") throw new WorkflowError("Only the office can record lab induction.");
  const x=command.parse(raw);
  return transaction(async client=>{
    const owner=[scope.institution,scope.account];
    if(!(await client.query(adminSql+" FOR SHARE",owner)).rowCount) throw new WorkflowError("Only the office can record lab induction.");
    const key=[scope.institution,x.room];
    await lockRoom(client,scope.institution,x.room);
    if(!(await client.query("SELECT 1 FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='room'",key)).rowCount)
      throw new WorkflowError("Choose a current room or lab.");
    if(x.operation==="lab-policy"){
      const added=await client.query(`INSERT INTO lab_induction_policy (institution_id,room_id,department_id)

        SELECT $1,$2,id FROM department WHERE institution_id=$1 AND id=$3 AND active
        ON CONFLICT (institution_id,room_id) DO UPDATE SET active=true
        WHERE lab_induction_policy.department_id=EXCLUDED.department_id AND NOT lab_induction_policy.active`,[...key,x.department]);
      if(!added.rowCount)throw new WorkflowError("Choose a switched-on department. An existing lab requirement can be re-enabled for its recorded department.");
    }else if(x.operation==="lab-clear-policy"){
      if(!(await client.query("UPDATE lab_induction_policy SET active=false WHERE institution_id=$1 AND room_id=$2 AND active",key)).rowCount)
        throw new WorkflowError("This lab has no active requirement.");
    }else if(x.operation==="lab-verify"){
      const saved=await client.query(`INSERT INTO lab_induction (institution_id,room_id,department_id,student_id,valid_through,recorded_by)
        SELECT p.institution_id,p.room_id,p.department_id,$3,$4,$5 FROM lab_induction_policy p JOIN institution i ON i.id=p.institution_id
        WHERE p.institution_id=$1 AND p.room_id=$2 AND p.active AND $4::date >= (clock_timestamp() AT TIME ZONE i.timezone)::date
          AND EXISTS (${memberSql("$3","'student'","p.department_id")})
        ON CONFLICT (institution_id,room_id,student_id) DO UPDATE SET valid_through=EXCLUDED.valid_through,recorded_by=EXCLUDED.recorded_by,
          recorded_at=clock_timestamp(),revoked_at=NULL`,[...key,x.student,x.validThrough,scope.account]);
      if(!saved.rowCount)throw new WorkflowError("Choose a current student in the lab’s switched-on department and a valid date.");
    }else if(!(await client.query(`UPDATE lab_induction SET revoked_at=clock_timestamp()
      WHERE institution_id=$1 AND room_id=$2 AND student_id=$3 AND revoked_at IS NULL`,[...key,x.student])).rowCount){
      throw new WorkflowError("No current induction to revoke.");
    }
    await audit(client,scope,x.room,`facility.${x.operation}`,undefined,"student" in x ? x.student : undefined);
  });
}

/** Use the existing room lock for both booking transitions and policy changes. Equipment from a lab that requires induction
 * (lib/equipment.ts) uses the same check over the loan's dates, so `use` only changes the wording. */
export async function checkLabInduction(client:PoolClient,institution:string,roomId:string,studentId:string,teacher:string,slot:string,use:"booking"|"loan"="booking") {
  const key=[institution,roomId];
  await lockRoom(client,institution,roomId);
  const {rows:[policy]}=await client.query<{student_ok:boolean;supervisor_ok:boolean;induction_ok:boolean}>(`
    SELECT EXISTS (${memberSql("$3","'student'","p.department_id")}) AS student_ok,
      EXISTS (${memberSql("$4","'faculty'","p.department_id")}) AS supervisor_ok,
      EXISTS (SELECT 1 FROM lab_induction a WHERE (a.institution_id,a.room_id,a.department_id)=(p.institution_id,p.room_id,p.department_id)
        AND a.student_id=$3 AND a.revoked_at IS NULL AND a.valid_through >= (upper($5::tstzrange) AT TIME ZONE i.timezone)::date) AS induction_ok
    FROM lab_induction_policy p JOIN institution i ON i.id=p.institution_id
    WHERE p.institution_id=$1 AND p.room_id=$2 AND p.active`,[...key,studentId,teacher,slot]);
  if (!policy) return;
  if (use==="loan" && !policy.student_ok) throw new WorkflowError("This lab’s equipment goes only to students of its department.");
  if (use==="loan" && !policy.supervisor_ok) throw new WorkflowError("The student’s supervising teacher must be a current teacher from this lab’s department.");
  if (!(policy.student_ok && policy.supervisor_ok)) throw new WorkflowError("Choose a current supervising teacher from this lab’s department.");
  if (!policy.induction_ok) throw new WorkflowError(use==="loan"
    ? "Finish this lab’s safety induction first. It must be valid through the last day of the loan; ask the office to record it."
    : "A valid lab safety induction is required through the end of this booking. Ask the office to record it.");
}

export async function labInductionView(scope:Scope) {
  if(scope.role!=="student" && scope.role!=="admin") return null;
  const key=[scope.institution,scope.account,scope.role];
  const current = "EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)";
  const [policies,departments,students] = await Promise.all([
    db.query<{id:string;room:string;department:string;valid_until:string|null}>(`SELECT p.room_id AS id,r.name AS room,d.name AS department,
      CASE WHEN $3='student' THEN a.valid_through::text END AS valid_until
      FROM lab_induction_policy p JOIN campus_resource r ON (r.institution_id,r.id)=(p.institution_id,p.room_id)
      JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id)
      LEFT JOIN lab_induction a ON (a.institution_id,a.room_id)=(p.institution_id,p.room_id) AND a.student_id=$2 AND a.revoked_at IS NULL
      WHERE p.institution_id=$1 AND p.active AND ${current} AND ($3='admin' OR EXISTS (${memberSql("$2","'student'","p.department_id")}))
      ORDER BY r.name,p.room_id`,key),
    scope.role==="admin" ? db.query<{id:string;name:string}>(`SELECT id,name FROM department WHERE institution_id=$1 AND active AND ${current} ORDER BY name`,key) : {rows:[]},
    scope.role==="admin" ? db.query<{id:string;name:string}>(`SELECT DISTINCT u.id,${studentName("$1", "u.id", "u.name")} AS name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL AND ${current} ORDER BY name,u.id`,key) : {rows:[]},
  ]);
  return {policies:policies.rows,departments:departments.rows,students:students.rows};
}
