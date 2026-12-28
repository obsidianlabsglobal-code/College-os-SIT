// covers: CR-007, CR-008, CR-009, CR-010
import "../scripts/environment";
import { browserIdentity } from "./browser-identity";
import { expect,test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail,demoPassword,fixtures } from "../scripts/fixtures";

test("a student finds the research directory and verifies a hackathon team size before submitting",async ({page},info)=>{
  const owner=new Client({connectionString:process.env.MIGRATION_DATABASE_URL});
  await owner.connect();
  const [hack,research,fellow]=[randomUUID(),randomUUID(),randomUUID()];
  const tag=hack.slice(0,8), institution=fixtures.institution;
  const key=[institution,[hack,research,fellow]];
  try {
    const {rows:[reviewer]}=await owner.query<{id:string}>('SELECT id FROM "user" WHERE email=$1',[demoEmail("admin")]);
    await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,team_min,team_max,funding_terms)
      VALUES ($1,$2,'hackathon',$6,'Fictional','Official requirements','https://example.org',current_date+9,$5,2,4,NULL),
        ($1,$3,'research',$7,'Fictional','Published research program','https://example.org',current_date+9,$5,NULL,NULL,NULL),
        ($1,$4,'fellowship',$8,'Fictional','Official requirements','https://example.org',current_date+9,$5,NULL,NULL,'Fictional stipend, travel excluded.')`,
      [institution,hack,research,fellow,reviewer.id,`Fictional hackathon ${tag}`,`Fictional research ${tag}`,`Fictional fellowship ${tag}`]);
    await page.setExtraHTTPHeaders(browserIdentity());
    await page.setViewportSize({width:390,height:844});
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    const workspace=`institution=${institution}&role=student`;
    await page.goto(`/careers?${workspace}`);
    await page.getByRole("link",{name:"Browse verified external research programs"}).press("Enter");
    await expect(page.getByRole("heading",{name:`Fictional research ${tag}`})).toBeVisible();
    await page.goto(`/opportunities?${workspace}&query=${tag}`);
    await expect(page.getByText("Fictional stipend, travel excluded.",{exact:false})).toBeVisible();
    const card=page.getByRole("article").filter({has:page.getByRole("heading",{name:`Fictional hackathon ${tag}`})});
    await expect(card.getByText("Team size: 2–4 people.")).toBeVisible();
    await card.getByRole("button",{name:"Track"}).click();
    await expect(card.getByText("Saved to My applications.")).toBeVisible();
    await page.goto(`/careers?${workspace}`);
    const app=page.getByRole("article",{name:`Fictional hackathon ${tag}`});
    await app.getByText("Mark as submitted").click();
    await app.getByLabel("Confirm team size").fill("1");
    await app.getByLabel("Final statement").fill("Fictional test statement.");
    await app.getByRole("button",{name:"Submit application"}).click();
    await expect(app.getByText("This hackathon needs a team of 2–4 people.",{exact:false})).toBeVisible();
    await expect(app.getByLabel("Final statement")).toHaveValue("Fictional test statement.");
    await app.getByLabel("Confirm team size").fill("3");
    await app.getByRole("button",{name:"Submit application"}).click();
    await expect(app.getByText("Submitted",{exact:true})).toBeVisible();
    for (const [width,height] of [[390,844],[1366,768]]) {
      await page.setViewportSize({width,height});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await app.screenshot({path:info.outputPath(`listing-terms-${width}.png`)});
    }
  } finally {
    try {
      await owner.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=ANY($2)",key);
      await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)",key);
    } finally { await owner.end(); }
  }
});
