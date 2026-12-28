// covers: ID-010, TO-001, TO-002, TO-003, TO-004, TO-005, TO-006, TR-008
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { fleetHeader } from "../lib/transport/fleet-import";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

test("office reviews a CSV, imports once, and checks the bus at phone and laptop widths", async ({page}, info) => {
  test.setTimeout(90_000);
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const grant=await grantFakeTransportOffice(owner);
  const email=demoEmail("outsider");
  const [{id:driver}]=(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[email])).rows;
  const added=(await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'driver') ON CONFLICT DO NOTHING",[f.institution,driver])).rowCount;
  const tag=randomUUID().slice(0,7),bus="Fictional Fleet Bus "+tag,code="CSV-"+tag;
  try{
    await page.setExtraHTTPHeaders({"x-forwarded-for":"198.19.208.165"});
    await page.setViewportSize({width:390,height:844});
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("replacement"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/transport?institution=${f.institution}&role=transport`);
    const csv=[fleetHeader,...["Depot","Demo square"].map((stop,i)=>[bus,36,40,code,"Fictional route","inbound","2026-12-02",email,stop,12.25+i*.01,76.62,`07:${20+i*5}`].join(","))].join("\n");
    const input=page.getByLabel("Fleet CSV");
    await input.fill(csv);
    await page.getByRole("button",{name:"Preview import"}).click();
    await expect(page.getByRole("region",{name:"Fleet import preview"})).toContainText("7:25 AM IST · Demo square");
    expect((await owner.query("SELECT 1 FROM transport_vehicle WHERE institution_id=$1 AND label=$2",[f.institution,bus])).rowCount).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({path:info.outputPath("fleet-import-preview-390.png"),scale:"css"});
    await input.fill(csv.replace("Demo square","Updated square"));
    await expect(page.getByRole("button",{name:"Confirm fleet import"})).toHaveCount(0);
    await page.getByRole("button",{name:"Preview import"}).click();
    await expect(page.getByRole("region",{name:"Fleet import preview"})).toContainText("Updated square");
    await page.getByRole("button",{name:"Confirm fleet import"}).click();
    await expect(page.getByText("Imported 1 bus and scheduled 1 trip. No trip was started.")).toBeVisible();
    await page.getByRole("link",{name:"Fleet GPS check"}).click();
    await expect(page.getByRole("heading",{name:"Fleet GPS check"})).toBeVisible();
    await expect(page.getByRole("list",{name:"Fleet GPS status"})).toContainText(bus+" · No GPS phone bound");
    for(const size of [{width:390,height:844},{width:1366,height:768}]){
      await page.setViewportSize(size);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(size.width);
      await page.screenshot({path:info.outputPath(`fleet-gps-${size.width}.png`),scale:"css"});
    }
    const trip=(await owner.query("SELECT driver_id,state FROM transport_trip t JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id) WHERE t.institution_id=$1 AND v.label=$2",[f.institution,bus])).rows[0];
    expect(trip).toEqual({driver_id:driver,state:"scheduled"});
  }finally{
    await owner.query("DELETE FROM transport_trip t USING transport_vehicle v WHERE (v.institution_id,v.id)=(t.institution_id,t.vehicle_id) AND t.institution_id=$1 AND v.label=$2",[f.institution,bus]);
    if(added)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='driver'",[f.institution,driver]);
    await clearTransportFixture(owner,[code],[bus],grant);
    await owner.end();
  }
});
