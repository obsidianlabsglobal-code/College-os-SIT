// covers: ID-010, ID-014, TO-001, TO-002, TO-003, TO-004, TO-005, TO-006, TR-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { Scope } from "../lib/scope";
import { db } from "../lib/db";
import { fleetHeader, fleetImport, parseFleet } from "../lib/transport/fleet-import";
import { fleetGps } from "../lib/transport/gps-check";
import { searchableRoutes } from "../lib/transport/search";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

const tag=randomUUID().slice(0,7);
const names=Array.from({length:7},(_,i)=>({bus:`Fixture bus ${i+1} ${tag}`,code:`FL${i+1}-${tag}`}));
const csv=[fleetHeader,...names.flatMap(({bus,code},i)=>[0,1,2].map(j=>[bus,30,40,code,'"Fictional route, east"', 'inbound','2026-12-02',demoEmail("outsider"), `"Gate ""${j+1}"""`, 12.25+j*0.01,76.6,`${String(i+6).padStart(2,"0")}:${j}0`].join(",")))].join("\r\n");

test("fleet preview requires a valid single-day plan, consecutive times and no driver overlap",()=>{
  const plan=parseFleet(csv);
  assert.equal(plan.length,7);
  assert.equal(plan[0].name,"Fictional route, east");
  assert.equal(plan[0].stops[1].name,'Gate "2"');
  assert.throws(()=>parseFleet(csv.replace("12.25,","91.00,")),/coordinates/);
  assert.throws(()=>parseFleet(csv.replace("06:20","06:10")),/increasing/);
  assert.throws(()=>parseFleet(csv.replace("06:20","07:20")),/overlapping/);
});

test("seven-bus dry run saves nothing; signed confirm publishes stops and assigns each scheduled trip in one tenant",async()=>{
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const grant=await grantFakeTransportOffice(owner);
  const office:Scope={institution:f.institution,account:grant.account,role:"transport"};
  const person=async(alias:string)=>(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id;
  const driver=await person("outsider");
  const student:Scope={institution:f.institution,account:await person("student"),role:"student"};
  const wrong:Scope={institution:f.otherInstitution,account:await person("tenant"),role:"student"};
  const inserted=(await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver])).rowCount;
  try{
    await assert.rejects(()=>fleetImport(student,csv),/unavailable/);
    await assert.rejects(()=>fleetImport(office,csv.replaceAll(demoEmail("outsider"),demoEmail("tenant"))),/active driver/);
    const preview=await fleetImport(office,csv);
    assert.ok("token" in preview);
    assert.equal(preview.buses,7);
    assert.equal(preview.lines[0].stops[0].time,"06:00");
    assert.equal((await fleetGps(office)).filter(b=>b.bus.endsWith(tag)).length,0);
    await assert.rejects(()=>fleetImport(office,csv.replace("06:10","06:15"),preview.token),/changed/);
    const applied=await fleetImport(office,csv,preview.token);
    assert.deepEqual(applied,{buses:7,trips:7});
    await assert.rejects(()=>fleetImport(office,csv,preview.token),/already exists/);
    const proof=(await owner.query(`SELECT state,driver_id FROM transport_trip t JOIN transport_vehicle v
      ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      WHERE t.institution_id=$1 AND v.label=ANY($2::text[])`,[f.institution,names.map(n=>n.bus)])).rows;
    assert.equal(proof.length,7);
    assert.ok(proof.every(p=>p.state==="scheduled"&&p.driver_id===driver));
    const gps=(await fleetGps(office)).filter(b=>b.bus.endsWith(tag));
    assert.equal(gps.length,7);
    assert.ok(gps.every(b=>b.status==="no device"&&b.last_ping===null));
    assert.deepEqual(await fleetGps(student),[]);
    assert.doesNotMatch(JSON.stringify(await fleetGps({...office,institution:f.otherInstitution})),/Fixture bus/);
    const results=(await searchableRoutes(student)).filter(r=>r.code.endsWith(tag));
    assert.equal(results.length,7);
    assert.deepEqual(results[0].stops.map(s=>s.label), ['Gate "1"', 'Gate "2"', 'Gate "3"']);
    assert.ok(results.every(r=>r.stops.every(s=>Object.keys(s).sort().join(",")==="id,label" && /^[0-9a-f-]{36}$/.test(s.id))),
      "search exposes only names and the opaque anchor IDs");
    assert.doesNotMatch(JSON.stringify(results), /latitude|driver|12\.25|Fixture bus/i);
    assert.doesNotMatch(JSON.stringify(await searchableRoutes(wrong)),/Fictional route, east/);
    assert.deepEqual(await searchableRoutes({...student,role:"faculty"}),[]);
    const switched=(await owner.query<{id:string}>("UPDATE department SET active=false WHERE institution_id=$1 AND active RETURNING id",[f.institution])).rows;
    try{
      assert.deepEqual(await searchableRoutes(student),[]);
      assert.deepEqual(await searchableRoutes(office),[]);
    }finally{
      await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=ANY($2::uuid[])",[f.institution,switched.map(d=>d.id)]);
    }
  }finally{
    await owner.query(`DELETE FROM transport_trip t USING transport_vehicle v WHERE (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      AND t.institution_id=$1 AND v.label=ANY($2::text[])`,[f.institution,names.map(n=>n.bus)]);
    if(inserted)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,driver]);
    await clearTransportFixture(owner,names.map(n=>n.code),names.map(n=>n.bus),grant);
    await Promise.all([owner.end(),db.end()]);
  }
});
