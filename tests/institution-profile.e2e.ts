// covers: ID-011
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the office adds a campus and sets the academic year from a phone, and reads them on a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const name = `Fictional South Campus ${randomUUID().slice(0, 6)}`;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.goto(`/admin?institution=${f.institution}&role=admin&view=college`);
    const college = page.getByRole("region", { name: "Name, logo and date format" });
    await college.getByLabel("Current academic year (like 2026-27)").fill("2026-27");
    await college.getByRole("button", { name: "Save college details" }).click();
    await expect(college.getByText("College details saved.")).toBeVisible();
    await college.getByText("Add a campus").click();
    await college.getByLabel("Campus name").fill(name);
    await college.getByRole("button", { name: "Add campus" }).click();
    await expect(college.getByText(name, { exact: true })).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await college.screenshot({ path: info.outputPath(`college-details-${width}.png`) });
    }
  } finally {
    await db.query("DELETE FROM campus WHERE institution_id=$1 AND name=$2", [f.institution, name]);
    await db.end();
  }
});
