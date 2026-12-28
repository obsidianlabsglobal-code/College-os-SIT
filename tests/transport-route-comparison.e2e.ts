import "../scripts/environment";
import {test,expect} from "@playwright/test";
import {Pool} from "pg";
import {demoEmail,demoPassword,fixtures as f} from "../scripts/fixtures";
import {grantFakeTransportOffice} from "./transport-fixture";

// covers: TO-015
test("office compares cost and warns of insufficient capacity at phone and laptop widths",async({page})=>{
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST!=="1","Explicit fictional transport browser fixture.");
  const owner=new Pool({connectionString:process.env.MIGRATION_DATABASE_URL});
  const grant=await grantFakeTransportOffice(owner);
  try {
    await page.setExtraHTTPHeaders({"x-forwarded-for":"198.19.208.163"});
    await page.goto("/login",{waitUntil:"networkidle"});
    await page.getByLabel("Email").fill(demoEmail("replacement"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible({timeout:25_000});
    await page.goto(`/transport?institution=${f.institution}&role=transport`,{waitUntil:"networkidle"});
    await page.getByText("Route insights, last 30 days",{exact:true}).click();
    await page.getByText("Compare two route plans",{exact:true}).click();
    const form=page.getByRole("form",{name:"Compare route plans"});
    for(const width of [390,1366]){
      await page.setViewportSize({width,height:width===390?844:768});
      await form.getByLabel("Peak riders per trip").fill("35");
      const specs=[[21,20,36,42],[16,20,25,28]];
      for (const [i,name] of ["Current route","Alternative route"].entries()) {
        const group=form.getByRole("group",{name});
        for (const [j,label] of ["Distance per trip (km)","Running cost per km (₹)","Seats","Permitted riders"].entries())
          await group.getByLabel(label,{exact:true}).fill(String(specs[i][j]));
      }
      await form.getByRole("button",{name:"Compare plans"}).click();
      const result=form.getByRole("status");
      await expect(result).toContainText("exceeds the entered permitted capacity");
      await expect(result).toContainText("10 riders would not have seats");
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    }
  } finally {
    if(grant.granted)await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'",[f.institution,grant.account]);
    await owner.end();
  }
});
