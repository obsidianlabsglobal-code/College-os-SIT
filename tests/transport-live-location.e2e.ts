// covers: TO-004, TO-005, TR-008, TR-011 (a live trip run from the NEXUS Driver page with the phone's own location, seen in My Bus)
import "../scripts/environment";
import {test,expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip} from "../lib/transport/trips";
import {fictionalTransportRoutes} from "../lib/transport/demo-fixtures";
import {configureDriverPhone} from "../lib/transport/driver-phone";

test("a driver runs a live trip from the phone's location and the student sees the bus and its ETA",async({browser,baseURL},info)=>{
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST!=="1"||process.env.NEXUS_TRANSPORT_LIVE_ENABLED!=="true","Explicit live transport local test mode.");
  test.setTimeout(240_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const gate=await grantFakeTransportOffice(owner);
  const office={institution:f.institution,account:gate.account,role:"transport"} as const;
  const people=(await owner.query<{id:string;email:string}>('SELECT id,email FROM "user" WHERE email=ANY($1)',[["outsider","student"].map(demoEmail)])).rows;
  const driver=people.find(p=>p.email===demoEmail("outsider"))!.id;
  const student={institution:f.institution,role:"student",account:people.find(p=>p.email===demoEmail("student"))!.id} as const;
  const driverAdded=(await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver])).rowCount;
  const {rows:[savedChoice]}=await owner.query("SELECT route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
  const tag=randomUUID().slice(0,7),code="LIVE"+tag,title="Fictional live bus "+tag;
  let trip="",vehicle="";
  let restorePhone=async()=>{};
  try{
    const route=await changeTransportCatalog(office,{operation:"create-route",code,title:"Fictional live route "+tag,direction:"inbound"});
    const stops=fictionalTransportRoutes[0].stops.slice(0,3).map((s,i)=>({...s,offset:i*5}));
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops});
    vehicle=await changeTransportCatalog(office,{operation:"create-vehicle",title,seats:36,capacity:40});
    const day=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
    const weekday=new Date(day+"T00:00:00Z").getUTCDay()||7;
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle,weekday,departure:"23:59"});
    const pickup=(await transportCatalog(student))!.routes.find(r=>r.id===route)!.stops[2];
    await changeTransportCatalog(student,{operation:"student-choice",route,stop:pickup.id});
    trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day,mode:"live",driver});
    await owner.query("UPDATE transport_trip SET scheduled_departure_at=clock_timestamp()+interval '2 minutes' WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    const enrollment=(await configureDriverPhone(office,{operation:"bind-driver-phone",vehicle,driver,primaryPin:"5182"}))!;

    // The bus phone: location allowed, parked at the first stop.
    const phone=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block",permissions:["geolocation"],
      geolocation:{latitude:stops[0].lat,longitude:stops[0].lon,accuracy:8}});
    await phone.grantPermissions(["geolocation"],{origin:baseURL});
    const page=await phone.newPage();
    // Kept in the CI log: each driver call's status and the position results, so a failure shows where it stopped.
    page.on("response",async r=>{
      if(!r.url().endsWith("/api/transport/driver")||r.request().method()!=="POST")return;
      const sent=r.request().postDataJSON() as {operation?:string}|null;
      console.log("driver POST",sent?.operation,r.status(),sent?.operation==="position"?await r.text().catch(()=>""):"");
    });
    await page.goto("/driver");
    await page.getByRole("button",{name:"English"}).click();
    await page.getByLabel("Office enrollment code").fill(enrollment);
    await page.getByRole("button",{name:"Bind phone"}).click();
    await page.getByLabel("Four-digit PIN").fill("5182");
    await page.getByRole("button",{name:"Unlock"}).click();
    await page.getByRole("button",{name:/Check the bus first/}).click();
    await expect(page.getByRole("heading",{name:"Pre-trip check"})).toBeVisible();
    for(const item of ["Tyres","Brakes","Lights","Horn","Wipers","First-aid box","Fire extinguisher","Fuel level","Phone charging"])
      await page.getByRole("button",{name:`${item}: OK`}).click();
    await page.getByRole("button",{name:"Send check"}).click();
    await expect(page.getByRole("button",{name:"Start trip"})).toBeEnabled({timeout:15_000});
    await page.getByRole("button",{name:"Start trip"}).click();
    console.log("trip started");
    await expect(page.locator(".driver-pill[data-sending='yes']")).toContainText("Sending location",{timeout:30_000});
    console.log("sharing shown");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({path:info.outputPath("driver-live-location-390.png"),fullPage:true});
    await expect.poll(async()=>Number((await owner.query("SELECT count(*) FROM transport_position WHERE institution_id=$1 AND trip_id=$2 AND source='live' AND NOT quarantined",
      [f.institution,trip])).rows[0].count),{timeout:20_000}).toBeGreaterThan(0);
    // The bus pulls away: about 60 m along the road a few seconds later (a jump to a far stop would be set aside as impossible).
    const ahead=stops[0].lat+0.00055;
    await page.waitForTimeout(6000);
    await phone.setGeolocation({latitude:ahead,longitude:stops[0].lon,accuracy:8});
    await expect.poll(async()=>(await owner.query<{lat:number}>(`SELECT p.latitude AS lat FROM transport_latest_position l
      JOIN transport_position p ON (p.institution_id,p.id)=(l.institution_id,l.position_id) WHERE l.institution_id=$1 AND l.trip_id=$2`,
      [f.institution,trip])).rows[0]?.lat,{timeout:20_000}).toBeCloseTo(ahead,5);
    console.log("bus moved");
    const {rows:[savedPhone]}=await owner.query("SELECT phone FROM person_detail WHERE institution_id=$1 AND account_id=$2",[f.institution,driver]);
    restorePhone=async()=>{
      if(savedPhone)await owner.query("UPDATE person_detail SET phone=$3 WHERE institution_id=$1 AND account_id=$2",[f.institution,driver,savedPhone.phone]);
      else await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2",[f.institution,driver]);
    };
    await changeTransportTrip(office,{operation:"driver-phone",driver,phone:"+91 90000 33333"});
    // The student's My Bus shows the live trip with a time at their stop.
    const rider=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block",
      extraHTTPHeaders:{"x-forwarded-for":`198.18.${Math.floor(Math.random()*250)+1}.${Math.floor(Math.random()*250)+1}`}});
    const sp=await rider.newPage();
    await sp.goto("/login");
    await sp.getByLabel("Email").fill(demoEmail("student"));
    await sp.getByLabel("Password").fill(demoPassword);
    await sp.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(sp.getByRole("button", { name: "Your account" })).toBeVisible();
    await sp.goto(`/transport?institution=${f.institution}&role=student`);
    const sheet=sp.getByRole("region",{name:"Active bus trip"});
    const stopName=pickup.label.replace(/[.*+?^$()|[\]\\{}]/g,"\\$&");
    await expect(sheet.getByText(new RegExp(`^(Arrives|Now arriving) at ${stopName} at \\d{1,2}:\\d{2}`))).toBeVisible({timeout:15_000});
    await expect(sheet.getByText("No live ETA",{exact:true})).toHaveCount(0);
    await expect(sp.getByRole("link",{name:/^Call driver/})).toHaveAttribute("href","tel:+919000033333");
    expect(await sp.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await sp.screenshot({path:info.outputPath("student-my-bus-live-390.png"),fullPage:true});
    await Promise.all([phone.close(),rider.close()]);
  }finally{
    await restorePhone();
    if(trip){
      for(const t of ["transport_driver_command","transport_driver_check","transport_pickup_alert","transport_boarding","transport_latest_position","transport_position","transport_trip_rider"])
        await owner.query(`DELETE FROM ${t} WHERE institution_id=$1 AND trip_id=$2`,[f.institution,trip]).catch(()=>undefined);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2",[f.institution,trip]);
    }
    if(vehicle)for(const t of ["transport_device","transport_driver_reminder","transport_driver_phone","transport_maintenance"])
      await owner.query(`DELETE FROM ${t} WHERE institution_id=$1 AND vehicle_id=$2`,[f.institution,vehicle]);
    if(savedChoice)await owner.query("UPDATE transport_choice SET route_id=$3,stop_id=$4 WHERE institution_id=$1 AND student_id=$2",
      [f.institution,student.account,savedChoice.route_id,savedChoice.stop_id]);
    else await owner.query("DELETE FROM transport_choice WHERE institution_id=$1 AND student_id=$2",[f.institution,student.account]);
    if(driverAdded)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,driver]);
    await clearTransportFixture(owner,[code],[title],gate);
    await owner.end();
  }
});
