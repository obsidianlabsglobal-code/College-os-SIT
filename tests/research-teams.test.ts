// covers: CR-019, CR-030
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeResearchTeam, researchInviteInbox, researchInviteOptions, researchTeams, setResearchInvitePreference } from "../lib/research-teams";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([owner.end(),db.end()]);});

test("approved research teams are opt-in, private and bounded under concurrency",async()=>{
  for (const url of [process.env.DATABASE_URL,process.env.MIGRATION_DATABASE_URL]) {
    assert.ok(url && ["localhost","127.0.0.1"].includes(new URL(url).hostname));
  }
  const actor=async(alias:string,role:Scope["role"],institution:string=f.institution)=>({
    role,institution,account:(await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id,
  });
  const [lead,peer,student,other,tenant]=await Promise.all([
    actor("faculty","faculty"),actor("replacement","faculty"),actor("student","student"),
    actor("outsider","student"),actor("tenant","student",f.otherInstitution),
  ]);
  const project=randomUUID(), tempAccount=randomUUID();
  const key=[f.institution,project];
  const args={project,title:"Fictional research team "+project.slice(0,8),capacity:2};
  const third={...student,account:tempAccount};
  const read=(scope:Scope)=>researchTeams(scope,1,[project]);
  try {
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)',[tempAccount,"Fictional teammate",tempAccount+"@nexus.example.invalid"]);
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')",[f.institution,tempAccount]);
    await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')",[f.institution,f.offering,tempAccount]);
    await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary)
      VALUES($1,$2,$3,$4,'Internal project','Fictional private notes')`,[...key,f.department,lead.account]);
    await assert.rejects(async()=>changeResearchTeam(lead,{...args,operation:"create"}),/unavailable/);
    await owner.query("UPDATE research_project SET state='approved' WHERE institution_id=$1 AND id=$2",key);
    await assert.rejects(async()=>changeResearchTeam(peer,{...args,operation:"create"}),/unavailable/);
    await assert.rejects(async()=>changeResearchTeam(student,{...args,operation:"create"}),/unavailable/);
    await changeResearchTeam(lead,{...args,operation:"create"});
    const join={project,operation:"join"}, leave={project,operation:"leave"};
    await assert.rejects(async()=>changeResearchTeam(tenant,join),/unavailable/);
    assert.deepEqual(await read(tenant),[]);
    const invite = {project,operation:"invite",student:student.account};
    await assert.rejects(async()=>changeResearchTeam(lead,invite),/unavailable/);
    await setResearchInvitePreference(student,true);
    await assert.rejects(async()=>changeResearchTeam(peer,invite),/unavailable/);
    assert.ok((await researchInviteOptions(lead,project)).some(candidate => candidate.id === student.account));
    assert.deepEqual(await researchInviteOptions(peer,project),[]);
    await changeResearchTeam(lead,invite);
    await assert.rejects(async()=>changeResearchTeam(lead,invite),/already invited/);
    const accept = {project,operation:"accept"};
    await assert.rejects(async()=>changeResearchTeam(other,accept),/unavailable/);
    await assert.rejects(async()=>changeResearchTeam(tenant,accept),/unavailable/);
    assert.equal((await researchInviteInbox(student))?.invitations[0].project,project);
    await changeResearchTeam(student,accept);
    assert.deepEqual((await researchInviteInbox(student))?.invitations,[]);
    await setResearchInvitePreference(third,true);
    await changeResearchTeam(lead,{...invite,student:third.account});
    await setResearchInvitePreference(third,false);
    await assert.rejects(async()=>changeResearchTeam(third,accept),/unavailable/);
    assert.deepEqual((await read(other))[0].members,[]);
    assert.deepEqual(await read(peer),[]);
    const attempts=await Promise.allSettled([changeResearchTeam(other,join),changeResearchTeam(third,join)]);
    assert.equal(attempts.filter(result=>result.status==="fulfilled").length,1);
    assert.equal((await read(lead))[0].members.length,2);
    assert.deepEqual((await read(student))[0].members,(await read(lead))[0].members);
    await assert.rejects(async()=>changeResearchTeam(student,join),/already joined/);
    await changeResearchTeam(student,leave);
    assert.equal((await read(student))[0].joined,false);
    assert.deepEqual((await read(student))[0].members,[]);
    await changeResearchTeam(lead,{project,operation:"close"});
    await assert.rejects(async()=>changeResearchTeam(student,join),/unavailable/);
    assert.deepEqual(await read(student),[]);
  } finally {
    await owner.query("DELETE FROM research_team_invitation WHERE institution_id=$1 AND project_id=$2",key);
    await owner.query("DELETE FROM research_team_opt_in WHERE institution_id=$1 AND student_id=ANY($2)",[f.institution,[student.account,tempAccount]]);
    await owner.query("DELETE FROM research_team_member WHERE institution_id=$1 AND project_id=$2",key);
    await owner.query("DELETE FROM research_team WHERE institution_id=$1 AND project_id=$2",key);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2",key);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2",[f.institution,tempAccount]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2",[f.institution,tempAccount]);
    await owner.query("DELETE FROM notification WHERE institution_id=$1 AND (recipient_id=$2 OR event_id IN (SELECT id FROM audit_event WHERE actor_id=$2))",[f.institution,tempAccount]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND actor_id=$2",[f.institution,tempAccount]);
    await owner.query('DELETE FROM "user" WHERE id=$1',[tempAccount]);
  }
});
