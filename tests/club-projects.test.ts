import "../scripts/environment";
import assert from "node:assert/strict";
import { after,test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { fixtures,demoEmail } from "../scripts/fixtures";
import { db } from "../lib/db";
import { changeClub } from "../lib/clubverse";
import { clubProjects,updateClubProject } from "../lib/club-projects";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});
const day=(delta:number)=>new Date(Date.now()+delta*86400000).toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});
async function actor(alias:string,role:Scope["role"],institution=fixtures.institution):Promise<Scope> {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution};
}
async function club(founder:Scope,office:Scope) {
  const id=await changeClub(founder,{operation:"draft",name:`Fictional academic circle ${randomUUID()}`,purpose:"Campus work.",
    rules:"Open to campus.",joining:"open",audience:"campus",category:"academic",template:"research-circle"});
  for (const [revision,next,who] of [[0,"submitted",founder],[1,"under_review",office],[2,"approved",office]] as const)
    await changeClub(who,{operation:"proposal",id,revision,next});
  return id;
}

// covers: CL-005, CL-032
test("a faculty research circle has explicit membership and confidential author-to-reviewer feedback",async()=>{
  const faculty=await actor("faculty","faculty"), office=await actor("admin","admin"), student=await actor("student","student"),
    outsider=await actor("outsider","student"), cross=await actor("tenant","student",fixtures.otherInstitution);
  const id=await club(faculty,office);
  const data={operation:"project-create",club:id,kind:"research",title:"Confidential manuscript circle",purpose:"Practice evidence-based writing."};
  await assert.rejects(updateClubProject(student,data),/unavailable/);
  const project=await updateClubProject(faculty,data);
  const ref={club:id,project};
  for (const [person,alias] of [[student,"student"],[outsider,"outsider"]] as const) {
    await changeClub(person,{operation:"join",club:id});
    await updateClubProject(faculty,{...ref,operation:"project-member",email:demoEmail(alias)});
  }
  await updateClubProject(faculty,{...ref,operation:"project-milestone",title:"First draft",due:day(3)});
  const milestone=(await clubProjects(student,id)).milestones[0]?.id;
  assert.ok(milestone);
  await assert.rejects(updateClubProject(student,{...ref,operation:"project-milestone-done",id:milestone}),/unavailable/);
  await updateClubProject(faculty,{...ref,operation:"project-milestone-done",id:milestone});
  assert.equal((await clubProjects(student,id)).milestones[0]?.done,true);
  const item=await updateClubProject(student,{...ref,operation:"research-submit",title:"Draft article",manuscript:"Confidential fictional findings."});
  const review={...ref,operation:"research-review",id:item,review:"Add evidence for the final sentence."};
  assert.deepEqual((await clubProjects(outsider,id)).submissions,[]);
  assert.deepEqual((await clubProjects(office,id)).submissions,[]);
  assert.deepEqual((await clubProjects(cross,id)).submissions,[]);
  await assert.rejects(updateClubProject(outsider,review),/unavailable/);
  await updateClubProject(faculty,review);
  assert.equal((await clubProjects(student,id)).submissions[0]?.review,review.review);
  await updateClubProject(faculty,{...ref,operation:"project-member-end",person:student.account});
  assert.deepEqual((await clubProjects(student,id)).submissions,[]);
});

// covers: CL-016, CL-037
test("two clubs agree named collaboration duties without opening other project records; temporary teams expire",async()=>{
  const faculty=await actor("faculty","faculty"), office=await actor("admin","admin"), student=await actor("student","student"),
    outsider=await actor("outsider","student");
  const origin=await club(faculty,office), partner=await club(outsider,office);
  const start={operation:"project-create",club:origin,kind:"temporary",title:"Training exhibition team",purpose:"Organize research displays."};
  await assert.rejects(updateClubProject(faculty,start),/requires a current or future end date/);
  const project=await updateClubProject(faculty,{...start,ends:day(2)});
  await updateClubProject(faculty,{...start,kind:"project",title:"Unrelated private project"});
  await changeClub(student,{operation:"join",club:partner});
  const offer={operation:"project-offer",club:origin,project,partner,responsibility:"Staff the demo booth."};
  await updateClubProject(faculty,offer);
  assert.deepEqual((await clubProjects(outsider,partner)).projects,[]);
  assert.equal((await clubProjects(outsider,partner)).offers[0]?.responsibility,offer.responsibility);
  const accept={operation:"project-offer-decision",club:partner,project,decision:"accepted"};
  await assert.rejects(updateClubProject(student,accept),/unavailable/);
  await updateClubProject(outsider,accept);
  assert.equal((await clubProjects(outsider,partner)).projects.length,1);
  assert.deepEqual((await clubProjects(student,partner)).projects,[]);
  await updateClubProject(outsider,{operation:"project-member",club:partner,project,email:demoEmail("student")});
  assert.equal((await clubProjects(student,partner)).projects[0]?.title,start.title);
  assert.equal((await clubProjects(student,origin)).projects.length,0,"cross-club participation does not confer original club access");
  await owner.query("UPDATE club_project SET ends_on=current_date-1 WHERE (institution_id,id)=($1,$2)",[fixtures.institution,project]);
  assert.equal((await clubProjects(student,partner)).projects[0]?.open,false);
  await assert.rejects(updateClubProject(faculty,{operation:"project-milestone",club:origin,project,title:"Past work",due:day(1)}),/unavailable/);
  // Archiving the expired team: only its manager may close it out, once; the agreed responsibilities stay on record.
  const archive={operation:"project-archive",club:partner,project};
  await assert.rejects(updateClubProject(outsider,archive),/unavailable/,"the partner club cannot archive the origin club's team");
  await updateClubProject(faculty,{operation:"project-archive",club:origin,project});
  await assert.rejects(updateClubProject(faculty,{operation:"project-archive",club:origin,project}),/unavailable/);
  const archived=(await clubProjects(faculty,origin)).projects.find(row=>row.id===project);
  assert.equal(archived?.open,false);
  assert.equal(archived?.archived,true);
  assert.equal((await clubProjects(outsider,partner)).offers.find(row=>row.project_id===project)?.responsibility,offer.responsibility);
  assert.ok((await clubProjects(faculty,origin)).people.some(row=>row.project_id===project),"participants stay listed after archiving");
});
