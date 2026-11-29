// covers: CR-007, CR-008, CR-009, CR-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after,test } from "node:test";
import { Pool } from "pg";
import { myApplications, saveApplication, trackListing } from "../lib/careers";
import { db } from "../lib/db";
import { changeOpportunity, opportunities } from "../lib/opportunities";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>Promise.all([db.end(),owner.end()]));

async function use(alias:string,role:Scope["role"]) {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution:fixtures.institution};
}

test("official team requirements, research listings and fellowship funding stay scoped",async ()=>{
  const [student,admin] = await Promise.all([use("student","student"),use("admin","admin")]);
  const [hack,research,fellow] = [randomUUID(),randomUUID(),randomUUID()];
  const title = "Fictional opportunities " + hack.slice(0,8);
  const common = {operation:"publish",title,sponsor:"Fictional Institute",eligibility:"Check the official application.",
    source:"https://example.org/info",deadline:"2099-09-02",verified:"on"};
  try {
    await assert.rejects(changeOpportunity(admin,{...common,id:hack,kind:"hackathon",teamMin:4,teamMax:2}),/team size/);
    await changeOpportunity(admin,{...common,id:hack,kind:"hackathon",teamMin:2,teamMax:4,department:fixtures.department});
    await changeOpportunity(admin,{...common,id:research,kind:"research"});
    await changeOpportunity(admin,{...common,id:fellow,kind:"fellowship",funding:"Fixed test stipend, travel excluded."});
    assert.equal((await opportunities(student,{query:title,kind:"fellowship",page:1})).rows[0].funding_terms,"Fixed test stipend, travel excluded.");
    assert.deepEqual((await opportunities(student,{query:title,kind:"research",page:1})).rows.map(row=>row.id),[research]);
    assert.deepEqual((await opportunities({...student,institution:fixtures.otherInstitution},{query:title,page:1})).rows,[]);
    await trackListing(student,hack);
    const submission = {listing:hack,statement:"Fictional technical proposal",submit:true};
    await assert.rejects(saveApplication(student,submission),/needs a team/);
    await assert.rejects(saveApplication(student,{...submission,teamSize:1}),/needs a team/);
    await saveApplication(student,{...submission,submit:false,teamSize:3});
    assert.equal((await myApplications(student)).find(row=>row.listing_id===hack)?.declared_team_size,3);
    await saveApplication(student,{...submission,teamSize:3});
    assert.equal((await myApplications(student)).find(row=>row.listing_id===hack)?.state,"submitted");
  } finally {
    const key=[admin.institution,[hack,research,fellow]];
    await owner.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=ANY($2)",key);
    await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)",key);
  }
});
