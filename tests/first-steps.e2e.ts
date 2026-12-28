// covers: ID-019
// "Got it, hide this" on a teacher's Start here card hides it for good; the Student approvals menu link shows a teacher how
// many students wait for them.
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { menuLink } from "./workspace-navigation";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { heightOf } from "./support/size";

test("a teacher hides Start here for good and sees the waiting-approvals badge", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const waiting = `first-steps-e2e-${randomUUID()}`;
  const teacher = (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")])).rows[0].id;
  const hidden = "SELECT a.id FROM audit_event a JOIN membership m ON m.id=a.entity_id WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND a.action='guide.first_steps_hidden'";
  const clear = async () => {
    await db.query(`DELETE FROM job WHERE event_id IN (${hidden})`, [f.institution, teacher]);
    await db.query(`DELETE FROM audit_event WHERE id IN (${hidden})`, [f.institution, teacher]);
    await db.query("DELETE FROM guide_first_steps WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [f.institution, teacher]);
  };
  await clear();
  // The card also retires once the teacher has published a notice; earlier tests may have, so unpublish those for this test only.
  const notices = (await db.query("SELECT id, published_at AS at FROM notice WHERE institution_id=$1 AND author_id=$2 AND author_role='faculty' AND published_at IS NOT NULL",
    [f.institution, teacher])).rows as { id: string; at: Date }[];
  await db.query("UPDATE notice SET published_at=NULL WHERE id=ANY($1)", [notices.map(n => n.id)]);
  await db.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [waiting, "Fictional waiting student", `${waiting}@nexus.example.invalid`]);
  await db.query("INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,'Fictional waiting student','FSE2E0001',3,$3,$4)",
    [f.institution, waiting, f.section, f.term]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.191" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    const today = `/?institution=${f.institution}&role=faculty`;
    for (const [width, height] of [[390, 844], [1366, 768]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(today);
      await expect(await menuLink(page, "Student approvals")).toHaveAccessibleDescription(/\d+ waiting/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`first-steps-badge-${width}.png`) });
    }
    await page.goto(today);
    const start = page.getByRole("region", { name: /Start here/ });
    await expect(start).toBeVisible();
    await start.getByText("New here? Your first three steps").click();
    const hide = start.getByRole("button", { name: "Got it, hide this" });
    expect(await heightOf(hide)).toBeGreaterThanOrEqual(44);
    await hide.click();
    await expect(start).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("region", { name: /Start here/ })).toHaveCount(0);
    expect((await db.query(hidden, [f.institution, teacher])).rowCount).toBe(1);
  } finally {
    for (const n of notices) await db.query("UPDATE notice SET published_at=$2 WHERE id=$1", [n.id, n.at]);
    await clear();
    await db.query("DELETE FROM signup_request WHERE account_id=$1", [waiting]);
    await db.query('DELETE FROM "user" WHERE id=$1', [waiting]);
    await db.end();
  }
});
