// covers: TR-009 (the rider can see their route schematic and ordered stops)
import "../scripts/environment";
import {test,expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {publishFictionalTransportPosition} from "../lib/transport/telemetry";
import {changeDisruption} from "../lib/transport/disruptions";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

test("My Bus shows on-time, delayed and breakdown states at phone and laptop widths",async({page},info)=>{
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST!=="1","Explicit fictional transport fixture.");
  test.setTimeout(120_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const grant=await grantFakeTransportOffice(owner);
  const office={institution:f.institution,account:grant.account,role:"transport"} as const;
  const code="INT-"+randomUUID().slice(0,8),title="Northfield Shuttle";
  let trip="",incident="";
  try {
    const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
    const student={institution:f.institution,account:row.id,role:"student"} as const;
    const points=[{label:"West Gate",lat:12.310,lon:76.600,offset:0},{label:"Fern Square",lat:12.316,lon:76.609,offset:5},{label:"Northfield Campus",lat:12.322,lon:76.612,offset:15}];
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:points});
    const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title:"Campus Bus 4",seats:36,capacity:40});
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday:3,departure:"07:20"});
    const stop=(await transportCatalog(student))!.routes.find(r=>r.id===route)!.stops[1];
    await changeTransportCatalog(student,{operation:"student-choice",route,stop:stop.id});
    trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day:"2026-12-02",mode:"simulated"});
    await changeTransportTrip(office,{operation:"start-trip",trip});
    await page.setExtraHTTPHeaders({"x-forwarded-for":"198.19.208.161"});
    await page.goto("/login");await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page.getByRole("button",{name:"Sign out"})).toBeVisible();
    const path=`/transport?institution=${f.institution}&role=student`;
    const start=new Date();
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=$3 WHERE institution_id=$1 AND id=$2",[f.institution,trip,start]);
    await publishFictionalTransportPosition(office,{trip,fix:{lat:points[0].lat,lon:points[0].lon,observedAt:start.toISOString()}});
    const bus=page.getByLabel("Active bus trip");
    const capture=async(key:string,label:string)=>{
      for (const width of [390,1366]) {
        await page.setViewportSize({width,height:width===390?844:768});
        await expect(bus.getByText(label,{exact:true})).toBeVisible();
        await expect(bus.getByRole("img",{name:/Bus before|Ordered route stops/})).toBeVisible();
        const map=(await bus.locator("svg[role=img]").boundingBox())!;
        const sheet=(await bus.getByRole("heading",{name:"Stop timeline"}).boundingBox())!;
        if(width===390) expect(map.height).toBe(340);
        else expect(sheet.x).toBeGreaterThan(map.x+map.width);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
        await bus.evaluate(el=>el.scrollIntoView({block:"start"}));
        await page.screenshot({path:info.outputPath(`my-bus-${key}-${width}.png`),scale:"css",caret:"initial",style:"nextjs-portal { visibility: hidden !important; }"});
      }
    };
    await page.goto(path);
    const bannerDismiss=page.getByRole("button",{name:"Not now",exact:true});
    if(await bannerDismiss.isVisible()) await bannerDismiss.click();
    await expect(page.getByText(code,{exact:false})).toHaveCount(0);
    await bus.getByRole("button",{name:"Stops"}).click();
    await expect(bus.getByRole("heading",{name:"Stop timeline"})).toBeFocused();
    await bus.getByRole("button",{name:"Map"}).click();
    await expect(bus.getByRole("heading",{name:"Route map"})).toBeFocused();
    await capture("on-time","On time");
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=$3 WHERE institution_id=$1 AND id=$2",[f.institution,trip,new Date(+start-4*60_000)]);
    await page.reload();
    await expect(bus.locator("s")).toContainText("IST");
    await capture("delayed","Delayed");
    incident=await changeDisruption(office,{operation:"open-disruption",trip,kind:"breakdown",stop:stop.id,clock:"update",when:new Date(Date.now()+10*60_000).toISOString(),action:"wait_at_stop"});
    await page.reload();
    await expect(bus.getByText("Waiting for an update")).toBeVisible();
    await expect(bus.getByLabel("Current disruption")).toContainText(/broken down|breakdown/i);
    await expect(bus.getByText(/Expected [0-9]/)).toHaveCount(0);
    await capture("breakdown","Breakdown");
  } finally {
    if(incident){
      const {rows:[r]}=await owner.query<{case_id:string}>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
      for (const table of ["transport_update_warning","transport_disruption_receipt","transport_disruption_notice"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`,[f.institution,incident]);
      await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,incident]);
      if(r) await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,r.case_id]);
    }
    if(trip){
      for(const table of ["transport_pickup_alert","transport_position","transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`,[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    await clearTransportFixture(owner,[code],["Campus Bus 4"],grant);
    await owner.end();
  }
});
