import "../scripts/environment";
import assert from "node:assert/strict";
import { after,test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { fixtures,demoEmail } from "../scripts/fixtures";
import { db } from "../lib/db";
import { changeClub } from "../lib/clubverse";
import { affiliateOfficeView,myAffiliateCommunities,officeAffiliateChange,updateAffiliateMembership } from "../lib/club-affiliates";
import { clubRecords,updateClubRecords } from "../lib/club-records";
import { addClubTask,clubTasks,completeClubTask } from "../lib/club-tasks";
import { updateClubProject } from "../lib/club-projects";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});
const today=()=>new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});
const stamp=(offset:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
  .format(new Date(Date.now()+offset)).replace(" ","T");
async function actor(alias:string,role:Scope["role"],institution=fixtures.institution):Promise<Scope> {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution};
}

// covers: CL-014, CL-015
test("office verifies staff and alumni independently with no academic authority created",async()=>{
  const office=await actor("admin","admin"), student=await actor("student","student"),
    worker=await actor("principal","principal"), faculty=await actor("faculty","faculty"),
    alumnus=await actor("tenant","student",fixtures.otherInstitution);
  const verify={operation:"verify-affiliation",email:demoEmail("principal"),kind:"staff",reference:"Fictional office check",days:10,confirmed:"on"};
  await owner.query('UPDATE "user" SET "emailVerified"=true WHERE id=ANY($1::text[])',[[worker.account,alumnus.account]]);
  await assert.rejects(officeAffiliateChange(faculty,verify),/unavailable/);
  const group={operation:"open-affiliate-community",kind:"staff",title:"Staff safety circle",purpose:"Training exchange",notice:"Private staff agenda"};
  const staffGroup=await officeAffiliateChange(office,group);
  const alumniGroup=await officeAffiliateChange(office,{...group,kind:"alumni",title:"Recent graduates",notice:"Private graduate agenda"});
  assert.ok(staffGroup && alumniGroup);
  assert.deepEqual(await myAffiliateCommunities(worker.account),[],"existing principal role alone does not confer affiliate access");
  await officeAffiliateChange(office,verify);
  await officeAffiliateChange(office,{...verify,kind:"alumni",email:demoEmail("tenant")});
  const check=(community:string)=>({operation:"affiliate-join",institution:fixtures.institution,community});
  await assert.rejects(updateAffiliateMembership(worker.account,check(alumniGroup)),/unavailable/);
  await assert.rejects(updateAffiliateMembership(student.account,check(staffGroup)),/unavailable/);
  await assert.rejects(updateAffiliateMembership(alumnus.account,{...check(alumniGroup),institution:fixtures.otherInstitution}),/unavailable/);
  assert.equal((await myAffiliateCommunities(worker.account))[0]?.notice,null,"nonmembers don't see the private notice");
  await updateAffiliateMembership(worker.account,check(staffGroup));
  await updateAffiliateMembership(alumnus.account,check(alumniGroup));
  assert.equal((await myAffiliateCommunities(worker.account))[0]?.notice,"Private staff agenda");
  assert.equal((await myAffiliateCommunities(alumnus.account))[0]?.notice,"Private graduate agenda");
  const membership=await owner.query('SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL',[fixtures.institution,alumnus.account]);
  assert.equal(membership.rowCount,0);
  assert.equal((await affiliateOfficeView(office))?.groups.length,2);
  await officeAffiliateChange(office,{operation:"revoke-affiliation",account:worker.account,kind:"staff"});
  assert.deepEqual(await myAffiliateCommunities(worker.account),[]);
  await assert.rejects(updateAffiliateMembership(worker.account,check(staffGroup)),/unavailable/);
  await officeAffiliateChange(office,{operation:"close-affiliate-community",community:alumniGroup});
  assert.deepEqual(await myAffiliateCommunities(alumnus.account),[]);
});

