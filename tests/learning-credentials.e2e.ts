// covers: CR-028
import "../scripts/environment";
import { browserIdentity } from "./browser-identity";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

async function careers(page:Page,role:"student"|"admin") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/careers?institution=${fixtures.institution}&role=${role}`);
}

test("a student submits an external credential and sees the office decision",async ({browser,baseURL},info) => {
  const owner = new Client({connectionString:process.env.MIGRATION_DATABASE_URL});
  await owner.connect();
  const name = "Fictional signal processing credential " + randomUUID().slice(0,8);
  const student = await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:390,height:844}});
  const admin = await browser.newPage({baseURL,extraHTTPHeaders:browserIdentity(),viewport:{width:1366,height:768}});
  try {
    await careers(student,"student");
    const credentials = student.getByRole("region",{name:"My learning credentials"});
    const disclosure = credentials.getByText("Add a credential",{exact:true});
    await disclosure.focus();
    await disclosure.press("Enter");
    await credentials.getByLabel("Credential name").fill(name);
    await credentials.getByLabel("Issuer",{exact:true}).fill("Fictional Institute");
    await credentials.getByLabel("Date earned").fill("2020-02-10");
    await credentials.getByLabel("Issuer evidence link").fill("https://example.org/credential");
    await credentials.getByRole("button",{name:"Submit for verification"}).click();
    await expect(credentials.getByText("Awaiting verification")).toBeVisible();
    await careers(admin,"admin");
    const queue = admin.getByRole("region",{name:"Learning credentials to review"});
    const row = queue.getByRole("listitem").filter({hasText:name});
    await row.getByText("Record a verification decision",{exact:true}).click();
    await row.getByRole("combobox",{name:/Decision/}).selectOption("verified");
    await row.getByLabel("Reason").fill("The fictional issuer record matches.");
    await row.getByRole("button",{name:"Save decision"}).click();
    await expect(row).toHaveCount(0);
    await student.reload();
    await expect(credentials.getByRole("listitem").filter({hasText:name}).getByText("Verified by the office")).toBeVisible();
    for (const [width,height] of [[390,844],[1366,768]]) {
      await student.setViewportSize({width,height});
      expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await credentials.screenshot({path:info.outputPath(`credentials-${width}.png`)});
    }
  } finally {
    await Promise.all([student.close(),admin.close()]);
    try { await owner.query("DELETE FROM learning_credential WHERE institution_id=$1 AND title=$2",[fixtures.institution,name]); }
    finally { await owner.end(); }
  }
});
