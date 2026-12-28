// covers: AD-034 (office names a route teacher and assigns, then changes, a dated trip's driver at phone and laptop widths)
import "../scripts/environment";
import {test,expect} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import {changeTransportCatalog,transportCatalog} from "../lib/transport/catalog";
import {changeTransportTrip,officeTripList} from "../lib/transport/trips";
import {routeTeacherAssignments} from "../lib/transport/sos";
import {clearTransportFixture,grantFakeTransportOffice} from "./transport-fixture";

test("transport office assigns route and trip responsibilities that persist after reload",async({page},info)=>{
  test.setTimeout(120_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const gate=await grantFakeTransportOffice(owner);
  const office={institution:f.institution,account:gate.account,role:"transport"} as const;
  const id=async(alias:string)=>(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id;
  const drivers=[await id("outsider"),await id("hod")],added:string[]=[];
  for(const driver of drivers)
    if((await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver])).rowCount)added.push(driver);
  const tag=randomUUID().slice(0,8),codes=[`ADB-${tag}`],vehicle=`Fictional duty bus ${tag}`,trips:string[]=[];
  try {
    const route=await changeTransportCatalog(office,{operation:"create-route",code:codes[0],title:`Fictional duty route ${tag}`,direction:"inbound"});
    await changeTransportCatalog(office,{operation:"publish-stops",route,expected:0,stops:[
      {label:"Fictional gate",lat:12.31,lon:76.6,offset:0},{label:"Fictional campus",lat:12.32,lon:76.61,offset:10}]});
    const bus=await changeTransportCatalog(office,{operation:"create-vehicle",title:vehicle,seats:30,capacity:34});
    const date=new Date(Date.now()+8*86400000),day=date.toISOString().slice(0,10);
    const schedule=await changeTransportCatalog(office,{operation:"create-schedule",route,vehicle:bus,weekday:date.getUTCDay()||7,departure:"07:30"});
    const trip=await changeTransportTrip(office,{operation:"create-trip",schedule,day,mode:"simulated"});
    trips.push(trip);
    const routeLabel=(await transportCatalog(office))!.routes.find(r=>r.id===route)!.label;
    const operator=async()=>(await officeTripList(office)).trips.find(t=>t.id===trip)?.operator??null;

    await page.setExtraHTTPHeaders({"x-forwarded-for":"198.19.208.171"});
    await page.goto("/login",{waitUntil:"networkidle"});
    await page.getByLabel("Email").fill(demoEmail("replacement"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible({timeout:25_000});
    await page.goto(`/transport?institution=${f.institution}&role=transport`);

    const admin=page.getByRole("region",{name:"Transport administration"});
    const ops=page.getByRole("region",{name:"Trip and device operations"});
    const card=()=>ops.getByRole("listitem").filter({hasText:vehicle});
    const steps=[{width:390,height:844,driver:"Neel Das",button:"Assign driver"},{width:1366,height:768,driver:"Dev Iyer",button:"Change driver"}];
    for(const step of steps){
      await page.setViewportSize({width:step.width,height:step.height});
      if(step.width===390){
        await admin.getByText("Named teacher for SOS",{exact:true}).click();
        const teacherForm=admin.locator("form").filter({has:page.getByRole("button",{name:"Save route teacher"})});
        await teacherForm.getByRole("combobox",{name:/^Route/}).selectOption({label:routeLabel});
        await teacherForm.getByRole("combobox",{name:/^Named teacher/}).selectOption({label:"Riya Rao"});
        await teacherForm.getByRole("button",{name:"Save route teacher"}).click();
        await expect.poll(async()=>(await routeTeacherAssignments(office)).find(a=>a.route_id===route)?.teacher).toBe("Riya Rao");
        await page.reload();
        await admin.getByText("Named teacher for SOS",{exact:true}).click();
        await expect(admin.getByLabel("Current route teachers")).toContainText(`${routeLabel} · Riya Rao`);
      }
      await expect(card()).toContainText(step.width===390?"No driver assigned":"Assigned driver: Neel Das");
      await card().getByRole("combobox",{name:new RegExp(`^Driver for ${vehicle} on ${day}`)}).selectOption({label:step.driver});
      await card().getByRole("button",{name:step.button}).click();
      await expect.poll(operator).toBe(step.driver);
      await page.reload();
      await expect(card()).toContainText(`Assigned driver: ${step.driver}`);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(step.width);
      await card().scrollIntoViewIfNeeded();
      await page.screenshot({path:info.outputPath(`transport-responsibilities-${step.width}.png`),scale:"css",style:"nextjs-portal { visibility: hidden !important; }"});
    }
    // Once the trip runs, its operator is fixed and the form is gone.
    await changeTransportTrip(office,{operation:"start-trip",trip});
    await page.reload();
    await expect(card()).toContainText("Assigned driver: Dev Iyer");
    await expect(card().getByRole("button",{name:/driver/i})).toHaveCount(0);
  } finally {
    try {
      await owner.query("DELETE FROM transport_trip_rider WHERE institution_id=$1 AND trip_id=ANY($2::uuid[])",[f.institution,trips]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=ANY($2::uuid[])",[f.institution,trips]);
      await owner.query(`DELETE FROM transport_route_teacher WHERE institution_id=$1 AND route_id IN
        (SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($2))`,[f.institution,codes]);
      await clearTransportFixture(owner,codes,[vehicle],gate);
      if(added.length)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2) AND role='driver'",[f.institution,added]);
    } finally {await owner.end();}
  }
});
