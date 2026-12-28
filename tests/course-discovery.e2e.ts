// covers: CR-003, CR-004
import "../scripts/environment";
import { browserIdentity } from "./browser-identity";
import { expect,test,type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail,demoPassword,fixtures } from "../scripts/fixtures";

async function open(page:Page,role:"student"|"admin") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/opportunities?institution=${fixtures.institution}&role=${role}`);
}

test("the office publishes a verified course and a student finds and compares its prerequisites",async ({browser,baseURL},info) => {
  const title = "Fictional NPTEL listing " + randomUUID().slice(0,8);
  const source = "https://nptel.ac.in/fictional-course-not-a-real-listing";
  const student = await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:390,height:844}});
  const admin = await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:1366,height:768}});
  const owner = new Client({connectionString:process.env.MIGRATION_DATABASE_URL});
  await owner.connect();
  try {
    await open(admin,"admin");
    await admin.getByText("Publish a verified opportunity",{exact:true}).click();
    await admin.getByLabel("Title",{exact:true}).fill(title);
    await admin.getByLabel("Organizer",{exact:true}).fill("Fictional course test");
    await admin.getByLabel("Opportunity type").selectOption("course");
    await admin.getByRole("combobox",{name:/Course provider \(for courses\)/}).selectOption("nptel");
    await admin.getByLabel("Eligibility and requirements").fill("Basic programming and functions.");
    await admin.getByLabel("Official source URL").fill(source);
    await admin.getByLabel("Last application day",{exact:false}).fill("2099-12-11");
    await admin.getByRole("checkbox",{name:"I checked the requirements and deadline against the official source."}).check();
    await admin.getByRole("button",{name:"Publish listing"}).click();
    await expect(admin.getByRole("heading",{name:title})).toBeVisible();
    await open(student,"student");
    await student.getByLabel("Search listings").fill(title);
    await student.getByRole("combobox",{name:/Course provider/}).selectOption("nptel");
    await student.getByRole("button",{name:"Filter",exact:true}).press("Enter");
    const card = student.getByRole("article").filter({has:student.getByRole("heading",{name:title})});
    await expect(card.getByText("Course · NPTEL",{exact:false})).toBeVisible();
    await expect(card.getByText("Basic programming and functions.",{exact:false})).toBeVisible();
    await expect(card.getByRole("link",{name:"Official source · nptel.ac.in"})).toHaveAttribute("href",source);
    for (const [width,height] of [[390,844],[1366,768]]) {
      await student.setViewportSize({width,height});
      expect(await student.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await card.screenshot({path:info.outputPath(`course-discovery-${width}.png`)});
    }
  } finally {
    await Promise.all([student.close(),admin.close()]);
    try { await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND title=$2",[fixtures.institution,title]); }
    finally { await owner.end(); }
  }
});
