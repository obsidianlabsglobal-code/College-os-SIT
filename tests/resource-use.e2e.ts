// covers: OP-017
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

test("the office records a month's electricity with its source and corrects it; the principal reads the traceable report", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const [room, tag] = [randomUUID(), randomUUID().slice(0, 6)];
  const building = `Fictional block ${tag}`, meter = `Meter ${tag}`;
  const today = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date());
  const last = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() - 1);
  const month = last.toISOString().slice(0, 7);
  const at = (role: string) => `/sustainability?institution=${f.institution}&role=${role}&month=${month}`;
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room',$4,30)", [f.institution, room, `Room ${tag}`, building]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.194" });
    await signIn(page, "admin");
    await page.goto(at("admin"));
    const record = page.getByRole("region", { name: "Record a figure" });
    await record.getByLabel("Building").selectOption(building);
    await record.getByLabel("Month").fill(month);
    await record.getByLabel("Resource").selectOption("electricity");
    await record.getByLabel("Figure").fill("1200.5");
    await record.getByRole("combobox", { name: /^Source\b/ }).selectOption("meter");
    await record.getByLabel("Meter number or bill reference").fill(meter);
    await record.getByLabel("Reading or bill date").fill(`${month}-05`);
    await record.getByRole("button", { name: "Record figure" }).click();
    await expect(record.getByRole("status")).toContainText("recorded with its source");

    await page.goto(at("admin"));
    const entry = page.getByRole("article", { name: `Entry ${meter}` });
    await expect(entry).toContainText(`Meter reading ${meter}`);
    await entry.getByText("Correct this figure").click();
    await entry.getByLabel("Figure").fill("1250");
    await entry.getByLabel("Reason for the correction").fill("The first figure was mistyped.");
    await entry.getByRole("button", { name: "Record correction" }).click();
    // Wait for the saved correction before leaving the page, so the navigation cannot cancel the submission.
    await expect(page.getByRole("article", { name: `Entry ${meter}` })).toContainText("version 2", { timeout: 15000 });
    await page.goto(at("admin"));
    await expect(page.getByRole("article", { name: `Entry ${meter}` })).toContainText("version 2 · corrected: The first figure was mistyped.");
    await expect(page.getByRole("article", { name: `Entry ${meter}` })).toContainText("Earlier versions (1)");

    await signIn(page, "principal");
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("principal"));
      const total = page.getByRole("region", { name: `${building} Electricity` });
      await expect(total).toContainText("1,250 kWh from 1 entry");
      await expect(total).toContainText(`Meter reading ${meter}`);
      await expect(total).toContainText("Recorded by Mira Bose");
      await expect(page.getByRole("region", { name: "Record a figure" })).toHaveCount(0);
      await expect(total.getByText("Correct this figure")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`resource-use-principal-${width}.png`), fullPage: true });
    }

    await signIn(page, "hod");
    expect((await page.goto(at("hod")))?.status()).toBe(404);
  } finally {
    await db.query("DELETE FROM resource_entry_version WHERE institution_id=$1 AND entry_id IN (SELECT id FROM resource_entry WHERE institution_id=$1 AND building=$2)", [f.institution, building]);
    await db.query("DELETE FROM resource_entry WHERE institution_id=$1 AND building=$2", [f.institution, building]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
    await db.end();
  }
});
