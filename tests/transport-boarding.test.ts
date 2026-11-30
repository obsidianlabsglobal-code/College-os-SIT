// covers: TR-006, TO-009 (local service and QR credential lifecycle)
import "../scripts/environment";
import {after,before,test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {db} from "../lib/db";
import {fixtures as f,demoEmail} from "../scripts/fixtures";
import type {Scope} from "../lib/scope";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {boardBus,boardDisplay,issueBoardCredential,officeBoardingDevices,officeBoardingLog,revokeBoardDevice,riderBoardingHistory,screenCode} from "../lib/transport/boarding";
import {publishFictionalTransportPosition} from "../lib/transport/telemetry";
import {submitEtaFeedback,officeEtaFeedback} from "../lib/transport/feedback";
import { assignRouteTeacher,signalBusSos,busSosDesk } from "../lib/transport/sos";
import { changeBackupConsent,submitBackupFix } from "../lib/transport/rider-backup";
import { saveTransportPreferences } from "../lib/transport/pickup-alerts";
import { studentTimeline } from "../lib/transport/student-timeline";
import { recordStopEvent } from "../lib/transport/stop-events";
import { transportCommandCentre } from "../lib/transport/command-centre";
import { changeTransportOversight,transportOversight } from "../lib/transport/oversight";
import {fictionalTransportRoutes} from "../lib/transport/demo-fixtures";
import {clearTransportFixture,grantFakeTransportOffice,scheduledTransportTestPool} from "./transport-fixture";
const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
const worker=scheduledTransportTestPool();
const tag=randomUUID().slice(0,8),code="BOARD-"+tag,title="Fixture bus boarding "+tag;
let gate:Awaited<ReturnType<typeof grantFakeTransportOffice>>,office:Scope,student:Scope,unboarded:Scope,tenant:Scope,faculty:Scope,trip="",vehicle="",routeId="";
const env=["NEXUS_TRANSPORT_SIMULATION_ENABLED","NEXUS_TRANSPORT_BOARDING_SECRET","NEXUS_TRANSPORT_RIDER_BACKUP_ENABLED"] as const;
const savedEnv=env.map(k=>process.env[k]);
let savedPreference:{phone_alerts:boolean;arrival_reminders:boolean;notice_language:string}|undefined;
before(async()=>{
  gate=await grantFakeTransportOffice(owner);office={institution:f.institution,role:"transport",account:gate.account};
  const {rows}=await owner.query<{alias:string;id:string}>('SELECT split_part(email,\'@\',1) AS alias,id FROM "user" WHERE email=ANY($1)',[["student","outsider","tenant","faculty"].map(demoEmail)]);
  const ids=Object.fromEntries(rows.map(r=>[r.alias,r.id]));
  student={institution:f.institution,role:"student",account:ids.student};
  unboarded={...student,account:ids.outsider};
  tenant={...student,institution:f.otherInstitution,account:ids.tenant};
  faculty={institution:f.institution,role:"faculty",account:ids.faculty};
  const prefs=await owner.query<NonNullable<typeof savedPreference>>("SELECT phone_alerts,arrival_reminders,notice_language FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
  savedPreference=prefs.rows[0];
  process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED="true";
  process.env.NEXUS_TRANSPORT_BOARDING_SECRET="fictional-test-key-never-set-in-production";
});
after(async()=>{
  for(const [i,key] of env.entries()) {if(savedEnv[i]===undefined)delete process.env[key];else process.env[key]=savedEnv[i];}
  try{
    if(trip){
      const {rows:cases}=await owner.query<{case_id:string}>("DELETE FROM transport_sos WHERE institution_id=$1 AND trip_id=$2 RETURNING case_id",[f.institution,trip]);
      for(const e of cases) await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,e.case_id]);
      await owner.query("DELETE FROM push_message WHERE institution_id=$1 AND title='Bus SOS' AND body LIKE $2",[f.institution,"%"+title+"%"]);
    }
    if(routeId){
      await owner.query("DELETE FROM transport_route_teacher WHERE institution_id=$1 AND route_id=$2",[f.institution,routeId]);
      await owner.query("DELETE FROM transport_fee_status WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
    }
    if(trip)for(const table of ["transport_backup_fix","transport_backup_consent","transport_eta_feedback","transport_stop_event","transport_pickup_alert","transport_boarding","transport_position","transport_trip_rider"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`,[f.institution,trip]);
    if(trip)await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    if(vehicle)for(const table of ["transport_boarding_device","transport_sticker"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND vehicle_id=$2`,[f.institution,vehicle]);
    if(gate)await clearTransportFixture(owner,[code],[title],gate);
    if(student){
      if(savedPreference)await owner.query("UPDATE transport_rider_preference SET phone_alerts=$3,arrival_reminders=$4,notice_language=$5 WHERE institution_id=$1 AND student_id=$2",
        [f.institution,student.account,savedPreference.phone_alerts,savedPreference.arrival_reminders,savedPreference.notice_language]);
      else await owner.query("DELETE FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
    }
  }finally{await Promise.all([owner.end(),db.end(),worker.end()]);}
});
test("boarding screen, rotated sticker, own route/stop and daily log use the bus position only",async()=>{
  const route=await changeTransportCatalog(office,{operation:"create-route",code,title,direction:"inbound"});
  routeId=route;
  await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:fictionalTransportRoutes[0].stops});
  vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title,seats:36,capacity:40});
  const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday:3,departure:"07:20"});
  const [depot,stop]=(await transportCatalog(office))!.routes.find(r=>r.id===route)!.stops;
  await changeTransportCatalog(student,{operation:"student-choice",route,stop:stop.id});
  const screen=await issueBoardCredential(office,{vehicle,kind:"device",label:"Fictional mounted display"});
  const spare=await issueBoardCredential(office,{vehicle,kind:"device",label:"Fictional spare display"});
  const oldSticker=await issueBoardCredential(office,{vehicle,kind:"sticker"});
  const sticker=await issueBoardCredential(office,{vehicle,kind:"sticker"});
  const fake=(lat:number,lon:number)=>publishFictionalTransportPosition(office,{trip,fix:{lat,lon,observedAt:new Date().toISOString()}});
  assert.equal((await boardDisplay(screen))?.code,null);
  trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day:"2026-12-02",mode:"simulated"});
  await changeTransportTrip(office,{operation:"start-trip",trip});
  const {rows:[{started_at}]}=await owner.query<{started_at:Date}>(`UPDATE transport_trip
    SET started_at=clock_timestamp()-interval '5 minutes' WHERE institution_id=$1 AND id=$2 RETURNING started_at`,[f.institution,trip]);
  const qr=(await boardDisplay(screen))?.code;
  assert.ok(qr);
  assert.match(qr,/^s2\./);
  const spareQr=(await boardDisplay(spare))?.code;
  assert.ok(spareQr);
  assert.notEqual(spareQr,qr,"issuers on one bus mint distinct proofs");
  await assert.rejects(()=>boardBus(student,sticker)); // no bus position yet
  await saveTransportPreferences(student,{locale:"en",phoneAlerts:false,arrivalReminders:true});
  assert.equal(await fake(depot.lat!,depot.lon!),"accepted");
  assert.ok((await studentTimeline(student))?.alertedAt,"fresh bus approaching the saved stop has a durable in-app alert");
  await assert.rejects(()=>signalBusSos(unboarded,{trip,confirmed:true}));
  await assert.rejects(()=>signalBusSos(tenant,{trip,confirmed:true}));
  await assert.rejects(()=>boardBus(student,qr),/not confirmed near/);
  await owner.query("UPDATE transport_position SET observed_at=clock_timestamp()-interval '60 seconds' WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
  assert.equal(await fake(stop.lat!,stop.lon!),"accepted");
  await assert.rejects(()=>boardBus(student,oldSticker));
  await assert.rejects(()=>boardBus(unboarded,sticker));
  await assert.rejects(()=>boardBus(tenant,qr));
  await assert.rejects(()=>boardBus(student,qr.replace(trip,randomUUID())));
  // covers: TR-006, TO-009
  const device=(await officeBoardingDevices(office)).find(x=>x.label==="Fictional mounted display")!;
  await assert.rejects(()=>boardBus(student,screenCode(trip,device.id,started_at,Date.now()-90_000)),/unavailable/);
  await revokeBoardDevice(office,device.id);
  assert.equal(await boardDisplay(screen),null);
  await assert.rejects(()=>boardBus(student,qr));
  assert.ok((await boardDisplay(spare))?.code,"revoking one issuer does not disable the spare");
  assert.equal(await boardBus(student,sticker),trip);
  await assert.rejects(()=>boardBus(student,spareQr),/already boarded/,"the still-active spare passes verification but cannot duplicate boarding");
  assert.equal((await riderBoardingHistory(student))[0].stop,"Fern Square");
  assert.deepEqual(await riderBoardingHistory(unboarded),[]);
  const report=(await officeBoardingLog(office))[0];
  assert.equal(report.seats,36);
  assert.equal(report.manifest.filter(m=>m.boarded).length,1);
  await submitEtaFeedback(student,{trip,accurate:false,comment:"Fictional late pickup"});
  assert.match(JSON.stringify(await officeEtaFeedback(office)),/Fictional late pickup/);
  await assert.rejects(()=>submitEtaFeedback(unboarded,{trip,accurate:false}));
  await assert.rejects(()=>submitEtaFeedback(student,{trip,accurate:true}));
  await assignRouteTeacher(office,{route,faculty:faculty.account});
  // covers: TR-025 (one audit entry for the same SOS event)
  const sos=await signalBusSos(student,{trip,confirmed:true});
  assert.equal((await signalBusSos(student,{trip,confirmed:true})).id,sos.id);
  assert.equal((await busSosDesk(office)).find(x=>x.id===sos.id)?.repeats,2);
  assert.deepEqual((await owner.query(
    "SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action LIKE 'transport.sos_signal_%'",
    [f.institution,sos.id])).rows,[{action:"transport.sos_signal_recorded"}]);
  assert.ok((await busSosDesk(faculty)).some(x=>x.id===sos.id));
  assert.deepEqual(await busSosDesk(unboarded),[]);
  assert.equal((await owner.query("SELECT 1 FROM push_message WHERE institution_id=$1 AND title='Bus SOS' AND body LIKE $2",[f.institution,"%"+title+"%"])).rowCount,2);
  // covers: AD-034, TO-020 (route responsibility reassignment and current access)
  const backupFaculty={...faculty,account:office.account};
  assert.deepEqual(await busSosDesk(backupFaculty),[]);
  await assert.rejects(()=>assignRouteTeacher(student,{route,faculty:backupFaculty.account}));
  await assert.rejects(()=>assignRouteTeacher(office,{route,faculty:tenant.account}));
  await assert.rejects(()=>assignRouteTeacher({...office,institution:f.otherInstitution},{route,faculty:backupFaculty.account}));
  await assignRouteTeacher(office,{route,faculty:backupFaculty.account});
  assert.ok((await busSosDesk(backupFaculty)).some(x=>x.id===sos.id));
  assert.ok(!(await busSosDesk(faculty)).some(x=>x.id===sos.id));
  await changeTransportOversight(office,{operation:"fee-status",student:student.account,status:"due"});
  assert.equal((await transportOversight(office)).fees.find(f=>f.id===student.account)?.status,"due");
  assert.deepEqual((await transportOversight(student)).fees,[]);
  assert.deepEqual((await transportOversight(faculty)).fees,[]);
  await assert.rejects(()=>changeTransportOversight({...office,institution:f.otherInstitution},{operation:"fee-status",student:student.account,status:"paid"}));
  await assert.rejects(async()=>changeBackupConsent(student,{trip,enabled:true}));
  process.env.NEXUS_TRANSPORT_RIDER_BACKUP_ENABLED="true";
  const backup={trip,lat:stop.lat!,lon:stop.lon!,accuracy:12};
  await assert.rejects(()=>changeBackupConsent(unboarded,{trip,enabled:true}));
  // The service refuses writes while there is a valid main feed even for opted-in people.
  await changeBackupConsent(student,{trip,enabled:true});
  assert.equal(await submitBackupFix(student,backup),"bus-signal-available");
  await owner.query("UPDATE transport_position SET observed_at=observed_at-interval '2 minutes' WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
  assert.equal(await submitBackupFix(student,backup),"saved");
  // covers: TR-008, TR-010 (rider fallback provides an estimate without returning a phone position)
  const view=await studentTimeline(student);
  assert.ok(view?.usedBackup);
  assert.equal(view.position,null);
  assert.equal(view.next,null);
  assert.equal(view.observedAt,null);
  assert.ok(view.timeline.every(stop=>stop.expected===null&&stop.delay===null));
  // covers: TO-005 (worker enforces the same 30-second freshness cutoff as the reader)
  await worker.query("SELECT * FROM public.transport_scheduled_maintenance()");
  assert.equal((await owner.query(
    "SELECT 1 FROM transport_backup_fix WHERE institution_id=$1 AND trip_id=$2",
    [f.institution,trip])).rowCount,1);
  await owner.query("UPDATE transport_backup_fix SET sampled_at=statement_timestamp()-interval '1 minute' WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
  await worker.query("SELECT * FROM public.transport_scheduled_maintenance()");
  assert.equal((await owner.query(
    "SELECT 1 FROM transport_backup_fix WHERE institution_id=$1 AND trip_id=$2",
    [f.institution,trip])).rowCount,0);
  assert.equal((await studentTimeline(student))?.usedBackup,false);
  // covers: TO-014 (prospective stop forecast compared with separately recorded arrival)
  const beforeMeasure=(await transportCommandCentre(office))!.counts.find(x=>x.mode==="simulated")!.forecast_samples;
  await recordStopEvent(office,{trip,stop:stop.id,kind:"arrival"});
  const measured=(await transportCommandCentre(office))!.counts.find(x=>x.mode==="simulated")!;
  assert.equal(measured.forecast_samples,beforeMeasure+1);
  assert.ok(measured.forecast_mean_error_seconds!==null&&measured.forecast_mean_error_seconds>0);
  assert.equal((await transportCommandCentre(office))!.counts.find(x=>x.mode==="live")!.forecast_samples,0);
  assert.equal(await transportCommandCentre({...office,institution:f.otherInstitution}),null);
  assert.equal(await transportCommandCentre(student),null);
  await changeTransportTrip(office,{operation:"complete-trip",trip});
  assert.equal((await owner.query("SELECT 1 FROM transport_backup_fix WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip])).rowCount,0);
  await assert.rejects(()=>submitBackupFix(student,backup));
  await assert.rejects(()=>signalBusSos(student,{trip,confirmed:true}));
  await assert.rejects(()=>boardBus(student,sticker));
});
