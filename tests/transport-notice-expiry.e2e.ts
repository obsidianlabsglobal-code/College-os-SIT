// covers: TR-018, TO-011
import "../scripts/environment";
import {expect,test,type Page} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";
import {changeTransportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import type {Scope} from "../lib/scope";
import { signOut } from "./sign-out";

async function visit(page:Page,alias:string,role:Scope["role"]){
  const account=page.getByRole("button", { name: "Your account" });
  if(await account.isVisible()){
    // Sign out is a server action that clears the cookie and redirects to /login.
    // A separate navigation here could race the cookie change and next sign-in.
    await Promise.all([page.waitForURL(url=>url.pathname==="/login"),signOut(page)]);
  }else{
    await page.goto("/login",{waitUntil:"networkidle"});
  }
  await expect(account).toHaveCount(0);
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in"}).click();
  await expect(account).toBeVisible({timeout:25_000});
  await page.goto(`/transport?institution=${f.institution}&role=${role}`,{waitUntil:"networkidle"});
}

const istInput=(ms:number)=>new Date(ms+330*60_000).toISOString().slice(0,16);
for(const width of [390,1366] as const)test(`posted travel advice expires and stays in office history at ${width}px`,async({page})=>{
  test.setTimeout(90_000);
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

    await visit(page,"replacement","transport");
    const panel=page.getByRole("region",{name:"Bus disruptions",exact:true});
    await panel.getByText(`${title} · Simulated · In progress`,{exact:true}).click();
    const form=panel.locator("details[open] > form").filter({has:page.getByRole("button",{name:"Publish disruption notice"})});
    await form.getByLabel("Closest confirmed stop").selectOption(stop.stop_id);
    await form.getByLabel("Date and time (IST)",{exact:true}).fill(istInput(Date.now()+5*60_000));
    await form.getByLabel("Notice expires at (IST, optional)",{exact:true}).fill(istInput(Date.now()+12*60_000));
    await form.getByLabel("Optional English message edit").fill("Use this fictional travel instruction.");
    await form.getByRole("button",{name:"Publish disruption notice"}).click();
    await form.getByRole("button",{name:"Confirm change"}).click();
    const ticket=panel.getByRole("region",{name:new RegExp(bus)});
    await expect(ticket.getByText(/Effective .+ Expires /)).toBeVisible();
    const {rows:[posted]}=await owner.query<{id:string;case_id:string}>("SELECT id,case_id FROM transport_disruption WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
    incident=posted.id;relatedCase=posted.case_id;

    await visit(page,"student","student");
    const notices=page.getByRole("region",{name:"Bus notices",exact:true});
    await expect(notices.getByText(/Use this fictional travel instruction/)).toBeVisible();
    // Move the whole validity window to the past rather than waiting or bypassing the DB constraint.
    await owner.query(`UPDATE transport_disruption_notice
      SET published_at=published_at-interval '15 minutes',update_by=update_by-interval '15 minutes',expires_at=expires_at-interval '15 minutes'
      WHERE institution_id=$1 AND disruption_id=$2`,[f.institution,incident]);
    await page.reload({waitUntil:"networkidle"});
    await expect(notices.getByText(/This notice has expired/)).toBeVisible();
    await expect(notices.getByText(/Use this fictional travel instruction/)).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await visit(page,"replacement","transport");
    await expect(ticket.getByText(/Effective .+ Expired /)).toBeVisible();
    await expect(ticket.getByText(/Awaiting resolution/)).toBeVisible();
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
      await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    await clearTransportFixture(owner,[code],[bus],gate);
    await owner.end();
  }
});