// covers: CL-039, CL-042, CL-047
test("minutes support dated tasks; archive and achievement reviews respect source evidence and audience",async()=>{
  const office=await actor("admin","admin"), founder=await actor("faculty","faculty"),
    student=await actor("student","student"), outsider=await actor("outsider","student");
  const club=await changeClub(founder,{operation:"draft",name:`Fictional records circle ${randomUUID()}`,purpose:"Campus work.",
    rules:"Open to campus.",joining:"open",audience:"campus",category:"technical"});
  for (const [revision,next,who] of [[0,"submitted",founder],[1,"under_review",office],[2,"approved",office]] as const)
    await changeClub(who,{operation:"proposal",id:club,revision,next});
  await changeClub(student,{operation:"join",club});
  const meeting={operation:"club-meeting",club,title:"Monthly check-in",starts:stamp(3600000),location:"Library",agenda:"Review actions."};
  await assert.rejects(updateClubRecords(student,meeting),/unavailable/);
  const id=await updateClubRecords(founder,meeting);
  assert.equal((await clubRecords(student,club)).meetings[0]?.title,meeting.title);
  assert.deepEqual((await clubRecords(outsider,club)).meetings,[]);
  const minutes={operation:"club-minutes",club,id,minutes:"Agree to prepare an inventory."};
  await assert.rejects(updateClubRecords(founder,minutes),/after an uncancelled/);
  await owner.query("UPDATE club_meeting SET starts_at=now()-interval '1 minute' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,id]);
  await updateClubRecords(founder,minutes);
  await addClubTask(founder,{club,meeting:id,decided:today(),decision:"Prepare inventory",owner:student.account,due:today()});
  const task=(await clubTasks(student,club)).find(t=>t.meeting===meeting.title);
  assert.ok(task);
  await completeClubTask(student,{club,task:task.id});
  assert.equal((await clubTasks(student,club)).find(t=>t.id===task.id)?.done,true);

  const archive=await updateClubRecords(founder,{operation:"archive-submit",club,kind:"custody",title:"Archive kit custody",
    reference:"Training inventory #7",summary:"The club officer has responsibility for the kit."});
  assert.deepEqual((await clubRecords(student,club)).archive,[]);
  await assert.rejects(updateClubRecords(founder,{operation:"archive-review",club,id:archive,decision:"approved"}),/unavailable/);
  await updateClubRecords(office,{operation:"archive-review",club,id:archive,decision:"approved"});
  assert.equal((await clubRecords(student,club)).archive[0]?.title,"Archive kit custody");
  assert.deepEqual((await clubRecords(outsider,club)).archive,[]);

  const project=await updateClubProject(founder,{operation:"project-create",club,kind:"project",title:"Training project",purpose:"Build a reusable kit."});
  await updateClubProject(founder,{operation:"project-member",club,project,email:demoEmail("student")});
  const claim={operation:"achievement-claim",club,kind:"project",source:project,title:"Completed project milestone"};
  await assert.rejects(updateClubRecords(student,claim),/reviewed milestone/);
  await updateClubProject(founder,{operation:"project-milestone",club,project,title:"Publish model",due:today()});
  const milestone=(await owner.query<{id:string}>("SELECT id FROM club_project_milestone WHERE (institution_id,project_id)=($1,$2)",[fixtures.institution,project])).rows[0].id;
  await updateClubProject(founder,{operation:"project-milestone-done",club,project,id:milestone});
  assert.equal((await clubRecords(student,club)).sources[0]?.id,project);
  const achievement=await updateClubRecords(student,claim);
  await assert.rejects(updateClubRecords(student,{operation:"achievement-review",club,id:achievement,decision:"verified"}),/unavailable/);
  await updateClubRecords(founder,{operation:"achievement-review",club,id:achievement,decision:"verified"});
  assert.equal((await clubRecords(student,club)).achievements[0]?.decision,"verified");
  assert.deepEqual((await clubRecords(outsider,club)).achievements,[]);

  // Participation path: a claim needs attendance verified by an organizer at a completed event; a reviewer may decline it.
  const event=await changeClub(founder,{operation:"event-draft",club,title:"Kit demonstration",location:"Library",requirements:"Fictional activity.",
    audience:"eligible",capacity:10,starts:stamp(3600000),ends:stamp(7200000)});
  for (const [revision,next,who] of [[0,"pending_approval",founder],[1,"approved",office],[2,"published",founder],[3,"registration_open",founder]] as const)
    await changeClub(who,{operation:"event-state",club,id:event,revision,next});
  await changeClub(student,{operation:"register",club,id:event});
  const eventClaim={operation:"achievement-claim",club,kind:"event",source:event,title:"Presented at the kit demonstration"};
  await assert.rejects(updateClubRecords(student,eventClaim),/verified attendance/,"registration alone is not evidence");
  await changeClub(founder,{operation:"event-state",club,id:event,revision:4,next:"registration_closed"});
  await owner.query("UPDATE club_event SET starts_at=now()-interval '10 minutes' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,event]);
  await changeClub(founder,{operation:"event-state",club,id:event,revision:5,next:"in_progress"});
  await changeClub(founder,{operation:"verify",club,id:event,person:student.account,note:"Checked fictional roster."});
  await assert.rejects(updateClubRecords(student,eventClaim),/verified attendance/,"the event must be completed first");
  await changeClub(founder,{operation:"event-state",club,id:event,revision:6,next:"completed"});
  const eventAchievement=await updateClubRecords(student,eventClaim);
  await assert.rejects(updateClubRecords(student,eventClaim),/already claimed/);
  await updateClubRecords(founder,{operation:"achievement-review",club,id:eventAchievement,decision:"declined"});
  await assert.rejects(updateClubRecords(founder,{operation:"achievement-review",club,id:eventAchievement,decision:"verified"}),/unavailable/,"one decision only");
  const decided=(await clubRecords(student,club)).achievements;
  assert.equal(decided.find(a=>a.title===eventClaim.title)?.decision,"declined");
  assert.equal(decided.find(a=>a.title===claim.title)?.decision,"verified");

  await changeClub(office,{operation:"club-state",club,next:"archived"});
  assert.equal((await clubRecords(office,club)).archive[0]?.decision,"approved");
});
