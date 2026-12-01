// covers: AD-023, OP-011
// The office switches staff email and safety text paging on and off from Pilot health, on a phone and on a laptop.
// Fictional data only; the server has no real provider, so nothing leaves the machine.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, alias: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function noOverflow(page: Page, info: { outputPath(name: string): string }, name: string) {
  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("the office switches staff email and safety paging from Pilot health on a phone and a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const before = (await db.query("SELECT staff_email,safety_sms FROM channel_setting WHERE institution_id=$1", [f.institution])).rows[0];
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(`/admin/pilot-health?institution=${f.institution}&role=admin`);
    await expect(page.getByRole("heading", { name: "Email and text alerts" })).toBeVisible();
    await page.getByRole("link", { name: "Change alerts and see what was sent" }).click();
    await expect(page.getByRole("heading", { name: "Email and text alerts", level: 1 })).toBeVisible();
    await noOverflow(page, info, "channels");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel("Staff email updates").selectOption("on");
    await page.getByLabel("Safety text paging").selectOption("on");
    await page.getByRole("button", { name: "Save alert settings" }).click();
    await expect(page.getByText("Email and text alert settings saved.")).toBeVisible();
    await expect.poll(async () => (await db.query("SELECT staff_email,safety_sms FROM channel_setting WHERE institution_id=$1", [f.institution])).rows[0])
      .toEqual({ staff_email: true, safety_sms: true });
    await page.reload();
    await expect(page.getByLabel("Staff email updates")).toHaveValue("on");

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByRole("table", { name: "Email and text alert status" })).toBeVisible();
    await page.getByLabel("Staff email updates").selectOption("off");
    await page.getByLabel("Safety text paging").selectOption("off");
    await page.getByRole("button", { name: "Save alert settings" }).click();
    await expect(page.getByText("Email and text alert settings saved.")).toBeVisible();
    await expect.poll(async () => (await db.query("SELECT staff_email,safety_sms FROM channel_setting WHERE institution_id=$1", [f.institution])).rows[0])
      .toEqual({ staff_email: false, safety_sms: false });
  } finally {
    if (before) await db.query("UPDATE channel_setting SET staff_email=$2,safety_sms=$3 WHERE institution_id=$1", [f.institution, before.staff_email, before.safety_sms]);
    else await db.query("DELETE FROM channel_setting WHERE institution_id=$1", [f.institution]);
    await db.end();
  }
});

test("a teacher cannot open the alert settings", async ({ page }) => {
  await signIn(page, "faculty");
  const response = await page.goto(`/admin/channels?institution=${f.institution}&role=faculty`);
  expect(response?.status()).toBe(404);
});
