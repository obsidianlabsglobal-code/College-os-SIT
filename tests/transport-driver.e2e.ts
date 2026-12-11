// covers: TO-004, TO-005, TO-006, TO-019, TO-020, AD-034, TR-008, TR-025, TR-026 (driver foundation)
import "../scripts/environment";
import {test,expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {demoEmail,fixtures as f} from "../scripts/fixtures";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";
import {changeTransportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip,officeTripList} from "../lib/transport/trips";
import {fictionalTransportRoutes} from "../lib/transport/demo-fixtures";
import {driverOfficeAction} from "../lib/transport/driver-office";
import {publishFictionalTransportPosition} from "../lib/transport/telemetry";
import {configureDriverPhone} from "../lib/transport/driver-phone";

test("NEXUS Driver binds to the assigned bus, replays a queued pre-trip check, and locks controls",async({page,context,request},info)=>{
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST!=="1","Explicit driver local test mode.");
  test.setTimeout(80_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const grant=await grantFakeTransportOffice(owner);
  const scope={institution:f.institution,account:grant.account,role:"transport"} as const;
  const driver=(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("outsider")])).rows[0].id;
  const driverAdded=(await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver])).rowCount;
  const sid=randomUUID().slice(0,8),code="DRV"+sid,title="Campus Bus 7";
  let trip="",vehicle="";
  try{
    const route=await changeTransportCatalog(scope,{operation:"create-route",code,title:"Northfield Morning Shuttle",direction:"inbound"});
    await changeTransportCatalog(scope,{operation:"publish-stops",route,expected:0,stops:fictionalTransportRoutes[0].stops});
    vehicle=await changeTransportCatalog(scope,{operation:"create-vehicle",title,seats:36,capacity:40});
    const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const weekday=new Date(day+"T00:00:00Z").getUTCDay()||7;
    const schedule=await changeTransportCatalog(scope,{operation:"create-schedule",route,vehicle,weekday,departure:"07:20"});
    trip=await changeTransportTrip(scope,{operation:"create-trip",schedule,day,mode:"simulated",driver});
    const enrollment=await configureDriverPhone(scope,{operation:"bind-driver-phone",vehicle,driver,primaryPin:"4973"});
    expect(enrollment).toBeTruthy();
    await driverOfficeAction(scope,{operation:"driver-send-message",trip,kind:"diversion",bodyEn:"Fictional stop change.",bodyKn:"ಕಲ್ಪಿತ ನಿಲ್ದಾಣ ಬದಲಾವಣೆ."});
    await page.addInitScript(()=>{
      Object.defineProperty(window,"speechSynthesis",{value:undefined,configurable:true});
      Object.defineProperty(window,"SpeechSynthesisUtterance",{value:undefined,configurable:true});
    });
    const manifest=await request.get("/driver/manifest.webmanifest");
    expect(manifest.ok()).toBeTruthy();
    expect(await manifest.json()).toMatchObject({name:"NEXUS Driver",start_url:"/driver",display:"standalone"});
    await page.setViewportSize({width:390,height:844});
    // The public install guide for the Android app: no sign-in, bilingual steps, and the APK link (the file is added later).
    await page.goto("/driver/get-app");
    await expect(page.getByRole("heading",{level:1})).toContainText("Driver app download and guide");
    await expect(page.getByRole("link",{name:/Download NEXUS Driver/})).toHaveAttribute("href","/downloads/nexus-driver.apk");
    await expect(page.getByRole("heading",{name:/If it stops sending/})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await page.goto("/driver");
    await expect(page.getByRole("main")).toHaveAttribute("lang","kn-IN");
    await page.getByRole("button",{name:"English"}).click();
    await page.getByLabel("Office enrollment code").fill(enrollment!);
    const enrollmentReply=page.waitForResponse(r=>r.url().endsWith("/api/transport/driver")&&r.request().method()==="POST",{timeout:8000});
    await page.getByRole("button",{name:"Bind phone"}).click();
    expect((await enrollmentReply).status()).toBe(200);
    await page.getByLabel("Four-digit PIN").fill("4973");
    await page.getByRole("button",{name:"Unlock"}).click();
    // A plain browser (no NEXUS Driver app): a small link to the app guide.
    await expect(page.getByRole("link",{name:/Get the NEXUS Driver app/})).toHaveAttribute("href","/driver/get-app");
    // The main screen: bus, route, one status line and one huge button. Before the check, the button opens the check.
    await expect(page.locator(".driver-bus")).toHaveText(/Campus Bus 7/);
    await expect(page.getByText("Location goes when the trip starts")).toBeVisible();
    await expect(page.getByRole("button",{name:"Start trip"})).toHaveCount(0);
    await expect(page.getByRole("heading",{name:"Pre-trip check"})).toHaveCount(0);
    await page.getByRole("button",{name:/Check the bus first/}).click();
    await expect(page.getByRole("heading",{name:"Pre-trip check"})).toBeVisible();
    await page.getByRole("button",{name:"ಕನ್ನಡ"}).click();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      await expect(page.getByRole("main")).toHaveAttribute("lang","kn-IN");
      const checks=page.locator(".driver-checklist");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      expect((await checks.getByRole("button").first().boundingBox())!.height).toBeGreaterThanOrEqual(64);
      await checks.evaluate(el=>el.scrollIntoView({block:"start"}));
      await page.screenshot({path:info.outputPath(`driver-pre-trip-kn-${width}.png`),scale:"css",caret:"initial",style:"nextjs-portal { visibility: hidden !important; }"});
    }
    await page.setViewportSize({width:390,height:844});
    await page.getByRole("button",{name:"English"}).click();
    for(const name of ["Tyres","Brakes","Lights","Horn","Wipers","First-aid box","Fire extinguisher","Fuel level","Phone charging"]){
      await page.getByRole("button",{name:name+": OK",exact:true}).click();
    }
    await context.setOffline(true);
    await page.getByRole("button",{name:"Send check"}).click();
    await expect(page.getByText("Waiting for connection. Not sent.")).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByRole("button",{name:"Start trip"})).toBeEnabled({timeout:16000});
    await expect(page.getByText("Check recorded",{exact:false})).toBeVisible();
    const preparing=(await officeTripList(scope)).trips.find(t=>t.id===trip);
    expect(preparing).toMatchObject({state:"scheduled",service_state:"preparing"});
    expect(preparing?.operator).toBeTruthy();
    expect((await owner.query("SELECT 1 FROM transport_driver_check WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip])).rowCount).toBe(1);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    expect((await page.getByRole("button",{name:"Start trip"}).boundingBox())!.height).toBeGreaterThanOrEqual(64);
    await page.screenshot({path:info.outputPath("driver-ready-390.png"),fullPage:true});
    await page.getByRole("button",{name:"Start trip"}).click();
    await expect(page.getByText("Controls locked.",{exact:false})).toBeVisible();
    await expect(page.getByRole("button",{name:"Hold 2 seconds to send SOS"})).toBeVisible();
    await expect(page.getByText("Simulation · no location sent")).toBeVisible();
    await expect(page.getByRole("heading",{name:/Report a problem/})).toHaveCount(0);
    // While the bus moves only Emergency (call the office) and SOS stay; the rest locks.
    for(const name of [/End trip/,/Reached:/,/^Report a problem$/,/^Today’s trips$/,/^More$/])
      await expect(page.getByRole("button",{name})).toBeDisabled();
    await page.getByRole("button",{name:/^Emergency$/}).click();
    await expect(page.getByRole("heading",{name:/Emergency/})).toBeVisible();
    await expect(page.getByText("The office number is not shown here.",{exact:false})).toBeVisible();
    await page.getByRole("button",{name:"Read aloud"}).click();
    await expect(page.getByText("Speech is unavailable.",{exact:false})).toBeVisible();
    await expect(page.getByRole("button",{name:"OK, understood"})).toHaveCount(0);
    await page.setViewportSize({width:1366,height:768});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(1366);
    await page.screenshot({path:info.outputPath("driver-locked-1366.png"),fullPage:true});
    const parked=fictionalTransportRoutes[0].stops[0];
    const now=Date.now();
    await owner.query("UPDATE transport_trip SET started_at=$3 WHERE institution_id=$1 AND id=$2",[f.institution,trip,new Date(now-8_000)]);
    for (const time of [now-4_500,now]) {
      await publishFictionalTransportPosition(scope,{trip,fix:{lat:parked.lat,lon:parked.lon,speedKmh:0,accuracy:8,observedAt:new Date(time).toISOString()}});
    }
    await expect(page.getByRole("button",{name:/^Report a problem$/})).toBeEnabled({timeout:15000});
    await expect(page.getByRole("button",{name:/Reached:/})).toBeEnabled();
    await page.getByRole("button",{name:/^Report a problem$/}).click();
    await expect(page.getByRole("heading",{name:/Report a problem/})).toBeVisible();
    for(const name of [/Late/,/Traffic/,/Breakdown/,/no one hurt/,/someone hurt/])
      await expect(page.locator(".driver-report").filter({hasText:name})).toBeEnabled();
    await page.getByRole("button",{name:/^Today’s trips$/}).click();
    await expect(page.locator(".driver-today li")).toHaveCount(1);
    await expect(page.locator(".driver-today time")).toHaveText(/^\d{1,2}:\d{2} (AM|PM)$/);
    await page.getByRole("button",{name:"ಕನ್ನಡ"}).click();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      await expect(page.getByRole("main")).toHaveAttribute("lang","kn-IN");
      await expect(page.locator(".driver-stops")).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.screenshot({path:info.outputPath(`driver-on-trip-${width}.png`),scale:"css",caret:"initial",style:"nextjs-portal { visibility: hidden !important; }"});
    }
    // Inside the NEXUS Driver Android app (its bridge is faked here): no browser banner, the app's low battery shows, and
    // today's trips are handed over for the app's reminders. A simulated trip is never sent from the phone.
    await page.addInitScript(()=>{
      const calls:string[]=[];
      (window as unknown as {driverAppCalls:string[]}).driverAppCalls=calls;
      Object.defineProperty(window,"NexusDriverApp",{configurable:true,value:{
        isApp:()=>true,startTracking:(id:string)=>calls.push("start:"+id),stopTracking:()=>calls.push("stop"),
        status:()=>JSON.stringify({sending:false,gps:true,permission:"foreground-only",lastSentAt:null,lastResult:null,batteryPct:15,
          charging:false,ignoringBatteryOptimisations:false,locationOn:true,running:false}),
        requestPermissions:()=>calls.push("permissions"),openBatterySettings:()=>calls.push("battery"),
        setReminders:(json:string)=>calls.push("reminders:"+json)}});
    });
    await page.setViewportSize({width:390,height:844});
    await page.reload();
    await expect(page.locator("[data-alert='battery']")).toContainText("Battery low (15%)");
    await expect(page.locator(".driver-get-app")).toHaveCount(0);
    await expect.poll(()=>page.evaluate(()=>(window as unknown as {driverAppCalls:string[]}).driverAppCalls.some(c=>c.startsWith("reminders:")))).toBe(true);
    expect(await page.evaluate(()=>(window as unknown as {driverAppCalls:string[]}).driverAppCalls.filter(c=>c.startsWith("start:")))).toEqual([]);
  }finally{
    await context.setOffline(false);
    if(trip){
      for(const table of ["transport_driver_command","transport_driver_check","transport_driver_message","transport_position","transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`,[f.institution,trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    if(vehicle)await owner.query("DELETE FROM transport_driver_phone WHERE institution_id=$1 AND vehicle_id=$2",[f.institution,vehicle]);
    if(driverAdded)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,driver]);
    await clearTransportFixture(owner,[code],[title],grant);
    await owner.end();
  }
});
