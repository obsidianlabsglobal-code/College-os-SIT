// covers: TR-009, TR-026, TO-004, TO-012, TO-013
import "../scripts/environment";
import {expect,test,type Page} from "@playwright/test";
import {Pool} from "pg";
import {randomUUID} from "node:crypto";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import type {Scope} from "../lib/scope";
import {changeTransportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {changeMaintenance} from "../lib/transport/maintenance";
import {assignCase,closeCase,openCase} from "../lib/cases";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";
import { signOut } from "./sign-out";

async function visit(page:Page,alias:string,role:Scope["role"],path:string){
  const account=page.getByRole("button", { name: "Your account" });
  if(await account.isVisible()){
    // The sign-out action clears the session and redirects; don't navigate in parallel.
    await Promise.all([page.waitForURL(url=>url.pathname==="/login"),signOut(page)]);
  }else{
    await page.goto("/login",{waitUntil:"networkidle"});
  }
  await expect(account).toHaveCount(0);
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(account).toBeVisible();
  const join=path.includes("?")?"&":"?";
  await page.goto(`${path}${join}institution=${f.institution}&role=${role}`,{waitUntil:"networkidle"});
}
for(const width of [390,1366] as const)test(`approved procedures, dated crew, route map and reporter verification at ${width}px`,async({page},info)=>{
  test.setTimeout(90_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL}),gate=await grantFakeTransportOffice(owner);
  const office:Scope={institution:f.institution,account:gate.account,role:"transport"};
  const tag=randomUUID().slice(0,7),code=`SAFE-${tag}`,routeName=`Fictional safety route ${tag}`,bus=`Fictional safety bus ${tag}`,headline=`Fictional bus report ${tag}`;
  const procedure=`Fictional rehearsal ${tag}: use the campus collection area and speak to the transport desk.`;
  const day=new Date().toLocaleDateString("sv-SE",{timeZone:"Asia/Kolkata"});
  const weekday=new Date(day+"T00:00:00Z").getUTCDay()||7;
  let trip:string|undefined,createdCase:string|undefined,fault:string|undefined,addedDriver=false,driver:string|undefined;
  await page.setViewportSize({width,height:width===390?844:768});
  const address=Buffer.from(tag.padEnd(8,"0"),"hex");
  await page.setExtraHTTPHeaders({"x-forwarded-for":`198.19.${address[0]}.${address[1]}`});
  try{
    const people=(await owner.query<{id:string;email:string}>('SELECT id,email FROM "user" WHERE email=ANY($1)',[["outsider","student"].map(demoEmail)])).rows;
    driver=people.find(x=>x.email===demoEmail("outsider"))!.id;
    const student=people.find(x=>x.email===demoEmail("student"))!.id;
    addedDriver=Boolean((await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver])).rowCount);
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title:routeName,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:[
      {label:"Fictional Gate",lat:12.21,lon:76.60,offset:0},{label:"Fictional Hall",lat:12.22,lon:76.63,offset:9},
    ]});
    const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title:bus,seats:30,capacity:30});
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday,departure:"07:45"});
    trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day,mode:"simulated"});
    fault=await changeMaintenance(office,{operation:"maintenance-report",vehicle,summary:"Fictional brake fault"});
    createdCase=await openCase({institution:f.institution,account:student,role:"student"},
      {kind:"transport_incident",title:headline,body:"Review this fictional stop report."});
    await assignCase(office,{case:createdCase,assignee:office.account});
    await closeCase(office,{case:createdCase,outcome:"resolved",reason:"Fictional responder checked the stop."});

    await visit(page,"replacement","transport","/transport/safety");
    const crew=page.getByRole("article",{name:new RegExp(routeName)});
    await crew.getByLabel("Trip driver").selectOption(driver);
    await crew.getByLabel("Trip conductor").selectOption(office.account);
    await crew.getByRole("button",{name:"Save trip crew"}).click();
    await expect(crew.getByRole("status")).toHaveText("Trip crew saved.");
    await page.getByLabel("Emergency procedure").fill(procedure);
    await page.getByLabel("Help channel").selectOption("transport_desk");
    await page.getByRole("button",{name:"Send guidance for approval"}).click();
    await expect(page.getByRole("article",{name:"Guidance pending approval"})).toContainText(procedure);
    await page.goto(`/transport?institution=${f.institution}&role=transport`,{waitUntil:"networkidle"});
    const startForm=page.getByRole("listitem").filter({has:page.getByText(bus,{exact:false})})
      .filter({has:page.getByRole("button",{name:"Start trip",exact:true})});
    await startForm.getByRole("button",{name:"Start trip",exact:true}).click();
    await expect(startForm.getByText(/open maintenance record/i)).toBeVisible();

    await visit(page,"principal","principal","/transport/safety");
    await page.getByRole("button",{name:"Publish approved guidance"}).click();
    await page.getByRole("button",{name:"Confirm change"}).click();
    await expect(page.getByText(procedure,{exact:true})).toBeVisible();
    await expect(page.getByRole("article",{name:"Guidance pending approval"})).toHaveCount(0);
    await visit(page,"student","student","/transport/safety");
    await expect(page.getByRole("region",{name:"Emergency guidance"})).toContainText(procedure);
    await expect(page.getByRole("region",{name:"Dated trip crews"})).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await page.getByRole("region",{name:"Emergency guidance"}).screenshot({path:info.outputPath(`transport-guidance-${width}.png`)});
    await page.goto(`/transport?institution=${f.institution}&role=student`,{waitUntil:"networkidle"});
    const map=page.getByRole("region",{name:routeName,exact:true});
    await expect(map.getByText(/Published stop map/)).toBeVisible();
    const stops=map.getByRole("list",{name:"Ordered route stops"}).getByRole("listitem");
    await expect(stops).toHaveText(["Fictional Gate · +0 min from departure","Fictional Hall · +9 min from departure"]);
    await expect(map.locator("svg[aria-hidden=true] polyline")).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await map.screenshot({path:info.outputPath(`transport-route-map-${width}.png`)});
    await page.goto(`/cases?kind=transport_incident&institution=${f.institution}&role=student`,{waitUntil:"networkidle"});
    const report=page.getByRole("article",{name:headline});
    await report.getByRole("button",{name:"Verify this resolution"}).click();
    await expect(report.getByText(/verified by reporter/)).toBeVisible();
  }finally{
    await owner.query("DELETE FROM transport_emergency_guidance WHERE institution_id=$1 AND procedure=$2",[f.institution,procedure]);
    if(createdCase)await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,createdCase]);
    if(fault)await owner.query("DELETE FROM transport_maintenance WHERE institution_id=$1 AND id=$2",[f.institution,fault]);
    if(trip){
      await owner.query("DELETE FROM transport_trip_conductor WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    if(addedDriver)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,driver]);
    await clearTransportFixture(owner,[code],[bus],gate);
    await owner.end();
  }
});
