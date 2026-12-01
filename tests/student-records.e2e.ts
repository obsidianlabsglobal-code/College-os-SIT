// covers: AD-005
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}

test("the office corrects a student's phone with a reason and the student sees it on their profile", async ({ page }) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.213.51" });
    await signIn(page, "admin");
    await page.goto(`/admin/students?institution=${f.institution}&role=admin`);
    await page.getByLabel("Name, email or USN").fill("Asha");
    await page.getByRole("button", { name: "Find", exact: true }).click();
    await page.getByRole("link", { name: "Asha Sen" }).click();
    await page.getByText("Correct a detail").click();
    await page.getByLabel("Detail").selectOption("phone");
    await page.getByLabel("Correct value").fill("+91 98450 22222");
    await page.getByPlaceholder("e.g. USN typed wrongly at sign-up").fill("Student gave a new number");  // the name-correction form also has a Reason
    await page.getByRole("button", { name: "Save correction" }).click();
    await expect(page.getByRole("region", { name: "Asha Sen" })).toContainText("+91 98450 22222");
    await expect(page.getByRole("region", { name: "Asha Sen" })).toContainText("Student gave a new number");

    await signIn(page, "student");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/profile?institution=${f.institution}&role=student`);
    await expect(page.getByRole("region", { name: "My college record" })).toContainText("Phone +91 98450 22222");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    const { rows: [u] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
    await db.query("DELETE FROM person_detail_change WHERE institution_id=$1 AND account_id=$2", [f.institution, u.id]);
    await db.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, u.id]);
    await db.end();
  }
});

test("a teacher's class list shows the approved college-record name, not the sign-in name", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const id = randomUUID(), word = randomUUID().replace(/[^a-f]/g, "").slice(0, 6) || "abcdef";
  const signInName = `Sneha Joshi ${word}`, corrected = `Sneha Ramesh Joshi ${word}`;
  try {
    const people = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [admin, principal] = [await people("admin"), await people("principal")];
    await db.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, signInName, `${id}@nexus.example.invalid`]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.institution, id]);
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, f.offering, id]);
    // An approved correction, as the office and the principal record it (the request and decision are covered in name-corrections.e2e.ts).
    const { rows: [c] } = await db.query(`INSERT INTO name_correction (institution_id,account_id,old_name,new_name,reason,requested_by,state,decided_by,decided_at,decision_reason)
      VALUES ($1,$2,$3,$4,'Spelling on the admission letter',$5,'approved',$6,now(),'Admission letter checked') RETURNING id`, [f.institution, id, signInName, corrected, admin, principal]);
    await db.query("INSERT INTO record_name (institution_id,account_id,name,correction_id) VALUES ($1,$2,$3,$4)", [f.institution, id, corrected, c.id]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.213.52" });
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "faculty");
    await page.goto(`/courses/${f.offering}?institution=${f.institution}&role=faculty`);
    const list = page.getByRole("region", { name: "Class list" });
    await expect(list.locator("ul.items").getByText(corrected, { exact: true })).toBeVisible();
    await expect(list.getByText(signInName, { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath("class-list-record-name-390.png"), fullPage: true });

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(list.getByRole("table", { name: "Class list with attendance" }).getByRole("cell", { name: corrected })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
    await page.screenshot({ path: info.outputPath("class-list-record-name-1366.png"), fullPage: true });
  } finally {
    await db.query("DELETE FROM record_name WHERE account_id=$1", [id]);
    await db.query("DELETE FROM name_correction WHERE account_id=$1", [id]);
    await db.query("DELETE FROM roster WHERE account_id=$1", [id]);
    await db.query("DELETE FROM membership WHERE account_id=$1", [id]);
    await db.query('DELETE FROM "user" WHERE id=$1', [id]);
    await db.end();
  }
});
