// covers: ID-012
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the office compares an outside student list and reads the outcome counts on a phone and a laptop", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6).toUpperCase();
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  let run: string | undefined;
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.78" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/admin/roster-import?institution=${f.institution}&role=admin`);
    await page.getByRole("link", { name: "Compare an outside student list with NEXUS" }).click();
    await expect(page.getByRole("heading", { name: "Compare an outside student list" })).toBeVisible();
    await page.getByLabel("Where the list came from").fill("VTU student list (fictional)");
    await page.getByLabel("Authorized by (name and post)").fill("Fictional Registrar");
    // One of the college's students (with a USN the college may not hold yet) and one the college does not have.
    await page.getByLabel("Or paste the list").fill(["usn,name,email",
      `4RC${tag}01,Asha Sen,${demoEmail("student")}`, `4RC${tag}02,Outside Only ${tag},outside-${tag.toLowerCase()}@nexus.example.invalid`].join("\n"));
    await page.getByRole("button", { name: "Compare with NEXUS" }).click();
    await expect(page.getByRole("heading", { name: "Comparison with VTU student list (fictional)" })).toBeVisible();
    run = new URL(page.url()).searchParams.get("run") ?? undefined;
    await expect(page.getByText("2 rows in the outside list")).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/admin/reconcile?institution=${f.institution}&role=admin&run=${run}&show=only_outside`);
      const counts = page.getByRole("definition");
      const count = async (label: string) => Number(await page.locator(".metrics > div", { hasText: label }).locator("dd").textContent());
      await expect(counts.first()).toBeVisible();
      expect(await count("Only in the outside list")).toBe(1);
      expect(await count("Same in both") + await count("Details differ")).toBe(1);
      const rows = width < 880 ? page.getByRole("list", { name: "Only in the outside list rows" }) : page.getByRole("region", { name: "Only in the outside list table" });
      await expect(rows).toContainText(`Outside Only ${tag}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`import-reconciliation-${width}.png`), fullPage: true });
    }
  } finally {
    if (run) {
      await owner.query("DELETE FROM import_reconciliation_row WHERE institution_id=$1 AND run_id=$2", [f.institution, run]);
      await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [f.institution, run]);
      await owner.query("DELETE FROM import_reconciliation WHERE institution_id=$1 AND id=$2", [f.institution, run]);
    }
    await owner.end();
  }
});
