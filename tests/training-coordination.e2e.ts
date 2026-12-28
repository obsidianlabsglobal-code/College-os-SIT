// covers: DH-016
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/growth?institution=${f.institution}&role=${role}`;
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));

test("the HOD nominates a teacher for training, follows it, and the teacher sees the nomination", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), title = `Drives safety workshop ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.183" });
    await signIn(page, "hod");
    await page.goto(at("hod"));
    const training = page.getByRole("region", { name: "Training coordination" });
    await training.getByText(/^Nominate teachers in /).first().click();
    await training.getByLabel("Training activity").fill(title);
    await training.getByLabel("Complete by").fill(ist(20));
    await training.getByLabel("Time to set aside (h)").fill("6");
    await training.getByLabel("Riya Rao").check();
    await training.getByRole("button", { name: "Send nominations" }).click();
    await expect(training.getByText("1 teacher nominated.")).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(at("hod"));
      const region = page.getByRole("region", { name: "Training coordination" });
      if (width < 900) await expect(region.locator(".only-phone")).toContainText(`${title}`);
      else await expect(region.getByRole("row", { name: new RegExp(title) })).toContainText("1");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await region.screenshot({ path: info.outputPath(`training-coordination-${width}.png`) });
    }

    await signIn(page, "faculty");
    for (const [width, height] of [[390, 844], [1366, 768]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty"));
      await expect(page.getByText(`${title}`).filter({ visible: true }).first()).toBeVisible();
      await expect(page.getByText("nominated by Dev Iyer").first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`training-nominee-${width}.png`), fullPage: true });
    }
  } finally {
    const plans = (await db.query("SELECT id FROM development_plan WHERE institution_id=$1 AND title=$2", [f.institution, title])).rows.map(r => r.id);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [f.institution, plans]);
    await db.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [f.institution, plans]);
    await db.query("DELETE FROM development_plan WHERE institution_id=$1 AND title=$2", [f.institution, title]);
    await db.end();
  }
});
