// covers: CR-003, CR-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeOpportunity, opportunities } from "../lib/opportunities";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async () => Promise.all([db.end(),owner.end()]));
async function use(alias:string,role:Scope["role"]) {
  const {rows:[row]} = await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution:fixtures.institution};
}

test("verified course filters retain eligible sources and reject a mismatched provider",async () => {
  const [admin, student] = await Promise.all([use("admin","admin"),use("student","student")]);
  const id = randomUUID(), second = randomUUID(), otherDept = randomUUID();
  const title = "Fictional Programming " + id.slice(0,8);
  const course = {id,operation:"publish",kind:"course",provider:"nptel",title,sponsor:"Fictional review",eligibility:"Read basic programming first.",
    source:"https://onlinecourses.nptel.ac.in/fictional",deadline:"2099-05-04",verified:"on"};
  const filters = {kind:"course" as const,query:title,page:1};
  try {
    await assert.rejects(changeOpportunity(student,course),/unavailable/);
    await assert.rejects(changeOpportunity(admin,{...course,source:"https://nptel.ac.in.example.org/fictional"}),/official site/);
    await assert.rejects(changeOpportunity(admin,{...course,provider:""}),/provider/);
    await changeOpportunity(admin,course);
    await changeOpportunity(admin,{...course,id:second,provider:"swayam",source:"https://swayam.gov.in/fictional"});
    await changeOpportunity(admin,{...course,id:otherDept,department:fixtures.otherDepartment});
    const found = await opportunities(student,filters);
    assert.deepEqual(found.rows.map(row=>row.id).sort(),[id,second].sort());
    assert.deepEqual((await opportunities(student,{...filters,provider:"nptel"})).rows.map(row=>row.id),[id]);
    assert.deepEqual((await opportunities(student,{...filters,provider:"swayam"})).rows.map(row=>row.id),[second]);
    assert.deepEqual((await opportunities({...student,institution:fixtures.otherInstitution},filters)).rows,[]);
    await changeOpportunity(admin,{operation:"withdraw",id,reason:"Fictional course ended."});
    assert.deepEqual((await opportunities(student,{...filters,provider:"nptel"})).rows,[]);
  } finally {
    await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)",[admin.institution,[id,second,otherDept]]);
  }
});
