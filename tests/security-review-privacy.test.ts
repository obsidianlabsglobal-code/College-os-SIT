import "../scripts/environment";
import assert from "node:assert/strict";
import { after,test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
<<<<<<< HEAD
import { savePushSubscription } from "../lib/push";
import { sendMail } from "../lib/email";
=======
import { savePushSubscription,takeAllPushMessages } from "../lib/push";
import { sendMail } from "../lib/email";
import { composeAssessment,saveQuestion } from "../lib/question-bank";
>>>>>>> origin/codex/prepilot-security-v1
import { assignments,createAssignment,publishAssignment } from "../lib/assignments";
import { createStudyGroup,readProfile,saveProfile,studyGroups } from "../lib/student-life";
import { fixtures as f,demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});

async function student():Promise<Scope>{
  for(const url of [process.env.MIGRATION_DATABASE_URL,process.env.DATABASE_URL]){
    assert.ok(url && ["127.0.0.1","localhost"].includes(new URL(url).hostname),"Use the fictional database.");
  }
  const {rows:[row]}=await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
  return {institution:f.institution,account:row.id,role:"student"};
}

test("push subscription rejects a host outside the configured push providers",async()=>{
  const actor=await student();
  const endpoint="https://unapproved.invalid/"+randomUUID();
  try{
    // This test only exercises local storage. It never dispatches a push or connects to a provider.
    await assert.rejects(async()=>savePushSubscription(actor,{endpoint}));
  }finally{
    await owner.query("DELETE FROM push_subscription WHERE institution_id=$1 AND account_id=$2 AND endpoint=$3",
      [actor.institution,actor.account,endpoint]);
  }
});

test("a revoked student disappears from group membership and shared profile reads",async(t)=>{
  const viewer=await student();
  const subject=randomUUID();
  const target={...viewer,account:subject};
  const args=[f.institution,subject];
  let group:string|undefined;
  try{
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)',[subject,"Fictional departing student",subject+"@nexus.example.invalid"]);
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')",args);
    await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$3,$2,'student')",[...args,f.offering]);
    group=await createStudyGroup(target,{offering:f.offering,name:"Fictional review "+subject.slice(0,8),capacity:3});
    await saveProfile(target,{visibility:"classmates",bio:"Fictional profile",interests:"Robot design"});
    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student'",args);
    await t.test("study-group response excludes the former member",async()=>{
      const listed=(await studyGroups(viewer)).find(row=>row.id===group);
      assert.ok(!listed?.members.some(member=>member.id===subject));
    });
    await t.test("shared profile is no longer returned",async()=>{
      assert.equal(await readProfile(viewer,subject),null);
    });
  }finally{
    if(group){
      await owner.query("DELETE FROM study_group_member WHERE institution_id=$1 AND group_id=$2",[f.institution,group]);
      await owner.query("DELETE FROM study_group WHERE institution_id=$1 AND id=$2",[f.institution,group]);
    }
    await owner.query("DELETE FROM student_profile WHERE institution_id=$1 AND student_id=$2",args);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND actor_id=$2",args);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2",args);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2",args);
    await owner.query('DELETE FROM "user" WHERE id=$1',[subject]);
  }
});

test("an assignment stops being visible when its department is switched off",async()=>{
  const actor=await student();
  const {rows:[record]}=await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail("faculty")]);
  const faculty={...actor,role:"faculty" as const,account:record.id};
  const department=[f.institution,f.department];
  const {rows:[before]}=await owner.query<{active:boolean}>("SELECT active FROM department WHERE institution_id=$1 AND id=$2",department);
  let assignment:string|undefined;
  try{
    assignment=await createAssignment(faculty,{offering:f.offering,title:"Fictional pilot review "+randomUUID(),description:"Fixture only.",
      marks:5,deadline:"2099-01-01T12:00",file:null});
    await publishAssignment(faculty,assignment);
    assert.equal((await assignments(actor,assignment)).length,1);
    await owner.query("UPDATE department SET active=false WHERE institution_id=$1 AND id=$2",department);
    assert.deepEqual(await assignments(actor,assignment),[]);
  }finally{
    await owner.query("UPDATE department SET active=$3 WHERE institution_id=$1 AND id=$2",[...department,before.active]);
    if(assignment)await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2",[actor.institution,assignment]);
  }
});

