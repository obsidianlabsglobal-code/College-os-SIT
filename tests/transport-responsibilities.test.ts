// covers: AD-034 (office assigns route teachers and dated-trip drivers; denials and the pre-trip lock)
import "../scripts/environment";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {test} from "node:test";
import {Pool} from "pg";
import {db} from "../lib/db";
import {demoEmail,fixtures as f} from "../scripts/fixtures";
import {changeTransportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip,officeTripList} from "../lib/transport/trips";
import {assignRouteTeacher,routeTeacherAssignments} from "../lib/transport/sos";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

test("transport office assigns route teachers and dated-trip drivers within its own college",async()=>{
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const gate=await grantFakeTransportOffice(owner);
  const office={institution:f.institution,account:gate.account,role:"transport"} as const;
  const id=async(alias:string)=>(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id;
  const student={institution:f.institution,account:await id("student"),role:"student"} as const;
  const [first,second,teacher]=[await id("outsider"),await id("hod"),await id("faculty")];
  const added:string[]=[];
  for(const driver of [first,second])
    if((await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver])).rowCount)added.push(driver);
  const tag=randomUUID().slice(0,8),codes=[`AD-${tag}`],vehicles=[`Fictional duty bus ${tag}`],trips:string[]=[];
  try {
    const route=await changeTransportCatalog(office,{operation:"create-route",code:codes[0],title:`Fictional duty route ${tag}`,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:[
      {label:"Fictional gate",lat:12.31,lon:76.6,offset:0},{label:"Fictional campus",lat:12.32,lon:76.61,offset:10}]});
    const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title:vehicles[0],seats:30,capacity:34});
    const day=new Date(Date.now()+7*86400000),weekday=day.getUTCDay()||7;
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday,departure:"07:30"});
    const trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day:day.toISOString().slice(0,10),mode:"simulated"});
    trips.push(trip);
    const operator=async()=>(await officeTripList(office)).trips.find(t=>t.id===trip)?.operator;
    assert.equal(await operator(),null);

    // Route teacher: only the office, only a current teacher of this college, visible to the office alone.
    await assert.rejects(()=>assignRouteTeacher(student,{route,faculty:teacher}));
    await assert.rejects(()=>assignRouteTeacher({...office,institution:f.otherInstitution},{route,faculty:teacher}));
    await assert.rejects(()=>assignRouteTeacher(office,{route,faculty:first}),/not available/);
    await assignRouteTeacher(office,{route,faculty:teacher});
    assert.deepEqual((await routeTeacherAssignments(office)).filter(a=>a.route_id===route).map(a=>a.teacher),["Riya Rao"]);
    assert.deepEqual(await routeTeacherAssignments(student),[]);
    assert.deepEqual(await routeTeacherAssignments({...office,institution:f.otherInstitution}),[]);

    // Dated-trip operator: assign, change, and refuse anyone who is not a current driver here.
    await assert.rejects(()=>changeTransportTrip(student,{operation:"assign-driver",trip,driver:first}));
    await assert.rejects(()=>changeTransportTrip({...office,institution:f.otherInstitution},{operation:"assign-driver",trip,driver:first}));
    await assert.rejects(()=>changeTransportTrip(office,{operation:"assign-driver",trip,driver:teacher}),/unavailable/);
    await changeTransportTrip(office,{operation:"assign-driver",trip,driver:first});
    assert.equal(await operator(),"Neel Das");
    await changeTransportTrip(office,{operation:"assign-driver",trip,driver:second});
    assert.equal(await operator(),"Dev Iyer");
    const audits=await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='transport.trip_driver_assigned'",[f.institution,trip]);
    assert.equal(audits.rowCount,2);
    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,first]);
    await assert.rejects(()=>changeTransportTrip(office,{operation:"assign-driver",trip,driver:first}),/unavailable/);
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,first]);
    assert.equal(await operator(),"Dev Iyer");

    // Once the named driver begins the pre-trip check, and after the trip starts, the operator is fixed.
    await owner.query("INSERT INTO transport_driver_check(institution_id,trip_id,driver_id,results) VALUES($1,$2,$3,'{}')",[f.institution,trip,second]);
    await assert.rejects(()=>changeTransportTrip(office,{operation:"assign-driver",trip,driver:first}),/pre-trip check/);
    await changeTransportTrip(office,{operation:"start-trip",trip});
    await assert.rejects(()=>changeTransportTrip(office,{operation:"assign-driver",trip,driver:first}),/Only a scheduled trip/);
    assert.equal(await operator(),"Dev Iyer");
  } finally {
    try {
      for(const table of ["transport_driver_check","transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=ANY($2::uuid[])`,[f.institution,trips]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=ANY($2::uuid[])",[f.institution,trips]);
      await owner.query(`DELETE FROM transport_route_teacher WHERE institution_id=$1 AND route_id IN
        (SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($2))`,[f.institution,codes]);
      await clearTransportFixture(owner,codes,vehicles,gate);
      if(added.length)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2) AND role='driver'",[f.institution,added]);
    } finally {await Promise.all([owner.end(),db.end()]);}
  }
});
