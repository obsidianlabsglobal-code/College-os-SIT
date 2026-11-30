import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

export async function classroomFixture(owner: Pool) {
  const concept=randomUUID(), outcome=randomUUID(), quiz=randomUUID(), students=Array.from({length:5},()=>randomUUID());
  const name=`Fictional loop reasoning ${concept.slice(0,8)}`;
  const {rows:[faculty]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("faculty")]);
  const {rows:[hod]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("hod")]);
  const {rows:[available]}=await owner.query<{code:string}>(`SELECT 'CO'||n AS code FROM generate_series(1,99) n
    WHERE NOT EXISTS (SELECT 1 FROM course_outcome WHERE institution_id=$1 AND course_id=$2 AND code='CO'||n) ORDER BY n DESC LIMIT 1`,[f.institution,f.course]);
  const code=available.code;
  await owner.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
    VALUES ($1,$2,$3,$4,'Fictional classroom concept','approved',$5,$6,'Fictional approval')`,[f.institution,outcome,f.course,code,faculty.id,hod.id]);
  await owner.query("INSERT INTO course_concept (institution_id,id,course_outcome_id,name,created_by) VALUES ($1,$2,$3,$4,$5)",[f.institution,concept,outcome,name,faculty.id]);
  await owner.query("INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,$5,now())",[f.institution,quiz,f.offering,faculty.id,name]);
  await owner.query(`INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation)
    VALUES ($1,$2,1,'Fictional loop condition',ARRAY['Terminates','Repeats'],0,'Fictional explanation')`,[f.institution,quiz]);
  await owner.query("INSERT INTO practice_question_concept (institution_id,quiz_id,position,concept_id,tagged_by) VALUES ($1,$2,1,$3,$4)",[f.institution,quiz,concept,faculty.id]);
  for(const id of students) {
    await owner.query('INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)',[id,'Fictional private learner '+id,id+'@example.test']);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')",[f.institution,id]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')",[f.institution,f.offering,id]);
    await owner.query("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total) VALUES ($1,$2,$3,ARRAY[1],0,1)",[f.institution,quiz,id]);
  }
  return {concept,outcome,quiz,students,name,code,faculty:faculty.id};
}
export async function clearClassroomFixture(owner:Pool,x:Awaited<ReturnType<typeof classroomFixture>>) {
  await owner.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2",[f.institution,x.quiz]);
  await owner.query("DELETE FROM practice_question_concept WHERE institution_id=$1 AND quiz_id=$2",[f.institution,x.quiz]);
  await owner.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2",[f.institution,x.quiz]);
  await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2",[f.institution,x.quiz]);
  await owner.query("DELETE FROM course_concept WHERE institution_id=$1 AND id=$2",[f.institution,x.concept]);
  await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=$2",[f.institution,x.outcome]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2::text[])",[f.institution,x.students]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2::text[])",[f.institution,x.students]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1::text[])',[x.students]);
}
