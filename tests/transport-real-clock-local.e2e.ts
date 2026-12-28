// covers: TR-017, TR-018, TO-011, TO-018
import "../scripts/environment";
import {expect,test,type Page} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";
import {changeTransportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {changeOccupancy} from "../lib/transport/occupancy";
import {publishFictionalTransportPosition} from "../lib/transport/telemetry";
import {changeDisruption,officeDisruptions} from "../lib/transport/disruptions";
import type {Scope} from "../lib/scope";
import { signOut } from "./sign-out";

async function visit(page:Page,alias:string,role:Scope["role"]){
  const account=page.getByRole("button", { name: "Your account" });
  if(await account.isVisible())await signOut(page);
  await page.goto("/login",{waitUntil:"networkidle"});
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(account).toBeVisible({timeout:25_000});
  await page.goto(`/transport?institution=${f.institution}&role=${role}`,{waitUntil:"networkidle"});
}

for(const width of [390,1366] as const)test(`combined rider rehearsal expires advice offline and refreshes on reconnect at ${width}px`,async({page})=>{
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST!=="1","Explicit fictional transport fixture.");
  test.setTimeout(150_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL}),gate=await grantFakeTransportOffice(owner);
  const office:Scope={account:gate.account,institution:f.institution,role:"transport"};
  const tag=randomUUID().slice(0,8),code=`EXPIRE-${tag}`,title=`Fictional expiry route ${tag}`,bus=`Fictional expiry bus ${tag}`;
  const day=new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});
  const weekday=new Date(day+"T00:00:00Z").getUTCDay()||7;
  let trip:string|undefined,incident:string|undefined,relatedCase:string|undefined;
  await page.setViewportSize({width,height:width===390?844:768});
  const address=Buffer.from(tag,"hex");
  await page.setExtraHTTPHeaders({"x-forwarded-for":`198.19.${address[0]}.${address[1]}`});
  try{
    const {rows:[rider]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:[
      {label:"Fictional Maple Stop",lat:12.21,lon:76.6,offset:0},
      {label:"Fictional Oak Stop",lat:12.22,lon:76.62,offset:8},
    ]});
    const {rows:[stop]}=await owner.query<{stop_id:string}>("SELECT stop_id FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 ORDER BY stop_order LIMIT 1",[f.institution,route]);
    await changeTransportCatalog({...office,account:rider.id,role:"student"},{operation:"student-choice",route,stop:stop.stop_id});
    const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title:bus,seats:24,capacity:28});
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday,departure:"07:30"});
    trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day,mode:"simulated"});
    await changeTransportTrip(office,{operation:"start-trip",trip});
    await changeOccupancy(office,{operation:"record-count",trip,count:10});
    const now=new Date();
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=$3 WHERE institution_id=$1 AND id=$2",[f.institution,trip,now]);
    await publishFictionalTransportPosition(office,{trip,fix:{lat:12.21,lon:76.6,observedAt:now.toISOString()}});

    await visit(page,"student","student");
    await changeOccupancy(office,{operation:"record-count",trip,count:10});
    const expiresAt=new Date(Date.now()+24_000);
    incident=await changeDisruption(office,{operation:"open-disruption",trip,kind:"heavy_traffic",stop:stop.stop_id,clock:"update",when:new Date(Date.now()+10_000).toISOString(),expiresAt:expiresAt.toISOString(),action:"wait_at_stop",noteEn:"Use this fictional travel instruction."});
    relatedCase=(await owner.query<{case_id:string}>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident])).rows[0].case_id;
    await page.reload({waitUntil:"networkidle"});
    const notices=page.getByRole("region",{name:"Bus notices",exact:true});
    await expect(notices.getByText(/Use this fictional travel instruction/)).toBeVisible();
    const capacity=page.getByLabel("Vehicle capacity");
    await expect(capacity).toContainText("Estimated spare seats: 14");
    await page.context().setOffline(true);
    console.log("OFFLINE",width);
    try{
      await expect(capacity).toContainText("Available seats are unknown.");
      await expect(page.getByLabel("Active bus trip").getByText("No live ETA")).toBeVisible();
      await new Promise(resolve=>setTimeout(resolve,Math.max(0,+expiresAt-Date.now())+1200));
      console.log("OFFLINE STATE",width,page.url(),await notices.count(),await notices.getByText(/Use this fictional travel instruction/).count());
      expect.soft(await notices.getByText(/Use this fictional travel instruction/).count(),"expired travel advice must not still look current offline").toBe(0);
      await expect.soft(notices.getByText(/This notice has expired/),"the open page must explain why the advice was retired").toBeVisible({timeout:2000});
    }catch(error){
      // Restore connectivity for teardown without hiding the failed offline assertion.
      await page.context().setOffline(false).catch(()=>{});
      throw error;
    }
    const [reconnect]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==="/api/transport/timeline"&&r.ok(),{timeout:15000}),
      page.context().setOffline(false),
    ]);
    expect(await reconnect.finished()).toBeNull();
    await expect(capacity).toContainText("Estimated spare seats: 14");
    expect.soft(await notices.getByText(/Use this fictional travel instruction/).count(),"reconnect must retire expired advice without reload").toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    const event=(await officeDisruptions(office)).events.find(x=>x.id===incident);
    expect(event).toMatchObject({state:"open",history:[expect.objectContaining({stage:"initial"})]});
    expect(Date.parse(event!.history[0].expiresAt!)).toBe(+expiresAt);
  }finally{
    if(trip&&!incident){
      const {rows:[saved]}=await owner.query<{id:string;case_id:string}>("SELECT id,case_id FROM transport_disruption WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      incident=saved?.id;relatedCase=saved?.case_id;
    }
    if(incident){
      for(const table of ["transport_update_warning","transport_disruption_receipt","transport_disruption_notice"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`,[f.institution,incident]);
      await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
    }
    if(relatedCase)await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,relatedCase]);
    if(trip){
      await owner.query("DELETE FROM transport_occupancy WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_position WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_pickup_alert WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    await clearTransportFixture(owner,[code],[bus],gate);
    await owner.end();
  }
});
