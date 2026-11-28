// covers: PL-004, PL-006, PL-008
import "../scripts/environment";
import { test,after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeLearning,learningWorkspace } from "../lib/personal-learning";
import { saveQuestion } from "../lib/question-bank";
import { demoEmail,fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});

test("study and revision state are private and bank explanations follow a roster-scoped attempt",async()=>{
  for (const url of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL]) {
    assert.ok(url&&["127.0.0.1","localhost"].includes(new URL(url).hostname));
  }
  const actor=async(alias:string,role:Scope["role"],institution:string=f.institution)=>({
    role,institution,account:(await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id,
  });
  const [student,peer,teacher,foreign]=await Promise.all([
    actor("student","student"),actor("outsider","student"),actor("faculty","faculty"),actor("tenant","student",f.otherInstitution),
  ]);
  const key=[f.institution,student.account];
  const goalTitle="Fictional practice "+randomUUID().slice(0,8);
  let goal="",practice="",question="";
  try {
    goal=(await owner.query<{id:string}>("INSERT INTO learning_goal(institution_id,student_id,title) VALUES($1,$2,$3) RETURNING id",[...key,goalTitle])).rows[0].id;
    await changeLearning(student,{operation:"plan",kind:"study",title:"Study loops",date:"2099-05-01",minutes:25,goal});
    const plan={operation:"plan",kind:"revision",title:"Review notes",date:"2099-05-01",minutes:30,goal};
    await assert.rejects(async()=>changeLearning(peer,plan),/unavailable/);
    await assert.rejects(async()=>changeLearning(student,{...plan,goal:null}),/Select a goal/);
    const planned=await changeLearning(student,plan);
    await changeLearning(student,{operation:"complete-plan",id:planned});
    assert.equal((await learningWorkspace(student,1))?.plans.find(row=>row.id===planned)?.complete,true);
    assert.ok(!(await learningWorkspace(peer,1))?.plans.some(row=>row.id===planned));
    assert.ok(!(await learningWorkspace(peer,1))?.goals.some(row=>row.id===goal));
    const saved=await saveQuestion(teacher,{department:f.department,topic:goalTitle,prompt:"Why does a loop terminate?",marks:5});
    question=saved.question;
    const publish={operation:"publish",offering:f.offering,question:saved.question,version:saved.version,explanation:"The boundary is finite."};
    await assert.rejects(async()=>changeLearning(student,publish),/unavailable/);
    practice=await changeLearning(teacher,publish);
    const state=async()=> (await learningWorkspace(student,1))?.practice.find(row=>row.id===practice);
    assert.equal((await state())?.explanation,null);
    await assert.rejects(async()=>changeLearning(peer,{operation:"answer",id:practice,answer:"My response"}),/unavailable/);
    await assert.rejects(async()=>changeLearning(foreign,{operation:"answer",id:practice,answer:"My response"}),/unavailable/);
    await changeLearning(student,{operation:"answer",id:practice,answer:"The loop reaches a limit."});
    assert.equal((await state())?.explanation,publish.explanation);
    await changeLearning(teacher,{operation:"withdraw",id:practice});
    assert.equal(await state(),undefined);
  } finally {
    if(practice) {
      await owner.query("DELETE FROM practice_answer WHERE institution_id=$1 AND question_id=$2",[f.institution,practice]);
      await owner.query("DELETE FROM practice_question WHERE institution_id=$1 AND id=$2",[f.institution,practice]);
    }
    if(question) {
      await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=$2",[f.institution,question]);
      await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=$2",[f.institution,question]);
    }
    if(goal) {
      await owner.query("DELETE FROM learning_plan WHERE institution_id=$1 AND student_id=$2 AND goal_id=$3",[...key,goal]);
      await owner.query("DELETE FROM learning_goal WHERE institution_id=$1 AND student_id=$2 AND id=$3",[...key,goal]);
    }
  }
});
