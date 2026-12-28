// covers: AD-008
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the office retires an unused course and restores it, on a laptop and a phone", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), course = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [f.institution, course, f.department, `Old Drives ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.63" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/admin?institution=${f.institution}&role=admin&view=subjects`);
      const panel = page.getByRole("region", { name: "Retire or restore a course or section" });
      if (width === 1366) {
        const retire = panel.locator("form").filter({ has: page.getByRole("button", { name: "Retire", exact: true }) });
        await retire.locator("select[name=target]").selectOption({ label: `Course · Old Drives ${tag}` });
        await retire.getByLabel("Reason").fill("Replaced in the new scheme");
        await retire.getByRole("button", { name: "Retire", exact: true }).click();
        await expect(retire.getByRole("status")).toHaveText("Retired. Existing offerings and history are kept.");
        await page.reload();
      }
      await expect(panel.getByText(`Course · Old Drives ${tag} · Retired · Replaced in the new scheme · Mira Bose`)).toBeVisible();
      await expect(page.getByRole("region", { name: "Correct a name" }).locator("option", { hasText: `Old Drives ${tag}` })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await panel.screenshot({ path: info.outputPath(`catalog-retirement-${width}.png`) });
    }
    const panel = page.getByRole("region", { name: "Retire or restore a course or section" });
    const restore = panel.locator("form").filter({ has: page.getByRole("button", { name: "Restore", exact: true }) });
    await restore.getByLabel("Retired record").selectOption({ label: `Course · Old Drives ${tag}` });
    await restore.getByLabel("Reason").fill("Still taught to repeaters");
    await restore.getByRole("button", { name: "Restore", exact: true }).click();
    // The restore form leaves once nothing is retired, so check the kept history instead of its status line.
    await expect(panel.getByText(`Course · Old Drives ${tag} · Restored · Still taught to repeaters · Mira Bose`)).toBeVisible();
  } finally {
    await db.query("DELETE FROM catalog_retirement WHERE institution_id=$1 AND entity_id=$2", [f.institution, course]);
    await db.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [f.institution, course]);
    await db.end();
  }
});
