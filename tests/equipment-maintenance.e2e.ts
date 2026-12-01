// covers: DH-019
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

test("the office schedules an equipment service and the department head sees it on a phone and a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const id = randomUUID(), name = `Test oscilloscope ${id.slice(0, 6)}`;
  await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional EEE lab')", [f.institution, id, name]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.74" });
    await signIn(page, "admin");
    await page.goto(`/facilities?institution=${f.institution}&role=admin`);
    const panel = page.getByRole("region", { name: "Equipment maintenance" });
    await panel.getByText("Schedule a service").click();
    await panel.getByRole("combobox", { name: /^Equipment/ }).selectOption({ label: `${name} · Fictional EEE lab` });
    await panel.getByLabel("Work to do").fill("Calibrate probes");
    await panel.getByLabel("Service due").fill(day(7));
    await panel.getByRole("button", { name: "Schedule service" }).click();
    await expect(panel.getByText("Calibrate probes").filter({ visible: true }).first()).toBeVisible();

    await signIn(page, "hod");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/facilities?institution=${f.institution}&role=hod`);
      const view = page.getByRole("region", { name: "Equipment maintenance" });
      await expect(view.getByText(`Due ${day(7)}`).filter({ visible: true }).first()).toBeVisible();
      if (width > 1000) await expect(view.getByRole("table", { name: "Equipment maintenance schedule" })).toContainText("Calibrate probes");
      await expect(view.getByRole("button", { name: "Schedule service" })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await view.screenshot({ path: info.outputPath(`equipment-maintenance-${width}.png`) });
    }
  } finally {
    await db.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM equipment_maintenance WHERE resource_id=$1)", [id]);
    await db.query("DELETE FROM equipment_maintenance WHERE resource_id=$1", [id]);
    await db.query("DELETE FROM campus_resource WHERE id=$1", [id]);
    await db.end();
  }
});
