// covers: TO-001, TR-003
// The office joins a stop the bus sheet lists twice after a trip already ran with it, at 390 px, from the keyboard.
import "../scripts/environment";
import {expect,test} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {Pool} from "pg";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import type {Scope} from "../lib/scope";
import {importBusSheet,prepareBusTrips,prepareReturnTrips,type BusImportPreview,type BusTripPreview} from "../lib/transport/bus-list";
import {recordStopEvent} from "../lib/transport/stop-events";
import {changeTransportTrip} from "../lib/transport/trips";
import {clearBusListFixture,grantFakeTransportOffice} from "./transport-fixture";

test("office joins two spellings of one stop after a finished trip used it",async({page})=>{
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const code=`J${randomUUID().slice(0,7)}`,i=f.institution;
  const grant=await grantFakeTransportOffice(owner);
  const office:Scope={institution:i,account:grant.account,role:"transport"};
  await page.setViewportSize({width:390,height:844});
  await page.setExtraHTTPHeaders({"x-forwarded-for":"198.19.208.83"});
  try{
    const sheet=["route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime",
      ...[["Cedar Gate","7:30 AM"],["Mill Pond","7:40 AM"],["Mil Pond","7:40 AM"],["College","8:00 AM"]].map(([stop,time],n)=>
        `${code}\tFictional Cedar\t\t\t\t\t${n+1}\tFictional Rider ${n}\t${stop}\t1st year\t${time}`)].join("\n");
    const preview=await importBusSheet(office,sheet) as BusImportPreview;
    await importBusSheet(office,sheet,preview.token);
    const days=[1,2,3,4,5,6,7],plan=await prepareBusTrips(office,{seats:40,days}) as BusTripPreview;
    await prepareBusTrips(office,{seats:40,days},plan.token);
    await prepareReturnTrips(office,{departure:"16:30",lead:10,days});
    const {rows:[bus]}=await owner.query<{route:string;evening:string}>("SELECT route_id AS route,return_route_id AS evening FROM transport_bus WHERE institution_id=$1 AND code=$2",[i,code]);
    const day=new Date(Date.now()+330*60_000+86_400_000).toISOString().slice(0,10),weekday=new Date(`${day}T00:00:00Z`).getUTCDay()||7;
    const {rows:[service]}=await owner.query<{id:string}>("SELECT id FROM transport_schedule WHERE institution_id=$1 AND route_id=$2 AND weekday=$3 AND active",[i,bus.route,weekday]);
    const {rows:[twice]}=await owner.query<{id:string}>("SELECT stop_id AS id FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 AND label='Mil Pond'",[i,bus.route]);
    const trip=String(await changeTransportTrip(office,{operation:"create-trip",schedule:service.id,day,mode:"simulated"}));
    await changeTransportTrip(office,{operation:"start-trip",trip});
    await recordStopEvent(office,{trip,stop:twice.id,kind:"arrival"});
    await changeTransportTrip(office,{operation:"complete-trip",trip});

    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("replacement"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/transport/buses/places?institution=${i}&role=transport&route=${bus.route}`);
    const row=page.getByRole("listitem").filter({has:page.getByRole("button",{name:"Move Mil Pond one stop later"})});
    await row.getByRole("button",{name:"Same place as 2"}).focus();
    await page.keyboard.press("Enter");
    await row.getByRole("button",{name:"Keep “Mill Pond”"}).click();
    await expect(page.getByText("Joined into one stop.",{exact:false})).toBeVisible();
    await expect(page.getByRole("button",{name:"Move Mil Pond one stop later"})).toHaveCount(0);
    await expect(page.getByRole("button",{name:"Move Mill Pond one stop later"})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    const lists=(await owner.query<{route:string;labels:string[]}>(`SELECT r.id AS route,array_agg(x.label ORDER BY x.stop_order) AS labels FROM transport_route r
      JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision)=(r.institution_id,r.id,r.published_revision) WHERE r.institution_id=$1 AND r.code=$2 GROUP BY r.id`,[i,code])).rows;
    expect(Object.fromEntries(lists.map(x=>[x.route,x.labels]))).toEqual({[bus.route]:["Cedar Gate","Mill Pond","College"],[bus.evening]:["College","Mill Pond","Cedar Gate"]});
    expect((await owner.query("SELECT 1 FROM transport_stop_event WHERE institution_id=$1 AND trip_id=$2 AND stop_id=$3",[i,trip,twice.id])).rowCount).toBe(1);
  }finally{
    await clearBusListFixture(owner,[code]);
    if(grant.granted) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'",[i,grant.account]);
    await owner.end();
  }
});
