// covers: TR-002, TR-004, TR-005, TR-007, TR-009, TR-012, TR-013, TR-014, TR-015, TR-016, TR-017, TR-019, TR-022, TR-023, TR-024, SL-006, TO-007, TO-008, TO-010, TO-014, TO-016, TO-017, TO-018, TO-019, LE-016 (scoped My Bus workspace)
import "../scripts/environment";
import {test,expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip,officeTripList} from "../lib/transport/trips";
import {publishFictionalTransportPosition} from "../lib/transport/telemetry";
import {recordStopEvent,officeStopEvents} from "../lib/transport/stop-events";
import {upcomingRiderTrips} from "../lib/transport/rider-schedule";
import {studentTimeline} from "../lib/transport/student-timeline";
import {changeTransportPass,officeTransportPasses,riderTransportPass} from "../lib/transport/passes";
import {changeOccupancy,officeOccupancy} from "../lib/transport/occupancy";
import {transportCommandCentre} from "../lib/transport/command-centre";
import {changeLostItem,transportLostItems} from "../lib/transport/lost-items";
import {recordPickupAlerts,riderTransportPreferences,saveTransportPreferences} from "../lib/transport/pickup-alerts";
import {transaction} from "../lib/db";
import {linkReplacement,riderReplacements} from "../lib/transport/incident-responses";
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
  let trip="",incident="",cancellation="",delay="",alternateTrip="",studentAccount="";
  let savedPreference:{phone_alerts:boolean;arrival_reminders:boolean;notice_language:string}|undefined;
  try {
    const {rows:[row]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("student")]);
    const student={institution:f.institution,account:row.id,role:"student"} as const;
    studentAccount=student.account;
    const saved=await owner.query<NonNullable<typeof savedPreference>>("SELECT phone_alerts,arrival_reminders,notice_language FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2",[f.institution,studentAccount]);
    savedPreference=saved.rows[0];
    await saveTransportPreferences(student,{locale:"en",phoneAlerts:false,arrivalReminders:false});
    const points=[{label:"West Gate",lat:12.310,lon:76.600,offset:0},{label:"Fern Square",lat:12.316,lon:76.609,offset:5},{label:"Northfield Campus",lat:12.322,lon:76.612,offset:15}];
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:points});
    const vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title:"Campus Bus 4",seats:36,capacity:40});
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday:3,departure:"07:20"});
    const stop=(await transportCatalog(student))!.routes.find(r=>r.id===route)!.stops[1];
    await changeTransportCatalog(student,{operation:"student-choice",route,stop:stop.id});
    const today=new Date(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",dateStyle:"short"}).format(new Date())+"T00:00:00Z");
    today.setUTCDate(today.getUTCDate()+(3+7-today.getUTCDay())%7);
    const day=today.toISOString().slice(0,10),dayLabel=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Kolkata",dateStyle:"long"}).format(today);
    trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day,mode:"simulated"});
    await page.setExtraHTTPHeaders({"x-forwarded-for":"198.19.208.161"});
    await page.goto("/login",{waitUntil:"networkidle"});await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible({timeout:25_000});
    const path=`/transport?institution=${f.institution}&role=student`;
    await page.goto(path);
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      const scheduled=page.getByLabel("Upcoming dated trips");
      await expect(scheduled).toContainText(dayLabel);
      await expect(scheduled).toContainText("Fern Square at 7:25 AM · Campus arrival: Northfield Campus at 7:35 AM");
    }
    // covers: TR-022
    const inApp=page.getByRole("checkbox",{name:"Show a pickup reminder in My Bus"});
    const phone=page.getByRole("checkbox",{name:"Also request phone alerts when available"});
    await expect(inApp).not.toBeChecked();
    await inApp.check();
    await phone.uncheck();
    await page.getByRole("button",{name:"Save bus alert preferences"}).click();
    await expect.poll(async()=> (await riderTransportPreferences(student))?.arrival_reminders).toBe(true);
    await page.reload();
    await expect(inApp).toBeChecked();
    await expect(phone).not.toBeChecked();
    const dateFromIndia=(delta:number)=>{
      const date=new Date(new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",dateStyle:"short"}).format(new Date())+"T00:00:00Z");
      date.setUTCDate(date.getUTCDate()+delta);
      return date.toISOString().slice(0,10);
    };
    const issue={operation:"issue-pass",student:student.account,from:dateFromIndia(-1),to:dateFromIndia(4)};
    await expect(changeTransportPass(student,issue)).rejects.toThrow();
    await expect(changeTransportPass({...office,institution:f.otherInstitution},issue)).rejects.toThrow();
    await expect(changeTransportPass(office,{...issue,from:issue.to,to:issue.from})).rejects.toThrow();
    const pass=await changeTransportPass(office,issue);
    await expect(changeTransportPass(office,issue)).rejects.toThrow("previous pass");
    await expect(riderTransportPass({...student,institution:f.otherInstitution})).resolves.toBeNull();
    await expect(officeTransportPasses(student)).resolves.toEqual({eligible:[],passes:[]});
    await page.reload();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      await expect(page.getByLabel("Your transport pass")).toContainText("Valid · Northfield Shuttle");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    }
    await changeTransportPass(office,{operation:"revoke-pass",pass});
    await page.reload();
    await expect(page.getByLabel("Your transport pass")).toContainText("Revoked");
    const expired=await changeTransportPass(office,{...issue,from:dateFromIndia(-3),to:dateFromIndia(-1)});
    expect((await riderTransportPass(student))?.status).toBe("expired");
    await changeTransportPass(office,{operation:"revoke-pass",pass:expired});
    await expect(upcomingRiderTrips({...student,institution:f.otherInstitution})).resolves.toEqual([]);
    await changeTransportTrip(office,{operation:"start-trip",trip});
    const start=new Date();
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=$3 WHERE institution_id=$1 AND id=$2",[f.institution,trip,start]);
    await publishFictionalTransportPosition(office,{trip,fix:{lat:points[0].lat,lon:points[0].lon,observedAt:start.toISOString()}});
    expect((await studentTimeline(student))?.alertedAt).toBeTruthy();
    const currentFix={lat:points[0].lat,lon:points[0].lon,observedAt:start.toISOString()};
    await expect(transaction(c=>recordPickupAlerts(c,f.institution,trip,currentFix,start))).resolves.toEqual([]);
    const receipts=await owner.query("SELECT 1 FROM transport_pickup_alert WHERE institution_id=$1 AND trip_id=$2 AND student_id=$3",[f.institution,trip,student.account]);
    expect(receipts.rowCount).toBe(1);
    const bus=page.getByLabel("Active bus trip");
    const unrelated=await changeTransportCatalog(office,{operation:"create-vehicle",title:"Campus Bus 90",seats:12,capacity:16});
    expect(unrelated).not.toBe(vehicle);
    const capture=async(key:string,label:string)=>{
      for (const width of [390,1366]) {
        await page.setViewportSize({width,height:width===390?844:768});
        await expect(bus.getByText(label,{exact:true})).toBeVisible();
        await expect(bus.getByRole("heading",{name:"Route map"})).toContainText("Campus Bus 4 · Northfield Shuttle");
        await expect(bus.getByText("Service date:")).toContainText(dayLabel);
        const campus=bus.getByLabel("Final stop arrival");
        await expect(campus).toContainText("Campus arrival · Northfield Campus");
        await expect(campus).toContainText(key==="breakdown"?"no current estimate":"may change with traffic");
        const capacity=bus.getByLabel("Vehicle capacity");
        await expect(capacity).toContainText("36 seats. 40 riders permitted.");
        await expect(capacity).toContainText("Available seats are unknown.");
        if(key!=="breakdown") await expect(bus.getByRole("listitem").filter({hasText:"Fern Square"})).toContainText("estimated");
        await expect(bus.getByRole("img",{name:/Bus before|Ordered route stops/})).toBeVisible();
        const map=(await bus.locator("svg[role=img]").boundingBox())!;
        const sheet=(await bus.getByRole("heading",{name:"Stop timeline"}).boundingBox())!;
        if(width===390) expect(map.height).toBeCloseTo(340,1);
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
    await expect(bus.getByText("Campus Bus 90",{exact:false})).toHaveCount(0);
    // The dev server can paint before hydration attaches the click handler; retry the click until it moves focus.
    await expect(async()=>{ await bus.getByRole("button",{name:"Stops"}).click(); await expect(bus.getByRole("heading",{name:"Stop timeline"})).toBeFocused({timeout:1000}); }).toPass({timeout:15000});
    await bus.getByRole("button",{name:"Map"}).click();
    await expect(bus.getByRole("heading",{name:"Route map"})).toBeFocused();
    await capture("on-time","On time");
    await expect(bus.getByText(/Pickup reminder recorded in My Bus/)).toBeVisible();
    await saveTransportPreferences(student,{locale:"en",phoneAlerts:false,arrivalReminders:false});
    await page.reload();
    await expect(bus.getByText(/Pickup reminder recorded in My Bus/)).toHaveCount(0);
    // Initial labels render on the server; prove the reloaded client's click handlers are active before polling.
    // The dev server can paint before hydration attaches the click handler; retry the click until it moves focus.
    await expect(async()=>{ await bus.getByRole("button",{name:"Stops"}).click(); await expect(bus.getByRole("heading",{name:"Stop timeline"})).toBeFocused({timeout:1000}); }).toPass({timeout:15000});
    const pollPattern="**/api/transport/timeline?*";
    const visibilityPoll=()=>Promise.all([
      page.waitForRequest(req=>new URL(req.url()).pathname==="/api/transport/timeline"),
      page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange"))),
    ]);
    for(const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      // covers: TO-018 · failed polling, stale ETA and a real browser reconnect.
      const blocked=page.waitForEvent("requestfailed",req=>new URL(req.url()).pathname==="/api/transport/timeline");
      await page.route(pollPattern,r=>r.abort());
      try {
        await Promise.all([visibilityPoll(),blocked]);
        await expect(bus.getByText("No connection")).toBeVisible();
        await expect(bus.getByText("No live ETA")).toBeVisible();
      } finally { await page.unroute(pollPattern); }
      // The failed poll backed off for 30 seconds. A short wait proves reconnect did
      // not depend on either a tab switch or the backoff elapsing.
      const context=page.context();
      await context.setOffline(true);
      try {
        await expect.poll(()=>page.evaluate(()=>navigator.onLine)).toBe(false);
      } finally {
        await Promise.all([
          page.waitForRequest(req=>new URL(req.url()).pathname==="/api/transport/timeline",{timeout:5000}),
          context.setOffline(false),
        ]);
      }
      await expect(bus.getByText("Simulated signal")).toBeVisible();
    }
    const apiRoute="/api/transport/timeline?institution=";
    const liveReply=await page.request.get(apiRoute+f.institution);
    expect(liveReply.headers()["cache-control"]).toContain("private, no-store");
    expect(await liveReply.json()).toMatchObject({mode:"simulated",vehicle:"Campus Bus 4"});
    const tenantDenied=await page.request.get(apiRoute+f.otherInstitution);
    expect(tenantDenied.status()).toBe(404);
    await owner.query("UPDATE transport_position SET latitude=$3,longitude=$4 WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip,12.313,76.6045]);
    await page.reload();
    await expect(bus.getByRole("listitem").filter({hasText:"West Gate"})).toContainText("Passed");
    await expect(bus.getByRole("listitem").filter({hasText:"West Gate"})).not.toContainText("estimated");
    await owner.query("UPDATE transport_position SET latitude=$3,longitude=$4 WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip,points[0].lat,points[0].lon]);
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=$3 WHERE institution_id=$1 AND id=$2",[f.institution,trip,new Date(+start-4*60_000)]);
    await page.reload();
    await expect(bus.locator("s")).toContainText(/\d:\d\d [AP]M/);
    await capture("delayed","Delayed");
    delay=await changeDisruption(office,{operation:"open-disruption",trip,kind:"heavy_traffic",stop:stop.id,clock:"update",when:new Date(Date.now()+10*60_000).toISOString(),action:"wait_at_stop"});
    expect((await officeTripList(office)).trips.find(t=>t.id===trip)).toMatchObject({state:"active",service_state:"delayed"});
    await changeDisruption(office,{operation:"publish-disruption",incident:delay,expected:1,stage:"all_clear",clock:"actual",when:new Date().toISOString(),action:"resume"});
    expect((await officeTripList(office)).trips.find(t=>t.id===trip)).toMatchObject({state:"active",service_state:"active"});
    incident=await changeDisruption(office,{operation:"open-disruption",trip,kind:"breakdown",stop:stop.id,clock:"update",when:new Date(Date.now()+10*60_000).toISOString(),action:"wait_at_stop"});
    await page.reload();
    await expect(bus.getByText("Waiting for an update")).toBeVisible();
    await expect(bus.getByLabel("Current disruption")).toContainText(/broken down|breakdown/i);
    await expect(bus.getByText(/Expected [0-9]/)).toHaveCount(0);
    await capture("breakdown","Breakdown");
    expect((await officeTripList(office)).trips.find(t=>t.id===trip)).toMatchObject({state:"active",service_state:"paused"});
    await expect(transaction(c=>recordPickupAlerts(c,f.institution,trip,currentFix,start))).resolves.toEqual([]);
    const alternateRoute=await changeTransportCatalog(office,{operation:"create-route",code:code+"-backup",title:"Northfield Relief",direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route:alternateRoute,expected:0,stops:points});
    const reliefBus=await changeTransportCatalog(office,{operation:"create-vehicle",title:"Campus Relief Bus",seats:1,capacity:2});
    const alternateSchedule=await changeTransportCatalog(office,{operation:"create-schedule",route:alternateRoute,vehicle:reliefBus,weekday:3,departure:"07:40"});
    alternateTrip=await changeTransportTrip(office,{operation:"create-trip",schedule:alternateSchedule,day,mode:"simulated"});
    await changeTransportTrip(office,{operation:"start-trip",trip:alternateTrip});
    const alternateStops=(await transportCatalog(office))!.routes.find(r=>r.id===alternateRoute)!.stops;
    const alternateStop=alternateStops[0].id;
    const confirmedRelief={incident,trip:alternateTrip,stop:alternateStop,officeConfirmed:true};
    await expect(Promise.resolve().then(()=>linkReplacement(office,{...confirmedRelief,officeConfirmed:false}))).rejects.toThrow();
    await expect(linkReplacement({...office,institution:f.otherInstitution},confirmedRelief)).rejects.toThrow();
    await changeOccupancy(office,{operation:"record-count",trip:alternateTrip,count:1});
    await expect(linkReplacement(office,confirmedRelief)).rejects.toThrow(/seating/);
    await changeOccupancy(office,{operation:"record-count",trip:alternateTrip,count:0});
    await linkReplacement(office,confirmedRelief);
    await expect(riderReplacements(student)).resolves.toEqual([]);
    await changeDisruption(office,{operation:"publish-disruption",incident,expected:1,stage:"update",clock:"update",
      when:new Date(Date.now()+10*60_000).toISOString(),action:"replacement"});
    expect(await riderReplacements(student)).toEqual([expect.objectContaining({vehicle:"Campus Relief Bus",stop:"West Gate"})]);
    await expect(riderReplacements({...student,institution:f.otherInstitution})).resolves.toEqual([]);
    await page.reload();
    for(const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      await expect(bus).toContainText("Campus Relief Bus is coming for you");
    }
    // covers: TO-014
    await recordStopEvent(office,{trip:alternateTrip,stop:alternateStops.at(-1)!.id,kind:"arrival"});
    await changeTransportTrip(office,{operation:"complete-trip",trip:alternateTrip});
    await page.reload();
    await expect(bus.getByText("Waiting for an update")).toBeVisible();
    await expect(page.getByRole("region",{name:"Bus notices"})).toContainText("The replacement is no longer confirmed.");
    await expect(recordStopEvent(student,{trip,stop:stop.id,kind:"arrival"})).rejects.toThrow();
    await expect(recordStopEvent({...office,institution:f.otherInstitution},{trip,stop:stop.id,kind:"arrival"})).rejects.toThrow();
    await expect(recordStopEvent(office,{trip,stop:stop.id,kind:"departure"})).rejects.toThrow();
    await recordStopEvent(office,{trip,stop:stop.id,kind:"arrival"});
    const measured=(await transportCommandCentre(office))!.counts.find(c=>c.mode==="simulated")!;
    expect(measured.forecast_samples).toBe(1);
    expect(measured.forecast_mean_error_seconds).toBeGreaterThan(0);
    await expect(recordStopEvent(office,{trip,stop:stop.id,kind:"arrival"})).rejects.toThrow();
    await recordStopEvent(office,{trip,stop:stop.id,kind:"departure"});
    await expect(officeStopEvents(student)).resolves.toEqual([]);
    const confirmed=(await officeStopEvents(office)).find(t=>t.trip===trip)?.stops.find(s=>s.id===stop.id);
    expect(confirmed?.arrival).toBeTruthy();
    expect(confirmed?.departure).toBeTruthy();
    await page.reload();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      await expect(bus.getByRole("listitem").filter({hasText:"Fern Square"})).toContainText(/Departed.+transport staff/);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    }
    const count={operation:"record-count",trip,count:41};
    await expect(changeOccupancy(student,count)).rejects.toThrow();
    await expect(changeOccupancy({...office,institution:f.otherInstitution},count)).rejects.toThrow();
    const observation=await changeOccupancy(office,count);
    const first=(await officeOccupancy(office)).find(x=>x.id===trip)?.observation;
    expect(first).toMatchObject({id:observation,count:41,corrected:false});
    const correction={operation:"correct-count",trip,count:0,previous:observation,reason:"Fictional recount found an empty vehicle"};
    const corrected=await changeOccupancy(office,correction);
    await expect(changeOccupancy(office,correction)).rejects.toThrow(/newer count/);
    const officeTrip=(await officeOccupancy(office)).find(x=>x.id===trip);
    expect(officeTrip).toMatchObject({seats:36,capacity:40,observation:{id:corrected,count:0,at:first?.at,corrected:true}});
    const history=await owner.query("SELECT rider_count FROM transport_occupancy WHERE institution_id=$1 AND trip_id=$2 ORDER BY recorded_at",[f.institution,trip]);
    expect(history.rows.map(x=>x.rider_count)).toEqual([41,0]);
    await page.reload();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      await expect(bus.getByLabel("Vehicle capacity")).toContainText("0 riders in the last staff count");
      await expect(bus.getByLabel("Vehicle capacity")).toContainText("(corrected). Not a live count.");
      await expect(bus.getByLabel("Vehicle capacity")).not.toContainText(correction.reason);
    }
    // covers: TR-017: after all-clear, fresh staff counts allow an estimate; an expired count does not.
    await changeDisruption(office,{operation:"publish-disruption",incident,expected:2,stage:"all_clear",
      clock:"actual",when:new Date().toISOString(),action:"resume"});
    await page.clock.install();
    await page.reload();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      const seats=bus.getByLabel("Vehicle capacity");
      await expect(seats).toContainText("Estimated spare seats: 36");
      await seats.scrollIntoViewIfNeeded();
      await page.screenshot({path:info.outputPath(`my-bus-seat-estimate-${width}.png`),scale:"css",style:"nextjs-portal { visibility: hidden !important; }"});
    }
    // The browser stays online, but the poll never returns; the old estimate must still expire.
    await page.route("**/api/transport/timeline?*",()=>{});
    await page.clock.fastForward(121_000);
    await expect(bus.getByLabel("Vehicle capacity")).toContainText("Available seats are unknown.");
    await page.unroute("**/api/transport/timeline?*");
    await owner.query("UPDATE transport_occupancy SET observed_at=clock_timestamp()-interval '3 minutes' WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
    await page.reload();
    await expect(bus.getByLabel("Vehicle capacity")).toContainText("Available seats are unknown.");
    await expect(bus.getByLabel("Vehicle capacity")).not.toContainText("Estimated spare seats");
    const missing={operation:"report-lost-item",trip,category:"bag",details:"Fictional navy bag with a square badge"};
    const foundEntry={operation:"record-found-item",trip,category:"bag",details:"Private inventory reference tag F17"};
    await expect(changeLostItem(student,foundEntry)).rejects.toThrow();
    await expect(changeLostItem({...student,institution:f.otherInstitution},missing)).rejects.toThrow();
    const lost=await changeLostItem(student,missing),found=await changeLostItem(office,foundEntry);
    const unrelatedFound=await changeLostItem(office,{...foundEntry,category:"electronics",details:"Fictional tablet"});
    const returned={operation:"resolve-lost-item",lost,found};
    await expect(changeLostItem(office,{...returned,found:unrelatedFound})).rejects.toThrow();
    await expect(changeLostItem(student,returned)).rejects.toThrow();
    expect((await transportLostItems(student)).items).toEqual([expect.objectContaining({id:lost,kind:"lost",closed:false})]);
    expect((await transportLostItems(office)).items.map(x=>x.id)).toEqual(expect.arrayContaining([lost,found,unrelatedFound]));
    await changeLostItem(office,returned);
    await expect(changeLostItem(office,returned)).rejects.toThrow();
    await page.reload();
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:width===390?844:768});
      const myReports=page.getByLabel("Bus lost and found");
      await expect(myReports).toContainText("Bag · Returned");
      await expect(myReports).not.toContainText(foundEntry.details);
      await expect(myReports).not.toContainText("Fictional tablet");
    }
    const {rows:[principalRow]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("principal")]);
    const principal={institution:f.institution,account:principalRow.id,role:"principal"} as const;
    await expect(transportCommandCentre(student)).resolves.toBeNull();
    await expect(transportCommandCentre({...principal,institution:f.otherInstitution})).resolves.toBeNull();
    await expect(transportCommandCentre({...student,role:"principal"})).resolves.toBeNull();
    const summary=await transportCommandCentre(principal);
    expect(summary?.buses).toEqual([]);
    expect(summary?.counts.find(x=>x.mode==="simulated")?.active).toBeGreaterThanOrEqual(1);
    const activeBus=(await transportCommandCentre(office))?.buses.find(x=>x.vehicle==="Campus Bus 4");
    expect(activeBus).toMatchObject({mode:"simulated",vehicle:"Campus Bus 4",signal:"receiving"});
    await owner.query("UPDATE transport_position SET observed_at=clock_timestamp()-interval '2 minutes' WHERE institution_id=$1 AND trip_id=$2",[f.institution,trip]);
    const staleBus=(await transportCommandCentre(office))?.buses.find(x=>x.vehicle==="Campus Bus 4");
    expect(staleBus?.signal).toBe("stale");
    const cancel={operation:"open-disruption",trip,stop:stop.id,kind:"trip_cancelled",clock:"update",when:new Date(Date.now()+6*60_000).toISOString(),action:"await_staff"};
    await expect(changeDisruption({...office,institution:f.otherInstitution},cancel)).rejects.toThrow();
    await expect(changeDisruption(student,cancel)).rejects.toThrow();
    cancellation=await changeDisruption(office,cancel);
    await expect(studentTimeline(student)).resolves.toBeNull();
    await expect(bus).toHaveCount(0,{timeout:25_000});
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390?844:768});
      await expect(page.getByLabel("Upcoming dated trips")).toContainText("Trip cancelled");
      await expect(page.getByRole("region",{name:"Bus notices"})).toContainText("will not run this trip");
      await expect(page.getByLabel("Upcoming dated trips")).not.toContainText("Campus arrival:");
    }
    const leadership=await page.context().browser()!.newContext({baseURL:process.env.BETTER_AUTH_URL});
    try {
      const desk=await leadership.newPage();
      await desk.setExtraHTTPHeaders({"x-forwarded-for":"198.19.208.162"});
      await desk.goto("/login",{waitUntil:"networkidle"});
      await desk.getByLabel("Email").fill(demoEmail("principal"));
      await desk.getByLabel("Password").fill(demoPassword);
      await desk.getByRole("button",{name:"Sign in"}).click();
      await expect(desk.getByRole("button", { name: "Your account" })).toBeVisible({timeout:25_000});
      await desk.goto(`/transport?institution=${f.institution}&role=principal`);
      for (const width of [390,1366]) {
        await desk.setViewportSize({width,height:width===390?844:768});
        const health=desk.getByLabel("Transport command centre");
        await expect(health.getByText("Live tracking is not enabled.")).toBeVisible();
        await expect(health.getByRole("heading",{name:"Fictional rehearsal"})).toBeVisible();
        await expect(health.getByText("Campus Bus 4")).toHaveCount(0);
        await expect(health.getByLabel("Measured ETA error")).toContainText(/staff-confirmed arrivals by [0-9]+ seconds on average/);
        await expect(health.getByLabel("Final stop punctuality")).toContainText(/of [1-9][0-9]* completed trips reached their final stop/);
        expect(await desk.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      }
    } finally {await leadership.close();}
  } finally {
    if(studentAccount){
      if(savedPreference)await owner.query("UPDATE transport_rider_preference SET phone_alerts=$3,arrival_reminders=$4,notice_language=$5 WHERE institution_id=$1 AND student_id=$2",
        [f.institution,studentAccount,savedPreference.phone_alerts,savedPreference.arrival_reminders,savedPreference.notice_language]);
      else await owner.query("DELETE FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2",[f.institution,studentAccount]);
    }
    for(const id of [incident,cancellation,delay].filter(Boolean)){
      const {rows:[r]}=await owner.query<{case_id:string}>("SELECT case_id FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,id]);
      await owner.query("DELETE FROM transport_replacement WHERE institution_id=$1 AND disruption_id=$2",[f.institution,id]);
      for (const table of ["transport_update_warning","transport_disruption_receipt","transport_disruption_notice"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND disruption_id=$2`,[f.institution,id]);
      await owner.query("DELETE FROM transport_disruption WHERE institution_id=$1 AND id=$2",[f.institution,id]);
      if(r) await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=$2",[f.institution,r.case_id]);
    }
    for(const journey of [trip,alternateTrip].filter(Boolean)){
      for(const table of ["transport_lost_item","transport_occupancy","transport_stop_event","transport_pickup_alert","transport_position","transport_trip_rider"])
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND trip_id=$2`,[f.institution,journey]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,journey]);
    }
    await owner.query(`DELETE FROM transport_pass WHERE institution_id=$1 AND route_id IN
      (SELECT id FROM transport_route WHERE institution_id=$1 AND code=$2)`,[f.institution,code]);
    await clearTransportFixture(owner,[code,code+"-backup"],["Campus Bus 4","Campus Bus 90","Campus Relief Bus"],grant);
    await owner.end();
  }
});
