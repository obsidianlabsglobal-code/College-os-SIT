// covers: LE-010, LE-011
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { toStep } from "./support/size";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

test("the principal adds a milestone to a priority and its owner marks it met, on a phone and a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const title = `Milestone test ${randomUUID().slice(0, 6)}`;
  const ids = await db.query(`SELECT (SELECT u.id FROM "user" u WHERE u.email=$1) AS principal,(SELECT u.id FROM "user" u WHERE u.email=$2) AS hod`,
    [demoEmail("principal"), demoEmail("hod")]);
  const { rows: [action] } = await db.query(`INSERT INTO improvement_action (institution_id,title,measure,owner_id,due_on,created_by)
    VALUES ($1,$2,'Every course plan approved before week 2',$3,$4,$5) RETURNING id`, [f.institution, title, ids.rows[0].hod, day(40), ids.rows[0].principal]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.73" });
    await signIn(page, "principal");
    await page.goto(`/improvement?institution=${f.institution}&role=principal`);
    const card = page.getByRole("article", { name: title });
    await card.getByText("Add a milestone").click();
    await card.getByLabel("Milestone", { exact: true }).fill("Plans drafted");
    await card.getByLabel("Milestone date").fill(day(10));
    await card.getByRole("button", { name: "Add milestone" }).click();
    await expect(card.getByRole("region", { name: `Milestones for ${title}` })).toContainText("Plans drafted");

    await signIn(page, "hod");
    await page.goto(`/improvement?institution=${f.institution}&role=hod`);
    const owned = page.getByRole("article", { name: title });
    await owned.getByRole("button", { name: "Mark met" }).click();
    await expect(owned.getByText("Met on time")).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/improvement?institution=${f.institution}&role=hod`);
      await expect(page.getByRole("region", { name: "Action measures" })).toContainText("Milestones met");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const box = await page.getByRole("article", { name: title }).getByText("Add a milestone").boundingBox();
      expect(toStep(box!.height)).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: info.outputPath(`improvement-milestones-${width}.png`), fullPage: true });
    }
  } finally {
    await db.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM improvement_milestone WHERE action_id=$1)", [action.id]);
    await db.query("DELETE FROM improvement_milestone WHERE action_id=$1", [action.id]);
    await db.query("DELETE FROM improvement_action WHERE id=$1", [action.id]);
    await db.end();
  }
});
