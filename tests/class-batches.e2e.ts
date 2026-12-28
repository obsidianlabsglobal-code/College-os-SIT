// covers: FC-003
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("a teacher moves a student into a lab batch from the class list", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), ids = [randomUUID(), randomUUID()];
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [people] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS admin,(SELECT id FROM "user" WHERE email=$2) AS student`,
    [demoEmail("admin"), demoEmail("student")]);
  const prior = (await db.query("SELECT batch_id FROM lab_batch_member WHERE institution_id=$1 AND section_id=$2 AND student_id=$3", [f.institution, f.section, people.student])).rows[0]?.batch_id;
  for (const [n, id] of ids.entries()) await db.query("INSERT INTO lab_batch (institution_id,id,section_id,number,name,created_by) VALUES ($1,$2,$3,$4,$5,$6)",
    [f.institution, id, f.section, 8 + n, `Group ${8 + n} ${tag}`, people.admin]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.182" });
    await signIn(page, "faculty");
    for (const [width, height, n] of [[390, 844, 0], [1366, 768, 1]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/courses/${f.offering}?institution=${f.institution}&role=faculty`);
      const list = page.getByRole("region", { name: "Class list" });
      await expect(list).toContainText("a move applies to every lab course of Section A");
      const visible = list.locator(width < 900 ? ".only-phone" : ".only-laptop");
      const row = width < 900 ? visible.locator("li", { hasText: "Asha Sen" }) : visible.locator("tr", { hasText: "Asha Sen" });
      await row.locator("summary").click();
      await row.getByLabel("Lab batch").selectOption({ label: `Group ${8 + n} ${tag}` });
      await row.getByRole("button", { name: "Save batch for Asha Sen" }).click();
      await expect(row.locator("summary")).toContainText(`Group ${8 + n} ${tag}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await list.screenshot({ path: info.outputPath(`class-batches-${width}.png`) });
    }
    const { rows: [placed] } = await db.query("SELECT batch_id FROM lab_batch_member WHERE institution_id=$1 AND section_id=$2 AND student_id=$3", [f.institution, f.section, people.student]);
    expect(placed.batch_id).toBe(ids[1]);
  } finally {
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, ids]);
    await db.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM lab_batch_member WHERE institution_id=$1 AND batch_id=ANY($2)", [f.institution, ids]);
    if (prior) await db.query(`INSERT INTO lab_batch_member (institution_id,section_id,student_id,batch_id,assigned_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (institution_id,section_id,student_id) DO UPDATE SET batch_id=EXCLUDED.batch_id`, [f.institution, f.section, people.student, prior, people.admin]);
    await db.query("DELETE FROM lab_batch WHERE institution_id=$1 AND id=ANY($2)", [f.institution, ids]);
    await db.end();
  }
});
