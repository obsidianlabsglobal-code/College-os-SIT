// covers: AGFT-010
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a project lead adds and removes a reference on a phone and a laptop", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), project = randomUUID(), title = `Antenna study ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state)
      VALUES ($1,$2,$3,(SELECT id FROM "user" WHERE email=$4),$5,'Fictional summary.','approved')`, [f.institution, project, f.department, demoEmail("faculty"), title]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.82" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    const citation = `Fictional, A. (2025). Printed antennas for campus sensors ${tag}.`;
    for (const [width, height] of [[390, 844], [1366, 768]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/growth?institution=${f.institution}&role=faculty`);
      const refs = page.getByRole("region", { name: `References for ${title}` });
      if (width === 390) {
        await refs.locator("summary").click();
        await refs.getByLabel("Citation").fill(citation);
        await refs.getByLabel(/^Web address/).fill("https://example.org/a-very-long-fictional-address-that-should-wrap-on-a-phone-screen");
        await refs.getByRole("button", { name: "Add reference" }).click();
      }
      await expect(refs.getByRole("listitem").filter({ hasText: citation })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await refs.screenshot({ path: info.outputPath(`research-references-${width}.png`) });
    }
    const refs = page.getByRole("region", { name: `References for ${title}` });
    await refs.getByRole("button", { name: "Remove reference" }).click();
    await expect(refs.getByText("No references yet.")).toBeVisible();
    expect((await db.query("SELECT count(*)::int AS n FROM research_reference WHERE institution_id=$1 AND project_id=$2", [f.institution, project])).rows[0].n).toBe(0);
  } finally {
    await db.query("DELETE FROM research_reference WHERE institution_id=$1 AND project_id=$2", [f.institution, project]);
    await db.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2", [f.institution, project]);
    await db.end();
  }
});
