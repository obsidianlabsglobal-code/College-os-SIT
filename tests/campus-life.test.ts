import "../scripts/environment";
import assert from "node:assert/strict";
import { after,test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { fixtures,demoEmail } from "../scripts/fixtures";
import { db } from "../lib/db";
import { changeClub } from "../lib/clubverse";
import { clubView } from "../lib/club-views";
import { checkIn,checkinCode,checkinView } from "../lib/club-checkin";
import { clubEventAnalytics } from "../lib/club-event-operations";
import { custodianWeek } from "../lib/club-bookings";
import { sportVenueGrid,availabilityHours } from "../lib/sports-availability";
import type { Scope } from "../lib/scope";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([db.end(),owner.end()]);});
const stamp=(offset:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
  .format(new Date(Date.now()+offset)).replace(" ","T");
async function actor(alias:string,role:Scope["role"],institution=fixtures.institution):Promise<Scope> {
  const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:row.id,role,institution};
}

// Design Bible p22 QR sheet: a signed code, registered students only, inside the event window, once; never verifies.
test("a registered student checks in once with the event code and an officer still verifies attendance",async()=>{
  const founder=await actor("faculty","faculty"), office=await actor("admin","admin"), student=await actor("student","student"),
    outsider=await actor("outsider","student"), foreign=await actor("tenant","student",fixtures.otherInstitution);
  const club=await changeClub(founder,{operation:"draft",name:`Fictional check-in club ${randomUUID()}`,purpose:"Campus events.",
    rules:"Open to campus.",joining:"open",audience:"campus",category:"technical"});
  for (const [revision,next,who] of [[0,"submitted",founder],[1,"under_review",office],[2,"approved",office]] as const)
    await changeClub(who,{operation:"proposal",id:club,revision,next});
  const event=await changeClub(founder,{operation:"event-draft",club,title:"Check-in rehearsal",location:"Seminar hall",requirements:"Fictional.",
    audience:"eligible",capacity:10,starts:stamp(3*86400000),ends:stamp(3*86400000+3600000)});
  for (const [revision,next,who] of [[0,"pending_approval",founder],[1,"approved",office],[2,"published",founder],[3,"registration_open",founder]] as const)
    await changeClub(who,{operation:"event-state",club,id:event,revision,next});
  await changeClub(student,{operation:"register",club,id:event});
  const code=checkinCode(fixtures.institution,event)!;
  assert.ok(code && code.length>=20);
  assert.notEqual(checkinCode(fixtures.otherInstitution,event),code);

  await assert.rejects(checkIn(student,{event,code}),/an hour before the event starts/);
  await owner.query("UPDATE club_event SET starts_at=now()+interval '20 minutes',ends_at=now()+interval '2 hours' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,event]);
  // One letter off, and never the same letter: about one real code in 64 ends in x.
  await assert.rejects(checkIn(student,{event,code:code.slice(0,-1)+(code.endsWith("x")?"y":"x")}),/unavailable/);
  await assert.rejects(checkIn(outsider,{event,code}),/Only students registered/);
  await assert.rejects(checkIn(foreign,{event,code}),/unavailable/);
  await assert.rejects(checkIn(founder,{event,code}),/unavailable/);
  assert.equal((await checkinView(student,event,code))?.window_open,true);
  assert.equal((await checkinView(student,event,"wrong"))?.code_ok,false);
  assert.equal(await checkinView(foreign,event,code),null);

  await checkIn(student,{event,code});
  await assert.rejects(checkIn(student,{event,code}),/already checked in/);
  const view=await checkinView(student,event,code);
  assert.ok(view?.checked_in_at instanceof Date);
  assert.equal(view?.verified,false);
  const officer=await clubView(founder,club,{event,page:0});
  assert.equal(officer?.events.find(e=>e.id===event)?.checked_in,1);
  assert.ok(officer?.registrations.find(r=>r.account_id===student.account)?.checked_in_at instanceof Date);
  assert.equal(officer?.registrations.find(r=>r.account_id===student.account)?.verified_at,null);
  assert.equal((await clubView(student,club))?.events.find(e=>e.id===event)?.checked_in ?? null,null);

  await owner.query("UPDATE club_event SET starts_at=now()-interval '5 minutes' WHERE (institution_id,id)=($1,$2)",[fixtures.institution,event]);
  await changeClub(founder,{operation:"event-state",club,id:event,revision:4,next:"registration_closed"});
  await changeClub(founder,{operation:"event-state",club,id:event,revision:5,next:"in_progress"});
  await changeClub(founder,{operation:"event-state",club,id:event,revision:6,next:"completed"});
  await assert.rejects(checkIn(student,{event,code}),/already checked in/);
  assert.deepEqual(await clubEventAnalytics(founder,club),{completed:1,attendance:[],registered:1,attended:1,verified:0,service:0,reports:0});
});

test("the booking calendar and venue grid show only what the caller may see",async()=>{
  const custodian=await actor("faculty","faculty"), office=await actor("admin","admin"), student=await actor("student","student");
  const room=randomUUID(), venue=randomUUID(), tag=randomUUID().slice(0,8);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Block A'),($1,$4,$5,'room','Grounds')",
    [fixtures.institution,room,`Booking room ${tag}`,venue,`Grid turf ${tag}`]);
  await owner.query("INSERT INTO sport_venue (institution_id,resource_id,venue_type) VALUES ($1,$2,'field')",[fixtures.institution,venue]);
  const {rows:[event]}=await owner.query<{id:string}>(`SELECT e.id FROM club_event e WHERE e.institution_id=$1 LIMIT 1`,[fixtures.institution]);
  const {rows:[day]}=await owner.query<{tomorrow:string}>("SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date+1)::text AS tomorrow");
  const slot=`[${day.tomorrow}T10:00:00+05:30,${day.tomorrow}T11:00:00+05:30)`;
  await owner.query("INSERT INTO resource_booking (institution_id,resource_id,event_id,requested_by,slot,state) VALUES ($1,$2,$3,$4,$5,'requested'),($1,$6,$3,$4,$5,'confirmed')",
    [fixtures.institution,room,event.id,office.account,slot,venue]);
  assert.equal((await custodianWeek(custodian)).filter(b=>b.resource_id===room).length,0);
  await owner.query("INSERT INTO resource_custodian (institution_id,resource_id,account_id,ends_at) VALUES ($1,$2,$3,now()+interval '1 day')",[fixtures.institution,room,custodian.account]);
  const week=(await custodianWeek(custodian)).filter(b=>b.resource_id===room);
  assert.deepEqual(week.map(b=>({state:b.state,day:b.day})),[{state:"requested",day:day.tomorrow}]);
  assert.equal((await custodianWeek(student)).some(b=>b.resource_id===room),false);

  const grid=await sportVenueGrid(student,day.tomorrow);
  assert.equal(grid.day,day.tomorrow);
  const row=grid.venues.find(v=>v.id===venue)!;
  assert.equal(row.busy.length,availabilityHours.length);
  assert.deepEqual(availabilityHours.filter((_,i)=>row.busy[i]),[10]);
  assert.equal(grid.venues.some(v=>v.id===room),false);
  assert.deepEqual(await sportVenueGrid({...student,institution:fixtures.otherInstitution},day.tomorrow),{day:null,venues:[]});
});
