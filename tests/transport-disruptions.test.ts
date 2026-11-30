// covers: TR-018, TR-020, TR-021, TR-023, TR-025, TO-011, TO-012, TO-013 (office and localized in-app notices only)
import "../scripts/environment";
import {after,before,test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {db} from "../lib/db";
import type {Scope} from "../lib/scope";
import {fixtures as f,demoEmail} from "../scripts/fixtures";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {changeDisruption,officeDisruptions,riderDisruptions} from "../lib/transport/disruptions";
import {changeOccupancy} from "../lib/transport/occupancy";
import {linkReplacement,riderReplacements} from "../lib/transport/incident-responses";
import {studentTimeline} from "../lib/transport/student-timeline";
import {saveTransportPreferences} from "../lib/transport/pickup-alerts";
import {fictionalTransportRoutes} from "../lib/transport/demo-fixtures";
import {clearTransportFixture,grantFakeTransportOffice,scheduledTransportTestPool} from "./transport-fixture";
const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
const worker=scheduledTransportTestPool();
const mark=randomUUID().slice(0,8),code="INC-"+mark,title="Example Disruption Bus "+mark;
let gate:Awaited<ReturnType<typeof grantFakeTransportOffice>>,office:Scope,en:Scope,kn:Scope,tenant:Scope,trip="",incident="",report="",backupTrip="";
let options: {student_id:string;notice_language:string;phone_alerts:boolean}[]=[];
before(async()=>{
  gate=await grantFakeTransportOffice(owner);
  office={account:gate.account,role:"transport",institution:f.institution};
  const people=await owner.query<{alias:string;id:string}>('SELECT split_part(email,\'@\',1) AS alias,id FROM "user" WHERE email=ANY($1)',[["student","outsider","tenant"].map(demoEmail)]);
  const ids=Object.fromEntries(people.rows.map(r=>[r.alias,r.id]));
  en={account:ids.student,role:"student",institution:f.institution};kn={...en,account:ids.outsider};tenant={...en,account:ids.tenant,institution:f.otherInstitution};
  options=(await owner.query<typeof options[number]>("SELECT student_id,notice_language,phone_alerts FROM transport_rider_preference WHERE institution_id=$1 AND student_id=ANY($2)",[f.institution,[en.account,kn.account]])).rows;
});
after(async()=>{
  try{
    if(incident) {
      const {rows:[r]}=await owner.query<{case_id:string}>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
      await owner.query("DELETE FROM transport_replacement WHERE institution_id=$1 AND disruption_id=$2",[f.institution,incident]);
      await owner.query("DELETE FROM transport_update_warning WHERE institution_id=$1 AND disruption_id=$2",[f.institution,incident]);
      await owner.query("DELETE FROM transport_disruption_receipt WHERE institution_id=$1 AND disruption_id=$2",[f.institution,incident]);
      await owner.query("DELETE FROM transport_disruption_notice WHERE institution_id=$1 AND disruption_id=$2",[f.institution,incident]);
      await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
      if(r) await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,r.case_id]);
    }
    if(report)await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,report]);
    if(trip){
      await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    if(backupTrip){
      await owner.query("DELETE FROM transport_occupancy WHERE institution_id=$1 AND trip_id=$2",[f.institution,backupTrip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,backupTrip]);
    }
    if(en&&kn){
      await owner.query("DELETE FROM transport_rider_preference WHERE institution_id=$1 AND student_id=ANY($2)",[f.institution,[en.account,kn.account]]);
      for(const o of options)await owner.query("INSERT INTO transport_rider_preference(institution_id,student_id,notice_language,phone_alerts) VALUES($1,$2,$3,$4)",[f.institution,o.student_id,o.notice_language,o.phone_alerts]);
    }
    if(gate)await clearTransportFixture(owner,[code,code+"-B"],[title,title+" Relief"],gate);
  }finally{await Promise.all([owner.end(),db.end(),worker.end()]);}
});
test("office posts English and Kannada trip-scoped messages, counts reads, warns overdue and closes once",async()=>{
  const route=await changeTransportCatalog(office,{operation:"create-route",code,title,direction:"inbound"});
  await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:fictionalTransportRoutes[0].stops});
  const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title,seats:36,capacity:40});
  const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday:3,departure:"07:20"});
  const stop=(await transportCatalog(en))!.routes.find(r=>r.id===route)!.stops[1].id;
  for(const r of [en,kn])await changeTransportCatalog(r,{operation:"student-choice",route,stop});
  await saveTransportPreferences(en,{locale:"en",phoneAlerts:false});
  await saveTransportPreferences(kn,{locale:"kn",phoneAlerts:false});
  trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day:"2026-12-02",mode:"simulated"});
  const input={operation:"open-disruption",trip,kind:"puncture",stop,clock:"update",when:new Date(Date.now()+120_000).toISOString(),action:"wait_at_stop"};
  await assert.rejects(()=>changeDisruption(office,input));
  await changeTransportTrip(office,{operation:"start-trip",trip});
  await assert.rejects(()=>changeDisruption(en,input));
  await assert.rejects(()=>changeDisruption({...office,institution:f.otherInstitution},input));
  // covers: TR-018, TO-011 office expiry is bounded and independently authorized.
  await assert.rejects(()=>changeDisruption(office,{...input,expiresAt:new Date(Date.now()-1_000).toISOString()}),/after publication/);
  await assert.rejects(()=>changeDisruption(office,{...input,expiresAt:new Date(Date.now()+8*86_400_000).toISOString()}),/within seven days/);
  await assert.rejects(()=>changeDisruption(office,{...input,expiresAt:new Date(Date.now()+60_000).toISOString()}),/before the promised update/);
  incident=await changeDisruption(office,input);
  const enNotice=(await riderDisruptions(en))[0],knNotice=(await riderDisruptions(kn))[0];
  assert.equal(enNotice.stale,false);
  assert.match(enNotice.body,/flat tyre.+update/);
  assert.match(knNotice.body,/ಕ್ಷಮಿಸಿ/);
  assert.doesNotMatch(knNotice.body,/flat tyre/);
  assert.doesNotMatch(JSON.stringify(await riderDisruptions(tenant)),/Fern Square/);
  await changeDisruption(en,{operation:"read-disruption",incident,sequence:1});
  assert.equal((await officeDisruptions(office)).events[0].history[0].read,1);
  report=await changeDisruption(en,{operation:"report-bus",trip,summary:"Fixture ride report",body:"The usual stop was not used."});
  await assert.rejects(()=>changeDisruption(tenant,{operation:"report-bus",trip,summary:"x",body:"x"}));
  const sweep=async()=>Number((await worker.query("SELECT office_messages FROM public.transport_scheduled_maintenance()")).rows[0].office_messages);
  assert.equal(await sweep(),0,"future promises do not queue warnings");
  const messages=()=>owner.query<{institution_id:string;account_id:string}>(`SELECT institution_id,account_id FROM push_message
    WHERE title='Promised bus update overdue' AND created_at >= (SELECT created_at FROM transport_disruption WHERE institution_id=$1 AND id=$2)`,[f.institution,incident]);
  await owner.query("UPDATE transport_disruption_notice SET update_by=clock_timestamp()-interval '1 minute' WHERE institution_id=$1 AND disruption_id=$2 AND sequence=1",[f.institution,incident]);
  const concurrent=await Promise.all([sweep(),sweep()]);
  assert.deepEqual(concurrent.sort(),[0,1],"only one worker queues the warning");
  assert.deepEqual((await messages()).rows,[{institution_id:f.institution,account_id:office.account}]);
  await owner.query("UPDATE transport_disruption SET update_by=clock_timestamp()-interval '1 minute' WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
  assert.equal((await officeDisruptions(office)).events[0].overdue,true);
  assert.equal((await riderDisruptions(en))[0].stale,true);
  assert.equal((await riderDisruptions(kn))[0].stale,true);
  const backupRoute=await changeTransportCatalog(office,{operation:"create-route",code:code+"-B",title:"Relief Route",direction:"inbound"});
  await changeTransportCatalog(office,{operation:"publish-stops",route:backupRoute,expected:0,stops:fictionalTransportRoutes[0].stops});
  const backupVehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title:title+" Relief",seats:2,capacity:4});
  const backupSchedule=await changeTransportCatalog(office,{operation:"create-schedule",route:backupRoute,vehicle:backupVehicle,weekday:3,departure:"07:30"});
  backupTrip=await changeTransportTrip(office,{operation:"create-trip",schedule:backupSchedule,day:"2026-12-02",mode:"simulated"});
  await changeTransportTrip(office,{operation:"start-trip",trip:backupTrip});
  const pickup=(await transportCatalog(office))!.routes.find(r=>r.id===backupRoute)!.stops[0].id;
  const alternative={incident,trip:backupTrip,stop:pickup,officeConfirmed:true};
  await changeOccupancy(office,{operation:"record-count",trip:backupTrip,count:1});
  await assert.rejects(()=>linkReplacement(office,alternative),/seating/);
  await changeOccupancy(office,{operation:"record-count",trip:backupTrip,count:0});
  await linkReplacement(office,alternative);
  assert.deepEqual(await riderReplacements(en),[]);
  const expiresAt=new Date(Date.now()+180_000).toISOString();
  await changeDisruption(office,{operation:"publish-disruption",incident,expected:1,stage:"update",clock:"update",
    when:new Date(Date.now()+60_000).toISOString(),expiresAt,action:"replacement"});
  assert.equal((await riderReplacements(en))[0]?.vehicle,title+" Relief");
  assert.equal((await riderReplacements(kn))[0]?.vehicle,title+" Relief");
  assert.deepEqual(await riderReplacements(tenant),[]);
  assert.equal((await riderDisruptions(en))[0].expires_at?.toISOString(),expiresAt);
  assert.match((await studentTimeline(en))?.notice?.body??"",/Relief|replacement/i);
  // Rebase all three fixture timestamps on a clock in the past without weakening the production constraint.
  const beforeExpiry=(await owner.query<{published_at:Date;update_by:Date;expires_at:Date;body_en:string}>(`SELECT published_at,update_by,expires_at,body_en
    FROM transport_disruption_notice WHERE institution_id=$1 AND disruption_id=$2 AND sequence=2`,[f.institution,incident])).rows[0];
  await owner.query(`UPDATE transport_disruption_notice
    SET published_at=published_at-interval '4 minutes',update_by=update_by-interval '4 minutes',expires_at=expires_at-interval '4 minutes'
    WHERE institution_id=$1 AND disruption_id=$2 AND sequence=2`,[f.institution,incident]);
  assert.deepEqual(await riderReplacements(en),[]);
  assert.match((await riderDisruptions(en)).find(n=>n.seq===2)!.body,/expired/);
  assert.match((await riderDisruptions(kn)).find(n=>n.seq===2)!.body,/ಅವಧಿ ಮುಗಿದಿದೆ/);
  assert.equal((await riderDisruptions(en)).find(n=>n.seq===2)!.alternative_recheck,false);
  assert.equal((await studentTimeline(en))?.disruption,"breakdown");
  assert.match((await studentTimeline(en))?.notice?.body??"",/expired/);
  assert.equal((await officeDisruptions(office)).events.find(e=>e.id===incident)?.state,"open");
  const preserved=await owner.query(`SELECT body_en FROM transport_disruption_notice WHERE institution_id=$1 AND disruption_id=$2 AND sequence=2`,[f.institution,incident]);
  assert.equal(preserved.rows[0]?.body_en,beforeExpiry.body_en);
  await owner.query(`UPDATE transport_disruption_notice SET published_at=$3,update_by=$4,expires_at=$5
    WHERE institution_id=$1 AND disruption_id=$2 AND sequence=2`,[f.institution,incident,beforeExpiry.published_at,beforeExpiry.update_by,beforeExpiry.expires_at]);
  await changeTransportTrip(office,{operation:"complete-trip",trip:backupTrip});
  assert.deepEqual(await riderReplacements(en),[]);
  assert.equal((await riderDisruptions(en))[0].alternative_recheck,true);
  await owner.query(`UPDATE transport_disruption_notice
    SET published_at=published_at-interval '4 minutes',update_by=update_by-interval '4 minutes',expires_at=expires_at-interval '4 minutes'
    WHERE institution_id=$1 AND disruption_id=$2 AND sequence=2`,[f.institution,incident]);
  const renewed={operation:"publish-disruption",incident,expected:2,stage:"update",clock:"update",
    when:new Date(Date.now()+60_000).toISOString(),expiresAt:new Date(Date.now()+120_000).toISOString(),action:"wait_at_stop"};
  await assert.rejects(()=>changeDisruption({...office,institution:f.otherInstitution},renewed));
  await changeDisruption(office,renewed);
  assert.equal((await riderDisruptions(en))[0].seq,3);
  assert.equal((await riderDisruptions(en))[0].expired,false);
  assert.equal((await riderDisruptions(en)).find(n=>n.seq===2)?.expired,true);
  assert.match((await studentTimeline(en))?.notice?.body??"",/wait at your stop/i);
  assert.equal((await studentTimeline(en))?.mode,"simulated");
  assert.equal((await studentTimeline(tenant)),null);
  assert.equal(await sweep(),1,"the missed second promise is still delivered once even after expiry");
  assert.deepEqual((await owner.query<{notice_sequence:number}>(
    "SELECT notice_sequence FROM transport_update_warning WHERE institution_id=$1 AND disruption_id=$2 ORDER BY notice_sequence",
    [f.institution,incident],
  )).rows.map(r=>r.notice_sequence),[1,2]);
  const resolve={operation:"publish-disruption",incident,expected:3,stage:"all_clear",clock:"actual",when:new Date(Date.now()-1000).toISOString(),action:"resume"};
  await changeDisruption(office,resolve);
  await assert.rejects(()=>changeDisruption(office,resolve));
  assert.equal((await riderDisruptions(en))[0].stage,"all_clear");
  assert.equal((await riderDisruptions(en))[0].stale,false);
  assert.equal((await riderDisruptions(kn))[0].stage,"all_clear");
  const event=(await officeDisruptions(office)).events[0];
  assert.equal(event.overdue,false);
  assert.equal(event.history.at(-1)?.receipts,2);
  assert.equal(await sweep(),0,"all-clear does not requeue the same missed promise");
});
