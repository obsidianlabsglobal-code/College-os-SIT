// covers: SL-006, LE-016 (rider finds an eligible published route, stop and dated service status; leadership sees aggregates only)
import "../scripts/environment";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {Pool} from "pg";
import {db} from "../lib/db";
import {demoEmail,fixtures as f} from "../scripts/fixtures";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {upcomingRiderTrips} from "../lib/transport/rider-schedule";
import {transportCommandCentre} from "../lib/transport/command-centre";
import {changeDisruption} from "../lib/transport/disruptions";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

test("a rider finds eligible routes, stops and service status; leadership oversight stays aggregate and scoped",async()=>{
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const gate=await grantFakeTransportOffice(owner);
  const office={institution:f.institution,account:gate.account,role:"transport"} as const;
  const id=async(alias:string)=>(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id;
  const student={institution:f.institution,account:await id("student"),role:"student"} as const;
  const principal={institution:f.institution,account:await id("principal"),role:"principal"} as const;
  const stranger={institution:f.institution,account:await id("tenant"),role:"student"} as const;
  const {rows:[savedChoice]}=await owner.query<{route_id:string;stop_id:string}>(
    "SELECT route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
  const tag=randomUUID().slice(0,8),codes=[`SL-${tag}`,`SLD-${tag}`],vehicles=[`Fictional rider bus ${tag}`],trips:string[]=[],incidents:string[]=[];
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",dateStyle:"short"}).format(new Date());
  const weekday=new Date(today+"T00:00:00Z").getUTCDay()||7;
  const stops=[{label:"Fictional market",lat:12.31,lon:76.6,offset:0},{label:"Fictional library",lat:12.315,lon:76.605,offset:6},{label:"Fictional campus",lat:12.32,lon:76.61,offset:15}];
  try {
    const route=await changeTransportCatalog(office,{operation:"create-route",code:codes[0],title:`Fictional rider route ${tag}`,direction:"inbound"});
    const draft=await changeTransportCatalog(office,{operation:"create-route",code:codes[1],title:`Fictional draft route ${tag}`,direction:"inbound"});
    const offered=async()=>(await transportCatalog(student))?.routes.map(r=>r.id)??[];
    assert.ok(!(await offered()).includes(route),"an unpublished route is not offered to riders");
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops});
    const catalog=(await transportCatalog(student))!;
    const listed=catalog.routes.find(r=>r.id===route)!;
    assert.deepEqual(listed.stops.map(s=>s.label),stops.map(s=>s.label));
    assert.ok(listed.stops.every(s=>s.lat===null&&s.lon===null),"riders see named stops, not coordinates");
    assert.ok(!(await offered()).includes(draft));
    assert.equal(await transportCatalog(stranger),null,"someone without a current student membership here sees nothing");
    assert.equal(await transportCatalog({...student,institution:f.otherInstitution}),null);
    assert.equal(await transportCatalog({...student,role:"transport"}),null,"a forged office role sees nothing");

    const bus=await changeTransportCatalog(office,{operation:"create-vehicle",title:vehicles[0],seats:30,capacity:34});
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle:bus,weekday,departure:"07:10"});
    const trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day:today,mode:"simulated"});
    trips.push(trip);
    const pickup=listed.stops[1].id;
    await assert.rejects(()=>changeTransportCatalog(stranger,{operation:"student-choice",route,stop:pickup}));
    await changeTransportCatalog(student,{operation:"student-choice",route,stop:pickup});
    const upcoming=async()=>(await upcomingRiderTrips(student)).find(t=>t.id===trip);
    assert.deepEqual({...await upcoming()},{id:trip,day:today,stop:"Fictional library",destination:"Fictional campus",direction:"inbound",
      pickup_at:"07:16",arrival_at:"07:25",mode:"simulated",state:"scheduled"});
    assert.deepEqual(await upcomingRiderTrips({...student,institution:f.otherInstitution}),[]);
    assert.deepEqual(await upcomingRiderTrips(stranger),[]);

    // Leadership: aggregate service health only, no named buses, and only for a current principal of this college.
    const before=(await transportCommandCentre(principal))!;
    assert.deepEqual(before.buses,[]);
    await changeTransportTrip(office,{operation:"start-trip",trip});
    const during=(await transportCommandCentre(principal))!;
    const counts=(c:typeof during)=>c.counts.find(x=>x.mode==="simulated")!;
    assert.equal(counts(during).active,counts(before).active+1);
    assert.deepEqual(during.buses,[]);
    assert.ok((await transportCommandCentre(office))!.buses.some(b=>b.vehicle===vehicles[0]),"the office sees the named bus");
    assert.equal(await transportCommandCentre(student),null);
    assert.equal(await transportCommandCentre({...student,role:"principal"}),null);
    assert.equal(await transportCommandCentre({...principal,institution:f.otherInstitution}),null);

    // A cancellation reaches the chosen rider as a service status on the same dated trip.
    incidents.push(await changeDisruption(office,{operation:"open-disruption",trip,stop:pickup,kind:"trip_cancelled",clock:"update",
      when:new Date(Date.now()+5*60_000).toISOString(),action:"await_staff"}));
    assert.equal((await upcoming())?.state,"cancelled");
  } finally {
    try {
      for(const incident of incidents){
        const {rows:[row]}=await owner.query<{case_id:string}>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
        for(const table of ["transport_update_warning","transport_disruption_receipt","transport_disruption_notice"])
          await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`,[f.institution,incident]);
        await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
        if(row){
          await owner.query(`DELETE FROM job j USING audit_event a WHERE j.institution_id=$1 AND a.institution_id=$1
            AND a.id=j.event_id AND a.entity_id=$2 AND a.action='case.opened' AND j.rule_key='safety-escalate'`,[f.institution,row.case_id]);
          await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,row.case_id]);
        }
      }
      for(const table of ["transport_pickup_alert","transport_position","transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=ANY($2::uuid[])`,[f.institution,trips]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=ANY($2::uuid[])",[f.institution,trips]);
      await clearTransportFixture(owner,codes,vehicles,gate);
      if(savedChoice)await owner.query(`INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4)
        ON CONFLICT (institution_id,student_id) DO UPDATE SET route_id=EXCLUDED.route_id,stop_id=EXCLUDED.stop_id`,
        [f.institution,student.account,savedChoice.route_id,savedChoice.stop_id]);
    } finally {await Promise.all([owner.end(),db.end()]);}
  }
});
