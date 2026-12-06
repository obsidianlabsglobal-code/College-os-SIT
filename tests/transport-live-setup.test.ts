// covers: TO-004, TO-005, TR-008 (live transport set-up: office staff and drivers, a week of trips, bus position from the driver phone)
import "../scripts/environment";
import {test,after} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {db} from "../lib/db";
import {demoEmail,fixtures as f} from "../scripts/fixtures";
import type {Scope} from "../lib/scope";
import {changeInstitution} from "../lib/institution";
import {changeTransportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip,officeTripList,studentActiveTrip} from "../lib/transport/trips";
import {fictionalTransportRoutes} from "../lib/transport/demo-fixtures";
import {configureDriverPhone,enrollDriverPhone,unlockDriverPhone} from "../lib/transport/driver-phone";
import {applyDriverCommand,checklist,driverToday} from "../lib/transport/driver-workspace";
import {acceptDriverPhonePosition} from "../lib/transport/telemetry";
import {riderDisruptions} from "../lib/transport/disruptions";
import {studentTimeline} from "../lib/transport/student-timeline";
import {transportCatalog} from "../lib/transport/catalog";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
let gate:Awaited<ReturnType<typeof grantFakeTransportOffice>>|undefined;
let restoreChoice=async()=>{};
const codes:string[]=[],titles:string[]=[],vehicles:string[]=[],people:string[]=[];
after(async()=>{
  try{
    const tenant=f.institution;
    await restoreChoice();
    const trips=(await owner.query<{id:string}>("SELECT id FROM transport_trip WHERE institution_id=$1 AND vehicle_id=ANY($2::uuid[])",[tenant,vehicles])).rows.map(r=>r.id);
    const incidents="SELECT id FROM transport_disruption WHERE institution_id=$1 AND trip_id=ANY($2::uuid[])";
    for(const table of ["transport_driver_report_photo","transport_update_warning","transport_disruption_receipt","transport_disruption_notice"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id IN (${incidents})`,[tenant,trips]).catch(()=>undefined);
    for(const table of ["transport_disruption","transport_driver_command","transport_driver_check","transport_driver_end_note","transport_driver_message","transport_latest_position","transport_position","transport_trip_rider","transport_pickup_alert","transport_speed_alert"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=ANY($2::uuid[])`,[tenant,trips]).catch(()=>undefined);
    await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=ANY($2::uuid[])",[tenant,trips]);
    if(people.length)await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=ANY($2::text[])",[tenant,people]);
    for(const table of ["transport_device","transport_driver_reminder","transport_driver_phone","transport_maintenance"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND vehicle_id=ANY($2::uuid[])`,[tenant,vehicles]);
    if(people.length){
      await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2::text[])",[tenant,people]);
    }
    if(gate)await clearTransportFixture(owner,codes,titles,gate);
  }finally{await Promise.all([db.end(),owner.end()]);}
});

test("the office adds transport staff and drivers, creates a week of live trips, and the driver phone reports the bus position",async()=>{
  const {rows:[{id:adminAccount}]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("admin")]);
  const admin:Scope={institution:f.institution,account:adminAccount,role:"admin"};
  const tag=randomUUID().slice(0,8);

  // An admin adds a bus driver without an email and a transport office person with one; others cannot.
  await changeInstitution(admin,{operation:"add-staff",name:"Fictional Driver "+tag,role:"driver",phone:"+91 90000 11111"});
  const {rows:[driverRow]}=await owner.query<{id:string;email:string}>(`SELECT u.id,u.email FROM "user" u JOIN membership m ON m.account_id=u.id
    WHERE m.institution_id=$1 AND m.role='driver' AND u.name=$2`,[f.institution,"Fictional Driver "+tag]);
  assert.ok(driverRow);people.push(driverRow.id);
  assert.match(driverRow.email,/^driver-[0-9a-f-]+@drivers\.nexus\.invalid$/);
  assert.equal((await owner.query<{phone:string}>("SELECT phone FROM person_detail WHERE institution_id=$1 AND account_id=$2",[f.institution,driverRow.id])).rows[0]?.phone,"+91 90000 11111");
  await assert.rejects(()=>changeInstitution(admin,{operation:"add-staff",name:"Fictional Office "+tag,role:"transport"}),/email/);
  const officeEmail=`office-${tag}@nexus.example.invalid`;
  await changeInstitution(admin,{operation:"add-staff",name:"Fictional Office "+tag,email:officeEmail,role:"transport"});
  const {rows:[officeRow]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[officeEmail]);
  people.push(officeRow.id);
  await assert.rejects(()=>changeInstitution(admin,{operation:"add-staff",name:"Fictional Office "+tag,email:officeEmail,role:"transport"}),/already has/);
  await assert.rejects(()=>changeInstitution({...admin,role:"faculty"},{operation:"add-staff",name:"Nobody "+tag,role:"driver"}));
  await assert.rejects(()=>changeInstitution({...admin,institution:f.otherInstitution},{operation:"add-staff",name:"Nobody "+tag,role:"driver"}));
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND action='institution.add-staff' AND actor_id=$2",[f.institution,adminAccount])).rowCount!>=2,true);

  gate=await grantFakeTransportOffice(owner);
  const office:Scope={institution:f.institution,account:gate.account,role:"transport"};
  const driver=driverRow.id;
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED="true";
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const weekday=new Date(today+"T00:00:00Z").getUTCDay()||7;
  const code="W"+tag,title="Fictional bus W"+tag;
  const route=await changeTransportCatalog(office,{operation:"create-route",code,title:"Fictional W"+tag,direction:"inbound"});codes.push(code);
  await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:fictionalTransportRoutes[0].stops});
  const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title,seats:36,capacity:40});vehicles.push(vehicle);titles.push(title);
  const tomorrow=weekday%7+1;
  await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday:tomorrow,departure:"07:20"});
  await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday:(weekday+2)%7+1,departure:"16:30"});

  // A week of trips takes the bus phone's main driver; repeating it adds nothing.
  const code6=await configureDriverPhone(office,{operation:"bind-driver-phone",vehicle,driver,primaryPin:"4826"});
  await assert.rejects(()=>changeTransportTrip({...office,role:"student"},{operation:"create-week-trips"}));
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED="false";
  await assert.rejects(()=>changeTransportTrip(office,{operation:"create-week-trips"}),/not been authorized/);
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED="true";
  await changeTransportTrip(office,{operation:"create-week-trips"});
  const week=(await owner.query<{service_on:string;driver_id:string;mode:string}>(`SELECT service_on::text,driver_id,mode FROM transport_trip
    WHERE institution_id=$1 AND vehicle_id=$2 ORDER BY service_on`,[f.institution,vehicle])).rows;
  assert.equal(week.length,2);
  assert.ok(week.every(t=>t.driver_id===driver&&t.mode==="live"));
  await changeTransportTrip(office,{operation:"create-week-trips"});
  assert.equal((await owner.query("SELECT 1 FROM transport_trip WHERE institution_id=$1 AND vehicle_id=$2",[f.institution,vehicle])).rowCount,2);

  // Today's live trip, run from the bus phone with browser location.
  const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday,departure:"23:59"});
  const trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day:today,mode:"live",driver});
  await owner.query("UPDATE transport_trip SET scheduled_departure_at=clock_timestamp()+interval '5 minutes' WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
  const {rows:[{id:studentAccount}]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
  const rider:Scope={institution:f.institution,account:studentAccount,role:"student"};
  const {rows:[savedChoice]}=await owner.query("SELECT route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2",[f.institution,studentAccount]);
  restoreChoice=async()=>{
    if(savedChoice)await owner.query("UPDATE transport_choice SET route_id=$3,stop_id=$4 WHERE institution_id=$1 AND student_id=$2",[f.institution,studentAccount,savedChoice.route_id,savedChoice.stop_id]);
    else await owner.query("DELETE FROM transport_choice WHERE institution_id=$1 AND student_id=$2",[f.institution,studentAccount]);
  };
  const pickup=(await transportCatalog(rider))!.routes.find(r=>r.id===route)!.stops[2];
  await changeTransportCatalog(rider,{operation:"student-choice",route,stop:pickup.id});
  const phone=(await enrollDriverPhone(code6))!;
  const session=(await unlockDriverPhone(phone,"4826"))!;
  const at=(seconds:number,lat=12.25,lon=76.62)=>({observedAt:new Date(Date.now()-seconds*1000).toISOString(),lat,lon,accuracy:8});
  assert.equal(await acceptDriverPhonePosition(phone,session,at(1)),"no-trip");
  assert.equal(await acceptDriverPhonePosition(phone,"A".repeat(43),at(1)),"unauthorized");
  await applyDriverCommand(phone,session,{id:randomUUID(),trip,operation:"check",results:Object.fromEntries(checklist.map(i=>[i,true]))});
  await applyDriverCommand(phone,session,{id:randomUUID(),trip,operation:"start"});
  await owner.query("UPDATE transport_trip SET started_at=clock_timestamp()-interval '60 seconds' WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED="false";
  assert.equal(await acceptDriverPhonePosition(phone,session,at(1)),"unauthorized");
  process.env.NEXUS_TRANSPORT_LIVE_ENABLED="true";
  assert.equal(await acceptDriverPhonePosition(phone,session,{...at(1),lat:91}),"invalid-time");
  // Moving: about 280 m in 20 s gives about 50 km/h, worked out on the server because the browser sent no speed.
  assert.equal(await acceptDriverPhonePosition(phone,session,at(30,12.2500,76.6200)),"accepted");
  assert.equal(await acceptDriverPhonePosition(phone,session,at(10,12.2525,76.6200)),"accepted");
  const moving=(await owner.query<{speed_kmh:number;device_id:string}>(`SELECT speed_kmh,device_id FROM transport_position
    WHERE institution_id=$1 AND trip_id=$2 ORDER BY observed_at DESC LIMIT 1`,[f.institution,trip])).rows[0];
  assert.ok(moving.speed_kmh>40&&moving.speed_kmh<60,`derived speed ${moving.speed_kmh}`);
  assert.ok(moving.device_id);
  assert.equal((await driverToday(phone,session))?.trip?.stopped,false);
  // A phone clock far off is timed on arrival instead of being dropped.
  assert.equal(await acceptDriverPhonePosition(phone,session,{...at(0,12.2525,76.6200),observedAt:new Date(Date.now()+3600_000).toISOString(),speedKmh:0}),"accepted");
  // Parked: two still fixes three seconds apart unlock the stopped-only controls.
  const pause=()=>new Promise(r=>setTimeout(r,3500));
  await pause();
  assert.equal(await acceptDriverPhonePosition(phone,session,{...at(0,12.2525,76.6200),speedKmh:0}),"accepted");
  await pause();
  assert.equal(await acceptDriverPhonePosition(phone,session,{...at(0,12.2525,76.6200),speedKmh:0}),"accepted");
  const parked=await driverToday(phone,session);
  assert.equal(parked?.trip?.stopped,true);
  assert.equal(parked?.trip?.gpsMissing,false);
  // The office saves the driver's number; the rider on this running trip and the office get it for the call button.
  await assert.rejects(()=>changeTransportTrip(office,{operation:"driver-phone",driver:studentAccount,phone:"9000022222"}));
  await assert.rejects(()=>changeTransportTrip(rider,{operation:"driver-phone",driver,phone:"9000022222"}));
  await assert.rejects(async()=>changeTransportTrip(office,{operation:"driver-phone",driver,phone:"call me"}));
  await changeTransportTrip(office,{operation:"driver-phone",driver,phone:"9000022222"});
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND action='transport.driver_phone_number_set' AND subject_id=$2",[f.institution,driver])).rowCount,1);
  const riding=await studentActiveTrip(rider);
  assert.equal(riding?.id,trip);
  assert.equal(riding?.driver_phone,"9000022222");
  assert.equal(riding?.driver,"Fictional Driver "+tag);
  assert.equal((await officeTripList(office)).trips.find(x=>x.id===trip)?.operator_phone,"9000022222");
  assert.equal((await officeTripList(rider)).trips.length,0);
  // The student sees the live bus, and a delay the parked driver reports reaches them.
  const seen=await studentTimeline(rider);
  assert.equal(seen?.trip,trip);
  assert.ok(seen?.position,"the rider sees the bus position");
  await applyDriverCommand(phone,session,{id:randomUUID(),trip,operation:"report",kind:"heavy_traffic",reason:"traffic"});
  assert.ok((await riderDisruptions(rider)).some(n=>/traffic/i.test(n.body)),"the rider receives the delay notice");
  // The bus is visible to the office, and only one internal binding exists for this phone.
  assert.equal((await owner.query("SELECT 1 FROM transport_device WHERE institution_id=$1 AND vehicle_id=$2 AND client_id LIKE 'nexus-driver-phone-%'",[f.institution,vehicle])).rowCount,1);
  // A fix the phone cached before the trip began is timed on arrival.
  await pause();
  assert.equal(await acceptDriverPhonePosition(phone,session,{...at(90,12.2525,76.6200),speedKmh:0}),"accepted");
  await applyDriverCommand(phone,session,{id:randomUUID(),trip,operation:"end"});
  assert.equal(await acceptDriverPhonePosition(phone,session,at(0)),"no-trip");
});
