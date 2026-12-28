// covers: FC-021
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

test("a department head shares a research opportunity and sees which teacher plans to apply", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), title = `Seed grant ${tag}`;
  const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 30 * 86400000));
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.109" });
    await signIn(page, "hod");
    await page.goto(at("hod"));
    const panel = page.getByRole("region", { name: "Research opportunities" });
    await panel.getByText("Share an opportunity").click();
    await panel.getByLabel("Title").fill(title);
    await panel.getByLabel("Offered by").fill("Fictional Research Board");
    await panel.getByLabel("Summary").fill("Two years of support for early-career teachers.");
    await panel.getByLabel("Closing date").fill(deadline);
    await panel.getByRole("button", { name: "Share opportunity" }).click();
    await expect(panel.getByRole("article", { name: title })).toContainText("No one has noted a plan to apply yet.");

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const call = page.getByRole("article", { name: title });
    await call.getByRole("button", { name: "I plan to apply" }).click();
    await expect(call).toContainText("You plan to apply.");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty"));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Research opportunities" }).screenshot({ path: info.outputPath(`research-calls-${width}.png`) });
    }

    await signIn(page, "hod");
    await page.goto(at("hod"));
    await expect(page.getByRole("article", { name: title })).toContainText("Plan to apply: Riya Rao");
  } finally {
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id IN (SELECT id FROM research_call WHERE title=$1))", [title]);
    await db.query("DELETE FROM research_call WHERE title=$1", [title]);
    await db.end();
  }
});