test("the development mail adapter keeps recipient addresses and sign-in codes out of process logs",async()=>{
  await student(); // Refuse to run unless both database targets are local.
  const address=randomUUID()+"@nexus.example.invalid";
  const token="000401";
  const messages:string[]=[];
  const original=console.info;
  try{
    console.info=(...values:unknown[])=>{messages.push(values.map(String).join(" "));};
    await sendMail({to:address,subject:token+" is your test sign-in code",text:"Fictional local fixture."});
    assert.ok(!messages.some(message=>message.includes(address)||message.includes(token)));
  }finally{
    console.info=original;
    await owner.query("DELETE FROM dev_mailbox WHERE to_email=$1",[address]);
  }
});
<<<<<<< HEAD
=======

test("a queued staff receipt is withheld after that role is revoked",async()=>{
  const actor=await student();
  const suffix=randomUUID();
  const title="Fictional office receipt "+suffix;
  let grant:string|undefined;
  let message:string|undefined;
  try{
    const inserted=await owner.query<{id:string}>(`INSERT INTO membership(institution_id,account_id,role)
      VALUES($1,$2,'transport') RETURNING id`,[actor.institution,actor.account]);
    grant=inserted.rows[0].id;
    const seeded=await owner.query<{id:string}>(`INSERT INTO push_message(institution_id,account_id,title,body,url)
      VALUES($1,$2,$3,'Restricted fictional office notice.',$4) RETURNING id`,[actor.institution,actor.account,title,
        `/transport?institution=${actor.institution}&role=transport`]);
    message=seeded.rows[0].id;
    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE id=$1",[grant]);
    assert.ok(!(await takeAllPushMessages(actor.account)).some(receipt=>receipt.id===message));
  }finally{
    if(message)await owner.query("DELETE FROM push_message WHERE id=$1",[message]);
    if(grant)await owner.query("DELETE FROM membership WHERE id=$1",[grant]);
  }
});

test("department-shared bank questions cannot be distributed through an unrelated department offering",async()=>{
  const viewer=await student();
  const account=async(alias:string)=>(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id;
  const author={...viewer,account:await account("faculty"),role:"faculty" as const};
  const teacher={...author,account:await account("replacement")};
  const extraOfferings=[f.offering,f.otherDepartmentOffering];
  const inserted:string[]=[];
  let question:string|undefined;
  let draft:string|undefined;
  try{
    for(const offering of extraOfferings){
      const added=await owner.query(`INSERT INTO roster(institution_id,offering_id,account_id,role)
        VALUES($1,$2,$3,'faculty') ON CONFLICT DO NOTHING`,[f.institution,offering,teacher.account]);
      if(added.rowCount)inserted.push(offering);
    }
    question=(await saveQuestion(author,{department:f.department,visibility:"department",topic:"Fictional private exam bank "+randomUUID(),
      prompt:"Fictional educational content.",marks:5})).question;
    await assert.rejects(async()=>{
      draft=await composeAssessment(teacher,{offering:f.otherDepartmentOffering,title:"Fictional wrong department draft",
        deadline:"2099-01-01T12:00",questions:[question]});
    });
  }finally{
    if(draft)await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2",[f.institution,draft]);
    if(question){
      await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=$2",[f.institution,question]);
      await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=$2",[f.institution,question]);
    }
    if(inserted.length)await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND offering_id=ANY($3)",[f.institution,teacher.account,inserted]);
  }
});
>>>>>>> origin/codex/prepilot-security-v1
