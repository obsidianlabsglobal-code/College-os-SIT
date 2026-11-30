// covers: TR-022, TR-023, TO-014, TO-019
import "../scripts/environment";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {Pool} from "pg";
import {db,transaction} from "../lib/db";
import {fixtures as f,demoEmail} from "../scripts/fixtures";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip,officeTripList,officeTripStatus} from "../lib/transport/trips";
import {saveTransportPreferences,recordPickupAlerts} from "../lib/transport/pickup-alerts";
import {studentTimeline} from "../lib/transport/student-timeline";
import {transportCommandCentre} from "../lib/transport/command-centre";
import {changeDisruption} from "../lib/transport/disruptions";
import {linkReplacement,riderReplacements} from "../lib/transport/incident-responses";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

test("fictional service: opted-in reminders, eligible replacements, measured outcomes and every dated trip state",async()=>{
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const gate=await grantFakeTransportOffice(owner);
  const office={institution:f.institution,account:gate.account,role:"transport"} as const;
  const {rows:[person]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
  const student={...office,account:person.id,role:"student"} as const;
  const outsider={...student,institution:f.otherInstitution};
  const {rows:[pref]}=await owner.query<{phone_alerts:boolean;arrival_reminders:boolean;notice_language:string}>(
    "SELECT phone_alerts,arrival_reminders,notice_language FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
  const trips:string[]=[],codes:string[]=[],vehicles:string[]=[],incidents:string[]=[];
  const tag=randomUUID().slice(0,8),today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",dateStyle:"short"}).format(new Date());
  const date=new Date(today+"T00:00:00Z"),weekday=date.getUTCDay()||7;
  const nextWeek=new Date(+date+7*86400000).toISOString().slice(0,10);
  const stops=[{label:"Fictional depot",lat:12.310,lon:76.600,offset:0},{label:"Fictional pickup",lat:12.316,lon:76.609,offset:5},{label:"Fictional campus",lat:12.322,lon:76.612,offset:15}];
  const now=new Date(Date.now()-16*60_000),fix={lat:stops[0].lat,lon:stops[0].lon,observedAt:now.toISOString()};
  const makeTrip=async(label:string,direction:"inbound"|"outbound",serviceOn=today)=>{
    const code=`C-${tag}-${label}`,title=`Fictional service ${tag} ${label}`;
    codes.push(code);vehicles.push(title);
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title,direction});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops});
    const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title,seats:12,capacity:14});
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday,departure:"07:20"});
    const trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day:serviceOn,mode:"simulated"});
    trips.push(trip);
    return {route,trip,stops:(await transportCatalog(office))!.routes.find(x=>x.id===route)!.stops};
  };
  const service=async(trip:string)=>(await officeTripList(office)).trips.find(x=>x.id===trip)!.service_state;
  const health=async()=>(await transportCommandCentre(office))!.counts.find(x=>x.mode==="simulated")!;
  const baseline=await health();
  const deadline=()=>new Date(Date.now()+4*60_000).toISOString();
  const notice=async(trip:string,stop:string,kind:"heavy_traffic"|"breakdown"|"trip_cancelled")=>{
    const id=await changeDisruption(office,{operation:"open-disruption",trip,stop,kind,clock:"update",when:deadline(),action:"await_staff"});
    incidents.push(id);return id;
  };
  try {
    const primary=await makeTrip("main","inbound"),relief=await makeTrip("relief","inbound");
    const reverse=await makeTrip("reverse","outbound"),wrongDay=await makeTrip("otherday","inbound",nextWeek);
    const waiting=primary.stops[1].id;
    await changeTransportCatalog(student,{operation:"student-choice",route:primary.route,stop:waiting});
    assert.equal(await service(primary.trip),"scheduled");
    await owner.query("INSERT INTO transport_driver_check(institution_id,trip_id,driver_id,results) VALUES($1,$2,$3,'{}')",[f.institution,primary.trip,office.account]);
    assert.equal(await service(primary.trip),"preparing");
    assert.equal((await officeTripStatus(office,today)).find(x=>x.id===primary.trip)?.service_state,"preparing");
    assert.equal((await health()).preparing,baseline.preparing+1);
    assert.deepEqual(await officeTripStatus({...office,institution:f.otherInstitution},today),[]);
    for(const trip of trips)await changeTransportTrip(office,{operation:"start-trip",trip});
    assert.equal(await service(primary.trip),"active");
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=$3 WHERE institution_id=$1 AND id=$2",[f.institution,primary.trip,now]);
    const record=()=>transaction(c=>recordPickupAlerts(c,f.institution,primary.trip,fix,now));
    await saveTransportPreferences(student,{locale:"en",phoneAlerts:true,arrivalReminders:false});
    assert.deepEqual(await record(),[]);
    assert.equal((await studentTimeline(student))?.alertedAt,null);
    await assert.rejects(()=>saveTransportPreferences(outsider,{locale:"en",phoneAlerts:false,arrivalReminders:true}));
    await saveTransportPreferences(student,{locale:"en",phoneAlerts:true,arrivalReminders:true});
    assert.deepEqual(await record(),[],"simulation never queues a physical phone wake");
    await record();
    assert.ok((await studentTimeline(student))?.alertedAt);
    assert.equal((await owner.query("SELECT count(*)::int AS count FROM transport_pickup_alert WHERE institution_id=$1 AND trip_id=$2",[f.institution,primary.trip])).rows[0].count,1);
    assert.equal(await studentTimeline(outsider),null);
    await saveTransportPreferences(student,{locale:"en",phoneAlerts:false,arrivalReminders:false});
    assert.equal((await studentTimeline(student))?.alertedAt,null);
    await notice(primary.trip,waiting,"heavy_traffic");
    assert.equal(await service(primary.trip),"delayed");
    const pause=await notice(primary.trip,waiting,"breakdown");
    assert.equal(await service(primary.trip),"paused");
    assert.equal((await health()).paused,baseline.paused+1);
    for(const unsuitable of [reverse,wrongDay])await assert.rejects(()=>linkReplacement(office,{
      incident:pause,trip:unsuitable.trip,stop:unsuitable.stops[1].id,officeConfirmed:true
    }),/no longer available/);
    await linkReplacement(office,{incident:pause,trip:relief.trip,stop:relief.stops[1].id,officeConfirmed:true});
    assert.deepEqual(await riderReplacements(student),[]);
    await changeDisruption(office,{operation:"publish-disruption",incident:pause,expected:1,stage:"update",clock:"update",when:deadline(),action:"replacement"});
    assert.equal((await riderReplacements(student)).length,1);
    assert.deepEqual(await riderReplacements(outsider),[]);
    await notice(relief.trip,relief.stops[1].id,"breakdown");
    assert.deepEqual(await riderReplacements(student),[]);
    const {rows:[{revision}]}=await owner.query<{revision:number}>("SELECT revision FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,primary.trip]);
    const event=(stop:string,at:Date)=>owner.query(`INSERT INTO transport_stop_event(institution_id,trip_id,route_id,revision,stop_id,event_kind,recorded_at,recorded_by)
      VALUES($1,$2,$3,$4,$5,'arrival',$6,$7)`,[f.institution,primary.trip,primary.route,revision,stop,at,office.account]);
    await event(waiting,new Date(+now+6*60_000));
    await event(primary.stops[2].id,new Date(+now+14*60_000));
    await changeTransportTrip(office,{operation:"complete-trip",trip:primary.trip});
    assert.equal(await service(primary.trip),"completed");
    const final=await health();
    assert.equal(final.forecast_samples,baseline.forecast_samples+1);
    if(!baseline.forecast_samples)assert.equal(final.forecast_mean_error_seconds,60);
    assert.equal(final.service_samples,baseline.service_samples+1);
    assert.equal(final.service_on_time,baseline.service_on_time+1);
    await notice(reverse.trip,reverse.stops[1].id,"trip_cancelled");
    assert.equal(await service(reverse.trip),"cancelled");
  }finally{
    try {
      for(const id of incidents){
        const {rows:[row]}=await owner.query<{case_id:string}>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,id]);
        await owner.query("DELETE FROM transport_replacement WHERE institution_id=$1 AND disruption_id=$2",[f.institution,id]);
        for(const table of ["transport_disruption_receipt","transport_disruption_notice"])
          await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`,[f.institution,id]);
        await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,id]);
        if(row){
          // Scope cleanup to this fixture's original case events; preserve the audit and queue policies.
          await owner.query(`DELETE FROM job j USING audit_event a WHERE j.institution_id=$1 AND a.institution_id=$1
            AND a.id=j.event_id AND a.entity_id=$2 AND a.action='case.opened' AND j.rule_key='safety-escalate'`,[f.institution,row.case_id]);
          await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,row.case_id]);
        }
      }
      for(const table of ["transport_driver_check","transport_stop_event","transport_pickup_alert","transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=ANY($2::uuid[])`,[f.institution,trips]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=ANY($2::uuid[])",[f.institution,trips]);
      await clearTransportFixture(owner,codes,vehicles,gate);
      if(pref)await owner.query("UPDATE transport_rider_preference SET phone_alerts=$3,arrival_reminders=$4,notice_language=$5 WHERE institution_id=$1 AND student_id=$2",
        [f.institution,student.account,pref.phone_alerts,pref.arrival_reminders,pref.notice_language]);
      else await owner.query("DELETE FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
    } finally {await Promise.all([owner.end(),db.end()]);}
  }
});
