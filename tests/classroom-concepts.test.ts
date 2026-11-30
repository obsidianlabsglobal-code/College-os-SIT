// covers: FC-014
import "../scripts/environment";
import assert from "node:assert/strict";
import {after,test} from "node:test";
import {Pool} from "pg";
import {classroomConceptEvidence} from "../lib/concepts";
import {db} from "../lib/db";
import {demoEmail,fixtures as f} from "../scripts/fixtures";
import {classroomFixture,clearClassroomFixture} from "./classroom-fixture";
import type {Scope} from "../lib/scope";
for(const url of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL])if(!url||!["localhost","127.0.0.1"].includes(new URL(url).hostname))throw new Error("Use a local fictional database.");
const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([owner.end(),db.end()]);});
test("teacher concepts use latest current-roster published practice and suppress small cohorts without exposing identities",async()=>{
  const x=await classroomFixture(owner);
  const teacher:Scope={institution:f.institution,account:x.faculty,role:"faculty"};
  const read=async()=> (await classroomConceptEvidence(teacher,f.offering)).find(r=>r.concept_id===x.concept);
  try{
    assert.deepEqual(await read(),{concept_id:x.concept,concept:x.name,course:"Introduction to Programming",outcome:x.code,learners:5,answers:5,correct:0,questions:1,quizzes:1});
    await owner.query("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total,created_at) VALUES ($1,$2,$3,ARRAY[0],1,1,clock_timestamp()+interval '1 second')",[f.institution,x.quiz,x.students[0]]);
    assert.equal((await read())?.answers,5);assert.equal((await read())?.correct,1);
    assert.ok(!JSON.stringify(await read()).includes(x.students[0]));
    assert.deepEqual(await classroomConceptEvidence({...teacher,role:"student"},f.offering),[]);
    assert.deepEqual(await classroomConceptEvidence({...teacher,institution:f.otherInstitution},f.offering),[]);
    const {rows:[other]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("replacement")]);
    assert.deepEqual(await classroomConceptEvidence({...teacher,account:other.id},f.offering),[]);
    await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'",[f.institution,f.offering,x.students[0]]);
    assert.equal((await read())?.answers,null);assert.equal((await read())?.learners,null);assert.equal((await read())?.correct,null);
    await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'",[f.institution,f.offering,x.students[0]]);
    await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='student'",[f.institution,x.students[0]]);
    assert.equal((await read())?.answers,null);
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'",[f.institution,x.students[0]]);
    for(const field of ['withdrawn_at','published_at']){
      await owner.query(`UPDATE practice_quiz SET ${field}=${field==='published_at'?'NULL':'now()'} WHERE institution_id=$1 AND id=$2`,[f.institution,x.quiz]);
      assert.equal((await read())?.answers,null);
      await owner.query(`UPDATE practice_quiz SET ${field}=${field==='published_at'?'now()':'NULL'} WHERE institution_id=$1 AND id=$2`,[f.institution,x.quiz]);
    }
    await owner.query("UPDATE department SET active=false WHERE institution_id=$1 AND id=$2",[f.institution,f.department]);
    try {assert.deepEqual(await classroomConceptEvidence(teacher,f.offering),[]);}finally{await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=$2",[f.institution,f.department]);}
    await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[f.institution,f.offering,x.faculty]);
    try {assert.deepEqual(await classroomConceptEvidence(teacher,f.offering),[]);}finally{await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'",[f.institution,f.offering,x.faculty]);}
  }finally{await clearClassroomFixture(owner,x);}
});
