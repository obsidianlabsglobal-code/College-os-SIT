import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { changeClub } from "../lib/clubverse";
import { linkClubDepartment } from "../lib/club-departments";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

for (const width of [390,1366]) {
  // covers: CL-008, CL-009, CL-010, CL-013, CL-024
  test(`community activity, department and advisorship workflow at ${width}px`,async ({page}, info) => {
    const owner = new Client({ connectionString:process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try {
      const actor = async (alias: string,role: "admin"|"faculty"|"student") => ({
        account:(await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail(alias)])).rows[0].id,
        role,institution:fixtures.institution,
      });
      const admin=await actor("admin","admin"), faculty=await actor("faculty","faculty"), advisor=await actor("replacement","faculty");
      const name=`Fictional performing arts ${randomUUID().slice(0,6)}`;
      const id=await changeClub(faculty,{operation:"draft",name,purpose:"Put on a campus show.",rules:"Weekly rehearsal.",
        category:"creative",template:"cultural-society",audience:"campus",joining:"open"});
      for (const [revision,next,who] of [[0,"submitted",faculty],[1,"under_review",admin],[2,"approved",admin]] as const)
        await changeClub(who,{operation:"proposal",id,revision,next});
      await changeClub(advisor,{operation:"join",club:id});
      await changeClub(faculty,{operation:"grant",club:id,person:advisor.account,kind:"advisor"});
      await linkClubDepartment(admin,{club:id,department:fixtures.department});
      await page.setViewportSize({width,height:width===390?844:768});
      await page.setExtraHTTPHeaders({"x-forwarded-for":`198.18.45.${width===390?39:136}`});
      await page.goto("/login");
      await page.getByLabel("Email").fill(demoEmail("faculty"));
      await page.getByLabel("Password").fill(demoPassword);
      await page.getByRole("button",{name:"Sign in",exact:true}).click();
      await expect(page.getByRole("button",{name:"Sign out",exact:true})).toBeVisible();
      await page.goto(`/clubverse/${id}?institution=${fixtures.institution}&role=faculty`);
      await expect(page.getByRole("heading",{name})).toBeVisible();
      await expect(page.getByText(/^Faculty advisors: /)).toBeVisible();
      await expect(page.getByText(/^Departmental association · /)).toBeVisible();
      const form=page.getByRole("heading",{name:"Organizer console"}).locator("..");
      await expect(form.getByLabel("Activity type").getByRole("option",{name:"Sports activity"})).toHaveCount(0);
      await expect(form.getByLabel("Activity type").getByRole("option",{name:"Creative production"})).toHaveCount(1);
      await form.getByLabel("Activity type").selectOption({label:"Cultural performance"});
      await form.getByLabel("Event title").fill("Opening performance");
      await form.getByLabel("Location").fill("Campus hall");
      const stamp=(offset:number)=>new Intl.DateTimeFormat("sv-SE",{dateStyle:"short",timeStyle:"short",timeZone:"Asia/Kolkata"})
        .format(new Date(Date.now()+offset)).replace(" ","T");
      await form.getByLabel(/^Starts/).fill(stamp(3600000));
      await form.getByLabel(/^Ends/).fill(stamp(7200000));
      await form.getByLabel("Capacity").fill("40");
      await form.getByLabel("Requirements and event plan").fill("Arrive ten minutes early.");
      await form.getByRole("button",{name:"Save event draft"}).click();
      const event=page.locator("article").filter({has:page.getByRole("heading",{name:"Opening performance",exact:true})}).first();
      await expect(event.getByRole("heading",{name:"Opening performance",exact:true})).toBeVisible();
      await expect(event.getByText("Cultural performance",{exact:true})).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({path:info.outputPath(`club-activity-${width}.png`),fullPage:true});
    } finally {
      await owner.end();
    }
  });
}
