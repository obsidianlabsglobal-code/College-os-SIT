import "../scripts/environment";
import {test,after} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {db} from "../lib/db";
import {demoEmail,fixtures as f} from "../scripts/fixtures";
import type {Scope} from "../lib/scope";
import {assignCase,closeCase,confirmCase,openCase,startCase,cases} from "../lib/cases";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {changeMaintenance,maintenanceDesk} from "../lib/transport/maintenance";
import {changeTransportSafety,transportCrew,transportGuidance} from "../lib/transport/safety-office";
import {transportStoredGeometry} from "../lib/transport/route-geometry";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
after(async()=>{await Promise.all([owner.end(),db.end()]);});
async function actor(alias:string,role:Scope["role"],institution:string=f.institution):Promise<Scope>{
  const {rows:[u]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)]);
  return {account:u.id,role,institution};
}
const now=()=>new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});

// covers: TR-026
test("the office drafts, principal publishes, and only this college's authorized riders see approved emergency guidance",async()=>{
  const gate=await grantFakeTransportOffice(owner);
  const office:Scope={role:"transport",account:gate.account,institution:f.institution};
  const rider=await actor("student","student"), outsider=await actor("tenant","student",f.otherInstitution), principal=await actor("principal","principal");
  const copy="Fictional rehearsal: wait at the marked collection area and check with the transport team.";
  const body={operation:"propose-guidance",procedure:copy,channel:"transport_desk"};
  const created:string[]=[];
  try{
    await assert.rejects(changeTransportSafety(rider,body));
    const id=await changeTransportSafety(office,body);
    created.push(id);
    assert.ok((await transportGuidance(principal)).some(x=>x.id===id&&!x.approved));
    assert.equal((await transportGuidance(rider)).some(x=>x.id===id),false);
    await assert.rejects(changeTransportSafety(office,{operation:"approve-guidance",guidance:id}));
    await assert.rejects(changeTransportSafety({...principal,institution:f.otherInstitution},{operation:"approve-guidance",guidance:id}));
    await changeTransportSafety(principal,{operation:"approve-guidance",guidance:id});
    assert.equal((await transportGuidance(rider)).find(x=>x.id===id)?.procedure,copy);
    assert.equal((await transportGuidance(outsider)).some(x=>x.id===id),false);
    await assert.rejects(changeTransportSafety(principal,{operation:"approve-guidance",guidance:id}));
    const decline=await changeTransportSafety(office,{...body,procedure:"Fictional proposal awaiting review."});
    created.push(decline);
    await changeTransportSafety(principal,{operation:"decline-guidance",guidance:decline});
    assert.equal((await transportGuidance(rider)).some(x=>x.id===decline),false);
    assert.equal((await transportGuidance(principal)).some(x=>x.id===decline),false);
    const next=await changeTransportSafety(office,{...body,procedure:"Fictional revision: check in at the campus desk."});
    created.push(next);
    assert.equal((await transportGuidance(rider)).find(x=>x.id===id)?.approved,true);
    await changeTransportSafety(principal,{operation:"approve-guidance",guidance:next});
    assert.deepEqual((await transportGuidance(rider)).filter(x=>created.includes(x.id)).map(x=>x.id),[next]);
  }finally{
    await owner.query("DELETE FROM transport_emergency_guidance WHERE institution_id=$1 AND id=ANY($2::uuid[])",[f.institution,created]);
    await clearTransportFixture(owner,[],[],gate);
  }
});

// covers: TO-012
test("transport responder owns the action and only the original reporter verifies the resolved outcome",async()=>{
  const gate=await grantFakeTransportOffice(owner);
  const office:Scope={role:"transport",account:gate.account,institution:f.institution};
  const rider=await actor("student","student"), other=await actor("outsider","student"), tenant=await actor("tenant","student",f.otherInstitution);
  const id=await openCase(rider,{kind:"transport_incident",title:"Fictional safety rehearsal",body:"Check a report in the office queue."});
  try{
    await assert.rejects(confirmCase(rider,id));
    await assignCase(office,{case:id,assignee:office.account});
    await startCase(office,id);
    await closeCase(office,{case:id,outcome:"resolved",reason:"Fictional responder checked the stop and reported the outcome."});
    for(const wrong of [office,other,tenant])await assert.rejects(confirmCase(wrong,id));
    await confirmCase(rider,id);
    await assert.rejects(confirmCase(rider,id));
    assert.ok((await cases(office,"transport_incident")).find(x=>x.id===id)?.confirmed_at);
    assert.equal((await cases(other,"transport_incident")).some(x=>x.id===id),false);
  }finally{
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,id]);
    await clearTransportFixture(owner,[],[],gate);
  }
});

