import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// DH-026 journey: from the department dashboard the HOD opens what waits on other offices and on the department, and
// follows an open item to its record. Phone and laptop widths without sideways scroll.
async function signIn(page: Page, person: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("an HOD sees where department requests wait and opens the waiting purchase", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6), purchase = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [hod] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("hod")]);
    const { rows: [admin] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
    await db.query(`INSERT INTO procurement_request (institution_id,id,department_id,requested_by,item,quantity,purpose,needed_by,state,requested_at,submitted_by,submitted_at,recommendation)
      VALUES ($1,$2,$3,$4,$5,1,'Fictional',current_date+30,'submitted',now()-interval '3 days',$6,now()-interval '1 day','Lowest quote')`,
    [f.institution, purchase, f.department, hod.id, `Probe kit ${tag}`, admin.id]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.230.26" });
    await signIn(page, "hod");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/overview?institution=${f.institution}&role=hod&all=1`);
      await page.getByRole("main").getByRole("link", { name: "Waiting on other offices" }).click();
      await expect(page.getByRole("heading", { name: "Department dependencies" })).toBeVisible();
      await expect(page.getByRole("region", { name: "Waiting on other offices" }).first()).toContainText("Office → Principal");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: testInfo.outputPath(`department-dependencies-${width}.png`), fullPage: true });
    }
    await page.getByRole("link", { name: `Purchase · Probe kit ${tag}` }).click();
    await expect(page).toHaveURL(new RegExp(`/procurement\\?.*#purchase-${purchase}`));
    await expect(page.getByRole("article", { name: `Probe kit ${tag}` })).toBeVisible();
  } finally {
    await db.query("DELETE FROM procurement_request WHERE institution_id=$1 AND id=$2", [f.institution, purchase]);
    await db.end();
  }
});
