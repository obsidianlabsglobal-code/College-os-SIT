// covers: SP-013, SP-014, SP-021, SP-022
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { assignCoach, createTeam, createTournament, draftSportPlan, enterTeam, recordResult, scheduleFixture } from "../lib/sports";
import { decideSportTravel, verifyExternalOpponent, makeSportShareInvitation, moveKit, requestKit, requestSportTravel, revokeSportResult, sendSportResult, sportOperations, sportSharedResults } from "../lib/sports-operations";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL}), i=fixtures.institution;
const tag=randomUUID().slice(0,7), sport=`Fictional sport ${tag}`, room=randomUUID(), kit=randomUUID(), bus=randomUUID();
let admin:Scope, coach:Scope, student:Scope, recipient:Scope, recipientPeer:Scope, outside:Scope;
let event:string, team:string, rival:string, played:string, future:string;
const date=(hours:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
  .format(new Date(Date.now()+hours*3600000)).replace(" ","T");
async function actor(alias:string,role:Scope["role"]):Promise<Scope>{
  const {rows:[p]}=await owner.query('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {institution:i,account:p.id,role};
}
before(async()=>{
  for(const url of [process.env.MIGRATION_DATABASE_URL,process.env.DATABASE_URL])
    assert.ok(url && ["localhost","127.0.0.1"].includes(new URL(url).hostname));
  [admin,coach,student,outside]=await Promise.all([actor("admin","admin"),actor("faculty","faculty"),actor("student","student"),actor("outsider","student")]);
  recipient={...admin,institution:fixtures.otherInstitution};
  recipientPeer={...outside,institution:fixtures.otherInstitution};
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES ($1,$2,'admin'),($1,$3,'student') ON CONFLICT DO NOTHING",[recipient.institution,recipient.account,recipientPeer.account]);
  await owner.query(`INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus'),($1,$4,$5,'equipment','Fictional campus')`,
  [i,room,`Venue ${tag}`,kit,`Kit ${tag}`]);
  await owner.query("INSERT INTO transport_vehicle(institution_id,id,label,seat_capacity,permitted_capacity) VALUES ($1,$2,$3,40,40)",[i,bus,`Team bus ${tag}`]);
  event=await createTournament(admin,{name:`Cup ${tag}`,sport,level:"intercollege",starts_on:date(-480).slice(0,10),ends_on:date(480).slice(0,10)});
  team=await createTeam(admin,{name:`Home ${tag}`,sport,external:false});
  rival=await createTeam(admin,{name:`Away ${tag}`,sport,external:true});
  await verifyExternalOpponent(admin,{team:rival,institution:`Away College ${tag}`,contactRole:"Sports Officer",method:"official_email"});
  await assignCoach(admin,{team,coach:coach.account});
  for(const t of [team,rival]) await enterTeam(admin,{tournament:event,team:t});
  const base={tournament:event,home:team,away:rival,venue:room,official:coach.account,minutes:60};
  played=await scheduleFixture(admin,{...base,start:date(-10)});
  future=await scheduleFixture(admin,{...base,start:date(55)});
  await recordResult(coach,{fixture:played,home:4,away:2});
});
after(async()=>{
  try{
    await owner.query("DELETE FROM sport_shared_result WHERE sender_id=$1 AND fixture_id=$2",[i,played]);
    await owner.query("DELETE FROM sport_result_invitation WHERE recipient_id=$1 AND issued_by=$2",[recipient.institution,recipient.account]);
    await owner.query("DELETE FROM sport_kit_reservation WHERE institution_id=$1 AND team_id=$2",[i,team]);
    await owner.query("DELETE FROM custody_loan WHERE institution_id=$1 AND resource_id=$2",[i,kit]);
    await owner.query("DELETE FROM sport_trip_vehicle WHERE institution_id=$1 AND vehicle_id=$2",[i,bus]);
    await owner.query("DELETE FROM sport_travel_request WHERE institution_id=$1 AND team_id=$2",[i,team]);
    await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND id=$2",[i,bus]);
    await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2",[i,event]);
    await owner.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2",[i,event]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2",[i,event]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)",[i,team,rival]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id IN ($2,$3)",[i,room,kit]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND ((account_id=$2 AND role='admin') OR (account_id=$3 AND role='student'))",[recipient.institution,recipient.account,recipientPeer.account]);
  } finally { await Promise.all([owner.end(),db.end()]); }
});

// covers: SP-013, SP-014
test("coach requests stay private; only the office can approve, issue and receive kit or approve a team trip",async()=>{
  const request={team,resource:kit,start:date(20),end:date(24)};
  await assert.rejects(()=>requestKit(student,request),/unavailable|out of date|can do this/);
  await assert.rejects(()=>requestKit(coach,{...request,resource:room}),/Choose equipment/);
  const id=await requestKit(coach,request);
  const second=await requestKit(coach,request);
  assert.ok((await sportOperations(coach)).kit.some(x=>x.id===id));
  assert.ok(!(await sportOperations(student)).kit.length);
  await assert.rejects(()=>moveKit(coach,{id,state:"approved",note:"No permission"}),/unavailable|out of date|can do this/);
  await assert.rejects(()=>moveKit(recipient,{id,state:"approved",note:"Other college"}),/unavailable|out of date|can do this/);
  await moveKit(admin,{id,state:"approved",note:"Confirmed kit"});
  await assert.rejects(()=>moveKit(admin,{id:second,state:"approved",note:"Conflicting kit"}),/reservation already holds/);
  await assert.rejects(()=>moveKit(admin,{id,state:"issued",note:"Too early"}),/approved time/);
  await owner.query("UPDATE sport_kit_reservation SET slot=tstzrange(clock_timestamp()-interval '1 hour',clock_timestamp()+interval '1 hour') WHERE institution_id=$1 AND id=$2",[i,id]);
  await moveKit(admin,{id,state:"issued",note:"Complete"});
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM custody_loan WHERE institution_id=$1 AND resource_id=$2 AND returned_at IS NULL",[i,kit])).rows[0].n,1);
  await moveKit(admin,{id,state:"returned",note:"Good condition",condition:"good"});
  assert.equal((await sportOperations(coach)).kit.find(x=>x.id===id)?.state,"returned");

  const trip={team,fixture:future,destination:"Fictional away ground",seats:12,start:date(50),end:date(60)};
  await assert.rejects(()=>requestSportTravel(coach,{...trip,fixture:played}),/upcoming fixture/);
  await assert.rejects(()=>requestSportTravel(coach,{...trip,start:date(56)}),/upcoming fixture/);
  const travel=await requestSportTravel(coach,trip);
  await assert.rejects(()=>requestSportTravel(coach,trip),/one open request/);
  await assert.rejects(()=>decideSportTravel(coach,{id:travel,state:"approved",note:"No permission"}),/unavailable|out of date|can do this/);
  await decideSportTravel(admin,{id:travel,state:"approved",note:"Approved campus van schedule",vehicle:bus});
  assert.equal((await sportOperations(coach)).travel.find(x=>x.id===travel)?.state,"approved");
  assert.deepEqual((await sportOperations(recipient)).travel,[]);
});

// covers: SP-021
test("an opted-in college receives a one-use verified result snapshot, never player identities",async()=>{
  await assert.rejects(()=>makeSportShareInvitation(student),/unavailable|out of date|can do this/);
  const code=await makeSportShareInvitation(recipient);
  assert.match(code,/^[A-Za-z0-9_-]{32}$/);
  await assert.rejects(()=>sendSportResult(admin,{fixture:future,code}),/verified intercollege result/);
  await assert.rejects(()=>sendSportResult(coach,{fixture:played,code}),/unavailable|out of date|can do this/);
  const share=await sendSportResult(admin,{fixture:played,code});
  await assert.rejects(()=>sendSportResult(admin,{fixture:played,code}),/invitation is not usable/);
  const record=(await sportSharedResults(recipient)).find(x=>x.id===share);
  assert.equal(record?.result_label,"4–2");
  assert.equal(record?.direction,"Received");
  assert.deepEqual(Object.keys(record!).sort(),["direction","fixture_label","id","result_label","submitted_at"]);
  assert.deepEqual(await sportSharedResults(recipientPeer),[]);
  await revokeSportResult(recipient,share);
  assert.ok(!(await sportSharedResults(admin)).some(x=>x.id===share));
});

// covers: SP-022
test("planning drafts are read-only, size-bounded and scoped to a valid league",async()=>{
  const day=date(96).slice(0,10), input={tournament:event,home:team,away:rival,venue:room,official:coach.account,day};
  assert.equal(await draftSportPlan(student,input),null);
  assert.deepEqual(await draftSportPlan(recipient,input),[]);
  const old=(await owner.query("SELECT count(*)::int AS n FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2",[i,event])).rows[0].n;
  const options=await draftSportPlan(admin,input);
  assert.equal(options?.length,3);
  for(const x of options!) assert.equal(x.end.getTime()-x.start.getTime(),3600000);
  const after=(await owner.query("SELECT count(*)::int AS n FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2",[i,event])).rows[0].n;
  assert.equal(after,old);
});
