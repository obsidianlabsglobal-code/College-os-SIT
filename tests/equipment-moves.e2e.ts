// covers: OP-005
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the office records a new place for equipment and sees the move history on a phone and a laptop", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), meter = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','EEE store')", [f.institution, meter, `Analyser ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.62" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/facilities?institution=${f.institution}&role=admin`);
    const panel = page.getByRole("region", { name: "Equipment status" });
    await panel.getByText("Move equipment").click();
    await panel.getByLabel("Equipment").selectOption({ label: `Analyser ${tag} · EEE store` });
    await panel.getByLabel("New location").fill("High voltage lab");
    await panel.getByLabel("Reason").fill("Transformer practical");
    await panel.getByRole("button", { name: "Record new location" }).click();
    await expect(panel.getByRole("status")).toHaveText("New location recorded.");
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/facilities?institution=${f.institution}&role=admin`);
      await expect(page.getByRole("group", { name: "Recent moves" })).toContainText(`Analyser ${tag} · EEE store → High voltage lab`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Equipment status" }).screenshot({ path: info.outputPath(`equipment-moves-${width}.png`) });
    }
  } finally {
    await db.query("DELETE FROM equipment_move WHERE institution_id=$1 AND resource_id=$2", [f.institution, meter]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, meter]);
    await db.end();
  }
});
