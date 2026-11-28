import { z } from "zod";
import { audit, offerings, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { bankQuestions } from "./question-bank";
import type { Scope } from "./scope";

const title = z.string().trim().min(1).max(140);
const id = z.uuid();
const goal = id.nullable();
const schema = z.discriminatedUnion("operation", [
  z.object({operation:z.literal("plan"),title,kind:z.enum(["study","revision"]),date:z.iso.date(),minutes:z.number().int().min(5).max(240),goal}),
  z.object({operation:z.literal("complete-plan"),id}),
  z.object({operation:z.literal("publish"),offering:id,question:id,version:z.number().int().positive(),explanation:z.string().trim().min(1).max(2000)}),
  z.object({operation:z.literal("withdraw"),id}),
  z.object({operation:z.literal("answer"),id,answer:z.string().trim().min(1).max(2000)}),
]);

const unavailable = () => new WorkflowError("This learning action is unavailable or has already changed.");
const roster = (role = "$3",offering?:string) => `SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
  WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role=${role} AND r.ended_at IS NULL AND d.active
  ${offering ? `AND r.offering_id=${offering}` : ""}`;
const member = `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL`;

export function changeLearning(scope:Scope,raw:unknown) {
  const input=schema.parse(raw);
  const teacher=input.operation==="publish" || input.operation==="withdraw";
  if (scope.role !== (teacher?"faculty":"student")) throw unavailable();
  return transaction(async client=>{
    const args=[scope.institution,scope.account,scope.role];
    if (!(await client.query(member+" FOR SHARE",args)).rowCount) throw unavailable();
    if (!(await client.query(roster()+" FOR SHARE OF r,d",args)).rowCount) throw unavailable();
    const owner=[scope.institution,scope.account];
    let entity:string|undefined;
    if ("goal" in input && input.goal) {
      const held=await client.query("SELECT 1 FROM learning_goal WHERE institution_id=$1 AND student_id=$2 AND id=$3 FOR SHARE",[...owner,input.goal]);
      if (!held.rowCount) throw unavailable();
    }
    switch (input.operation) {
      case "complete-plan":
        entity=(await client.query<{id:string}>(`UPDATE learning_plan SET complete=true WHERE institution_id=$1 AND student_id=$2
          AND id=$3 AND NOT complete RETURNING id`,[...owner,input.id])).rows[0]?.id;
        break;
      case "plan":
        if (input.kind==="revision" && !input.goal) throw new WorkflowError("Select a goal for this revision session.");
        entity=(await client.query<{id:string}>(`INSERT INTO learning_plan(institution_id,student_id,goal_id,title,kind,scheduled_on,minutes)
          VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[...owner,input.goal,input.title,input.kind,input.date,input.minutes])).rows[0].id;
        break;
      case "publish": {
        const sameOffering=await client.query(roster("'faculty'","$3")+" FOR SHARE OF r,d",[...owner,input.offering]);
        if (!sameOffering.rowCount) throw unavailable();
        entity=(await client.query<{id:string}>(`INSERT INTO practice_question(institution_id,offering_id,question_id,question_version,explanation)
          SELECT $1,o.id,q.id,v.version,$6 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
          JOIN bank_question q ON q.institution_id=c.institution_id AND q.department_id=c.department_id
          JOIN bank_question_version v ON (v.institution_id,v.question_id)=(q.institution_id,q.id)
          WHERE o.institution_id=$1 AND o.id=$3 AND q.owner_id=$2 AND q.id=$4 AND v.version=$5
          ON CONFLICT DO NOTHING RETURNING id`,[...owner,input.offering,input.question,input.version,input.explanation])).rows[0]?.id;
        break;
      }
      case "withdraw":
      case "answer": {
        const {rows:[practice]}=await client.query<{offering_id:string}>(`SELECT offering_id FROM practice_question
          WHERE institution_id=$1 AND id=$2 AND withdrawn_at IS NULL FOR UPDATE`,[scope.institution,input.id]);
        if (!practice || !(await client.query(roster("$3","$4")+" FOR SHARE OF r,d",[...args,practice.offering_id])).rowCount) throw unavailable();
        const written=input.operation==="withdraw" ? await client.query("UPDATE practice_question SET withdrawn_at=clock_timestamp() WHERE institution_id=$1 AND id=$2",[scope.institution,input.id]) :
          await client.query(`INSERT INTO practice_answer(institution_id,question_id,student_id,answer)
            VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[scope.institution,input.id,scope.account,input.answer]);
        if (written.rowCount) entity=input.id;
        break;
      }
    }
    if (!entity) throw unavailable();
    await audit(client,scope,entity,`learning.${input.operation}`);
    return entity;
  });
}

export async function learningWorkspace(scope:Scope,page:number) {
  const args=[scope.institution,scope.account,scope.role];
  if (!["faculty","student"].includes(scope.role) || !(await db.query(`SELECT 1 WHERE EXISTS (${member}) AND EXISTS (${roster()})`,args)).rowCount) return null;
  const owner=args.slice(0,2);
  const student=scope.role==="student";
  const offset=page>0 && page<=10000 ? (page-1)*12 : null;
  const [goals,plans,practice]=await Promise.all([
    student ? db.query<{id:string;title:string}>(`SELECT id,title FROM learning_goal
      WHERE institution_id=$1 AND student_id=$2 ORDER BY (done_at IS NOT NULL),created_at DESC,id LIMIT 13 OFFSET $3`,[...owner,offset??0]) : null,
    student ? db.query<{id:string;title:string;kind:string;date:string;minutes:number;complete:boolean;goal:string|null}>(`SELECT p.id,p.title,p.kind,p.scheduled_on::text AS date,p.minutes,p.complete,g.title AS goal
      FROM learning_plan p LEFT JOIN learning_goal g ON (g.institution_id,g.id)=(p.institution_id,p.goal_id)
      WHERE p.institution_id=$1 AND p.student_id=$2 ORDER BY p.complete,p.scheduled_on,p.id LIMIT 13 OFFSET $3`,[...owner,offset??0]) : null,
    db.query<{id:string;topic:string;prompt:string;course:string;explanation:string|null;answer:string|null}>(`SELECT p.id,q.topic,v.prompt,c.name AS course,
      CASE WHEN $3='faculty' OR a.answer IS NOT NULL THEN p.explanation END AS explanation,a.answer
      FROM practice_question p JOIN bank_question q ON (q.institution_id,q.id)=(p.institution_id,p.question_id)
      JOIN bank_question_version v ON (v.institution_id,v.question_id,v.version)=(p.institution_id,p.question_id,p.question_version)
      JOIN offering o ON (o.institution_id,o.id)=(p.institution_id,p.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      LEFT JOIN practice_answer a ON (a.institution_id,a.question_id,a.student_id)=(p.institution_id,p.id,$2) AND $3='student'
      WHERE p.institution_id=$1 AND p.withdrawn_at IS NULL AND EXISTS (${member}) AND EXISTS (${roster("$3","p.offering_id")})
      ORDER BY p.published_at DESC,p.id LIMIT 13 OFFSET $4`,[...args,offset??0]),
  ]);
  return {goals:offset===null?[]:goals?.rows??[],plans:offset===null?[]:plans?.rows??[],practice:offset===null?[]:practice.rows};
}

/** Scope the existing question bank and offering summaries to current teaching in a switched-on department. */
export async function practiceAuthoring(scope: Scope) {
  if (scope.role !== "faculty") return { questions:[],courses:[] };
  const args=[scope.institution,scope.account,scope.role];
  const [access,bank,catalog]=await Promise.all([
    db.query<{offering_id:string;department_id:string}>(`SELECT r.offering_id,c.department_id FROM roster r
      JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
      WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND d.active
        AND EXISTS (${member})`,args),
    bankQuestions(scope),
    offerings(scope),
  ]);
  const courseIds=new Set(access.rows.map(row=>row.offering_id));
  const departmentIds=[...new Set(access.rows.map(row=>row.department_id))];
  const allowed=await db.query<{id:string}>(`SELECT id FROM bank_question
    WHERE institution_id=$1 AND owner_id=$2 AND department_id=ANY($3::uuid[])`,
    [scope.institution,scope.account,departmentIds]);
  const questionIds=new Set(allowed.rows.map(question=>question.id));
  return { questions:bank.filter(question=>question.mine&&questionIds.has(question.id)),courses:catalog.filter(course=>courseIds.has(course.id)) };
}
