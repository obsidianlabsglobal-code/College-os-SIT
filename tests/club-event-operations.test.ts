import "../scripts/environment";
import assert from "node:assert/strict";
import { after,test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { fixtures,demoEmail } from "../scripts/fixtures";
import { db } from "../lib/db";
import { changeClub } from "../lib/clubverse";
import { giveFeedback } from "../lib/club-events";
import { eventOperations,clubEventAnalytics,updateEventOperations } from "../lib/club-event-operations";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});
const stamp=(offset:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
  .format(new Date(Date.now()+offset)).replace(" ","T");
async function actor(alias:string,role:Scope["role"],institution=fixtures.institution):Promise<Scope> {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution};
}

// covers: CL-011, CL-040, CL-045, CL-046, CL-051
test("a service community verifies activity, keeps volunteer assignments private, and publishes reviewed materials and aggregate outcomes",async()=>{
  const founder=await actor("faculty","faculty"), office=await actor("admin","admin"),
    volunteer=await actor("student","student"), outsider=await actor("outsider","student"),
    foreignTenant=await actor("tenant","student",fixtures.otherInstitution);
  const club=await changeClub(founder,{operation:"draft",name:`Fictional service community ${randomUUID()}`,purpose:"Campus service.",
    rules:"Open to campus.",joining:"open",audience:"campus",category:"service",template:"volunteering-organization"});
  for (const [revision,next,who] of [[0,"submitted",founder],[1,"under_review",office],[2,"approved",office]] as const)
    await changeClub(who,{operation:"proposal",id:club,revision,next});
  await changeClub(volunteer,{operation:"join",club});
  const event=await changeClub(founder,{operation:"event-draft",club,title:"Library service",location:"Library",requirements:"Fictional activity.",
    activity:"service",audience:"eligible",capacity:10,starts:stamp(3600000),ends:stamp(7200000)});
  const ref={club,event};
  const present=async (who:Scope)=>eventOperations(who,club,[event]);
  const shift={...ref,operation:"volunteer-shift",volunteer:volunteer.account,duty:"Arrange donations",starts:stamp(3900000),ends:stamp(4500000)};
  await assert.rejects(updateEventOperations(volunteer,shift),/unavailable/);
  await assert.rejects(updateEventOperations(founder,{...shift,volunteer:outsider.account}),/active club member/);
  await assert.rejects(updateEventOperations(founder,{...shift,starts:stamp(1200000)}),/within the event/);
  await updateEventOperations(founder,shift);
  await assert.rejects(updateEventOperations(founder,shift),/overlapping/);
  const shiftId=(await present(founder)).shifts.get(event)?.[0].id;
  assert.ok(shiftId);
  await updateEventOperations(founder,{...ref,operation:"cancel-shift",id:shiftId});
  assert.equal((await present(founder)).shifts.size,0);
  await updateEventOperations(founder,shift);
  const materials={...ref,operation:"event-material",title:"Version one",order:"Meet in the library first.",promotion:"Help arrange donated books."};
  await assert.rejects(updateEventOperations(outsider,materials),/unavailable/);
  await updateEventOperations(founder,materials);
  await assert.rejects(updateEventOperations(founder,materials),/pending version/);
  const id=(await present(office)).materials.get(event)?.[0].id;
  assert.ok(id);
  assert.equal((await present(outsider)).materials.size,0);
  await assert.rejects(updateEventOperations(founder,{...ref,operation:"review-material",id,decision:"approved",reason:"Ready."}),/unavailable/);
  await updateEventOperations(office,{...ref,operation:"review-material",id,decision:"approved",reason:"Ready."});
  assert.equal((await present(outsider)).materials.size,0,"no audience visibility before publication");
  for (const [revision,next,who] of [[0,"pending_approval",founder],[1,"approved",office],[2,"published",founder],[3,"registration_open",founder]] as const)
    await changeClub(who,{operation:"event-state",club,id:event,revision,next});
  assert.equal((await present(outsider)).materials.get(event)?.[0].promotion,materials.promotion);
  assert.equal((await present(outsider)).materials.get(event)?.[0].decision_note,null);
  assert.equal((await present(outsider)).shifts.size,0);
  assert.equal((await present(foreignTenant)).materials.size,0);
  assert.equal((await present(volunteer)).shifts.get(event)?.[0].duty,shift.duty);
  await changeClub(volunteer,{operation:"register",club,id:event});
  const outcome={...ref,operation:"outcome",summary:"The volunteers put the donated books on the shelf."};
  await assert.rejects(updateEventOperations(founder,outcome),/complete the event/i);
  await changeClub(founder,{operation:"event-state",club,id:event,revision:4,next:"registration_closed"});
  await owner.query("UPDATE club_event SET starts_at=now()-interval '10 minutes' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,event]);
  await changeClub(founder,{operation:"event-state",club,id:event,revision:5,next:"in_progress"});
  await changeClub(founder,{operation:"verify",club,id:event,person:volunteer.account,note:"Checked fictional roster."});
  await changeClub(founder,{operation:"event-state",club,id:event,revision:6,next:"completed"});
  await giveFeedback(volunteer,{...ref,rating:5,comment:"Private response"});
  await assert.rejects(updateEventOperations(volunteer,outcome),/unavailable/);
  await updateEventOperations(founder,outcome);
  await assert.rejects(updateEventOperations(founder,outcome),/already published/);
  const report=(await present(outsider)).outcomes.get(event);
  assert.deepEqual([report?.registered,report?.verified,report?.feedback_count,report?.feedback_average],[1,1,1,null]);
  assert.doesNotMatch(JSON.stringify(report),/Private response/);
  assert.deepEqual(await clubEventAnalytics(founder,club),{completed:1,attendance:[{events:1,members:1}],registered:1,attended:1,verified:1,service:1,reports:1});
  assert.equal(await clubEventAnalytics(volunteer,club),null);
  assert.equal(await clubEventAnalytics(foreignTenant,club),null);
});
