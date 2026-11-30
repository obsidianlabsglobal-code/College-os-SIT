// covers: AGST-005
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the office records a course's credits in the catalog from a phone or a laptop", async ({ page }, info) => {
  const pool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.78" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    for (const [width, height, credits] of [[390, 844, "3"], [1366, 768, "4.5"]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/catalog?institution=${f.institution}&role=admin`);
      const panel = page.getByRole("region", { name: "Credits and prerequisites" });
      const course = panel.getByRole("listitem").filter({ hasText: /^Introduction to Programming/ });
      await course.locator("summary").click();
      await course.getByLabel("Credits").fill(credits);
      await course.getByRole("button", { name: "Save credits and prerequisites" }).click();
      await expect(page.getByRole("table").first().getByRole("row").filter({ hasText: "Introduction to Programming" }).first()).toContainText(`${Number(credits)} credits`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await panel.screenshot({ path: info.outputPath(`course-credits-${width}.png`) });
    }
  } finally {
    await pool.query("UPDATE course SET credits=NULL WHERE institution_id=$1 AND id=$2", [f.institution, f.course]);
    await pool.query("DELETE FROM course_prerequisite WHERE institution_id=$1 AND course_id=$2", [f.institution, f.course]);
    await pool.end();
  }
});