// covers: TR-009, TO-004, TO-013
test("stored stop order maps safely; dated crews are scoped; office cannot start a bus with an open fault",async()=>{
  const gate=await grantFakeTransportOffice(owner);
  const office:Scope={role:"transport",account:gate.account,institution:f.institution};
  const rider=await actor("student","student"), driver=await actor("outsider","driver"), tenant=await actor("tenant","student",f.otherInstitution);
  const inserted=await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver.account]);
  const code=`TERM-${randomUUID().slice(0,7)}`,bus=`Fictional safety bus ${code}`;
  let trip:string|undefined,vehicle:string|undefined;
  try{
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title:`Fictional route ${code}`,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:[
      {label:"Fictional Birch Gate",lat:12.2,lon:76.6,offset:0},
      {label:"Fictional Cedar Gate",lat:12.21,lon:76.63,offset:10},
      {label:"Fictional Campus Stop",lat:12.22,lon:76.64,offset:20},
    ]});
    const listed=(await transportCatalog(rider))?.routes.find(r=>r.id===route);
    assert.deepEqual(listed?.stops.map(s=>s.label),["Fictional Birch Gate","Fictional Cedar Gate","Fictional Campus Stop"]);
    assert.ok(listed?.stops.every(stop=>stop.lat===null&&stop.lon===null));
    const geometry=(await transportStoredGeometry(rider,[route])).get(route);
    assert.deepEqual(geometry?.ids,listed?.stops.map(stop=>stop.id));
    assert.equal(new Set(geometry?.points.map(point=>point.join(","))).size,3);
    assert.ok(geometry?.points.every(point=>point.every(Number.isFinite)));
    assert.doesNotMatch(JSON.stringify(geometry),/"lat"|"lon"/);
    assert.equal((await transportStoredGeometry(tenant,[route])).has(route),false);
    assert.equal((await transportCatalog(tenant))?.routes.some(r=>r.id===route)??false,false);
    vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title:bus,seats:20,capacity:20});
    const day=now(),weekday=new Date(day+"T00:00:00Z").getUTCDay()||7;
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday,departure:"07:10"});
    trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day,mode:"simulated"});
    const crew={operation:"save-crew",trip,driver:driver.account,conductor:office.account};
    await assert.rejects(changeTransportSafety(rider,crew));
    await assert.rejects(changeTransportSafety({...office,institution:f.otherInstitution},crew));
    await assert.rejects(changeTransportSafety(office,{...crew,conductor:driver.account}),/different people/);
    await assert.rejects(changeTransportSafety(office,{...crew,conductor:tenant.account}),/current transport/);
    await changeTransportSafety(office,crew);
    assert.equal((await transportCrew(office)).trips.find(t=>t.id===trip)?.conductor,office.account);
    assert.equal((await transportCrew(rider)).trips.length,0);
    const fault=await changeMaintenance(office,{operation:"maintenance-report",vehicle,summary:"Fictional brake inspection required"});
    assert.ok(fault);
    const start={operation:"start-trip",trip};
    await assert.rejects(changeTransportTrip(office,start),/open maintenance record/);
    await assert.rejects(changeMaintenance(rider,{operation:"maintenance-clear",maintenance:fault,day,note:"Not authorized."}));
    await assert.rejects(changeMaintenance(office,{operation:"maintenance-clear",maintenance:fault,day:"2099-01-01",note:"Not actual service."}));
    await changeMaintenance(office,{operation:"maintenance-clear",maintenance:fault,day,note:"Fictional mechanic inspected brakes."});
    assert.equal((await maintenanceDesk(office)).items.find(x=>x.id===fault)?.service,day);
    await changeTransportTrip(office,start);
    await assert.rejects(changeTransportSafety(office,crew));
    await changeTransportTrip(office,{operation:"complete-trip",trip});
  }finally{
    if(trip){
      await owner.query("DELETE FROM transport_trip_conductor WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    if(vehicle)await owner.query("DELETE FROM transport_maintenance WHERE institution_id=$1 AND vehicle_id=$2",[f.institution,vehicle]);
    if(inserted.rowCount)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,driver.account]);
    await clearTransportFixture(owner,[code],[bus],gate);
  }
});
