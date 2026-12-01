// covers: AGST-005
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the office records seats per section in the catalog from a phone or a laptop", async ({ page }, info) => {
  const pool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.79" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    for (const [width, height, seats] of [[390, 844, "60"], [1366, 768, "75"]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/catalog?institution=${f.institution}&role=admin`);
      const panel = page.getByRole("region", { name: "Seats per section" });
      const offering = panel.getByRole("listitem").filter({ hasText: /^Introduction to Programming/ }).first();
      await offering.locator("summary").click();
      await offering.getByLabel("Seats").fill(seats);
      await offering.getByRole("button", { name: "Save seats" }).click();
      await expect(page.getByRole("table").first().getByRole("row").filter({ hasText: "Introduction to Programming" }).first()).toContainText(new RegExp(`of ${seats} seats left`));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await panel.screenshot({ path: info.outputPath(`offering-seats-${width}.png`) });
    }
  } finally {
    await pool.query("UPDATE offering SET seat_limit=NULL WHERE institution_id=$1 AND id=$2", [f.institution, f.offering]);
    await pool.end();
  }
});
