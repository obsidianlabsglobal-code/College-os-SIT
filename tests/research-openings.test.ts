// covers: CR-018, CR-029
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeOpening, departmentOpenings, studentOpenings } from "../lib/research-openings";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async () => { await Promise.all([owner.end(),db.end()]); });

test("only the assigned HOD publishes approved openings and only rostered students see the public copy",async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL,process.env.DATABASE_URL]) {
    assert.ok(url && ["localhost","127.0.0.1"].includes(new URL(url).hostname));
  }
  const actor = async (alias:string,role:Scope["role"],institution:string=f.institution) => ({
    role,institution,account:(await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id,
  });
  const [faculty,hod,student,tenant] = await Promise.all([
    actor("faculty","faculty"),actor("hod","hod"),actor("student","student"),actor("tenant","student",f.otherInstitution),
  ]);
  const project = randomUUID(), other = randomUUID(), room = randomUUID();
  const input = {operation:"publish",project,expected:0,title:"Fictional robotics opening",summary:"Study robot localization.",deadline:"2099-01-01",room};
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Fictional robotics lab','room','Engineering')",[f.institution,room]);
    await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
      VALUES ($1,$2,$4,$6,'Internal research','Private proposal','proposed'),($1,$3,$5,$6,'Other department','Private proposal','approved')`,
    [f.institution,project,other,f.department,f.otherDepartment,faculty.account]);
    await assert.rejects(async()=>changeOpening(hod,input),/unavailable/);
    await assert.rejects(async()=>changeOpening(hod,{...input,project:other}),/unavailable/);
    await assert.rejects(async()=>changeOpening(faculty,input),/unavailable/);
    await owner.query("UPDATE research_project SET state='approved' WHERE institution_id=$1 AND id=$2",[f.institution,project]);
    await assert.rejects(async()=>changeOpening(hod,{...input,deadline:"2000-01-01"}),/closing date/);
    await assert.rejects(async()=>changeOpening(hod,{...input,room:randomUUID()}),/campus room/);
    const writes = await Promise.allSettled([changeOpening(hod,input),changeOpening(hod,input)]);
    assert.equal(writes.filter(result=>result.status==="fulfilled").length,1);
    const [visible] = await studentOpenings(student,1);
    assert.equal(visible.title,input.title);
    assert.equal(visible.summary,input.summary);
    assert.equal(visible.room,"Fictional robotics lab");
    assert.deepEqual(await studentOpenings(student,1,"Unrelated") ,[]);
    assert.ok(!JSON.stringify(visible).includes("Private proposal"));
    assert.deepEqual(await studentOpenings(tenant,1),[]);
    assert.deepEqual(await studentOpenings(student,999),[]);
    assert.equal((await departmentOpenings(hod,[project]))[0].revision,1);
    const withdrawal = {operation:"withdraw",project,expected:1};
    await changeOpening(hod,withdrawal);
    await assert.rejects(async()=>changeOpening(hod,withdrawal),/changed/);
    assert.deepEqual(await studentOpenings(student,1),[]);
  } finally {
    await owner.query("DELETE FROM research_opening WHERE institution_id=$1 AND project_id=$2",[f.institution,project]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id IN ($2,$3)",[f.institution,project,other]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",[f.institution,room]);
  }
});
