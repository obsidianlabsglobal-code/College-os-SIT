// covers: CR-013, CR-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { Pool } from "pg";
import { changeApplicationMaterial,myApplicationMaterials } from "../lib/application-materials";
import { saveApplication,trackListing } from "../lib/careers";
import { db } from "../lib/db";
import { changeOpportunity } from "../lib/opportunities";
import { savedResumeDraft,saveResumeDraft } from "../lib/resume-draft";
import type { Scope } from "../lib/scope";
import { demoEmail,fixtures } from "../scripts/fixtures";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>Promise.all([db.end(),owner.end()]));
async function use(alias:string,role:Scope["role"]) {
  const account=(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id;
  return {account,role,institution:fixtures.institution};
}

test("private career drafts preserve edits and bar access by other users and institutions",async()=>{
  const [student,peer,admin]=await Promise.all([use("student","student"),use("outsider","student"),use("admin","admin")]);
  const cross={...student,institution:fixtures.otherInstitution};
  const listing=randomUUID();
  const key=[student.institution,student.account];
  try {
    await saveResumeDraft(student,{body:"Fictional résumé draft",expected:0});
    await assert.rejects(saveResumeDraft(student,{body:"Stale edit",expected:0}),/changed in another tab/);
    await assert.rejects(saveResumeDraft(cross,{body:"Fictional edit",expected:1}),/Only the student/);
    assert.equal((await savedResumeDraft(student))?.body,"Fictional résumé draft");
    assert.equal(await savedResumeDraft(peer),null);
    assert.equal(await savedResumeDraft(admin),null);
    await changeOpportunity(admin,{id:listing,operation:"publish",kind:"internship",title:"Fictional checklist intake",
      sponsor:"Fictional office",eligibility:"Sample",source:"https://example.org/application",deadline:"2099-07-01",verified:"on"});
    await trackListing(student,listing);
    await changeApplicationMaterial(student,{operation:"material-add",listing,label:"Prepare portfolio examples"});
    const [item]=(await myApplicationMaterials(student)).filter(row=>row.listing_id===listing);
    assert.ok(!item.done);
    const mark={operation:"material-mark",listing,id:item.id,done:true};
    await assert.rejects(changeApplicationMaterial(peer,mark),/Only a saved/);
    await assert.rejects(changeApplicationMaterial(cross,mark),/unavailable/);
    assert.deepEqual(await myApplicationMaterials(admin),[]);
    await changeApplicationMaterial(student,mark);
    assert.equal((await myApplicationMaterials(student)).find(row=>row.id===item.id)?.done,true);
    await saveApplication(student,{listing,statement:"Fictional statement",submit:true});
    await assert.rejects(changeApplicationMaterial(student,{...mark,done:false}),/Only a saved/);
  } finally {
    await owner.query("DELETE FROM resume_draft WHERE institution_id=$1 AND student_id=$2",key);
    await owner.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=$2",[student.institution,listing]);
    await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2",[student.institution,listing]);
  }
});
