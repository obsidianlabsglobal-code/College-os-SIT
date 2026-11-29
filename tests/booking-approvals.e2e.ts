// covers: OP-014
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the supervising teacher sees a student's lab request waiting for them and sends it to the office", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), lab = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [student, teacher] = [await id("student"), await id("faculty")];
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, lab, `Lab ${tag}`]);
    await db.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,supervisor_id,purpose,slot)
      VALUES ($1,$2,$3,$4,$5,tstzrange(now()+interval '2 days',now()+interval '2 days 1 hour'))`, [f.institution, lab, student, teacher, `Inverter test ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.65" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/facilities?institution=${f.institution}&role=faculty`);
      const request = page.getByRole("article", { name: `Lab ${tag} · Inverter test ${tag}` });
      await expect(request).toContainText("Waiting for the supervising teacher, then the office.");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await request.screenshot({ path: info.outputPath(`booking-endorse-${width}.png`) });
    }
    const request = page.getByRole("article", { name: `Lab ${tag} · Inverter test ${tag}` });
    await request.getByLabel("Reason").fill("I will supervise");
    await request.getByRole("button", { name: "Send to the office" }).click();
    await expect(request).toContainText("Supervisor: I will supervise");
    await expect(request).not.toContainText("Waiting for the supervising teacher");
  } finally {
    await db.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2", [f.institution, lab]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, lab]);
    await db.end();
  }
});
