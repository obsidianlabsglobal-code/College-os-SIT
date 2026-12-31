import "../scripts/environment";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// One student on one page: opened in one tap from the mentor's list, the student's own from the menu, and at most two sheets of A4 on paper. Fictional data.
const q = (role: string) => `institution=${f.institution}&role=${role}`;
async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

for (const [n, viewport] of [{ width: 390, height: 844 }, { width: 1366, height: 768 }].entries()) test(`one-page record at ${viewport.width}px`, async ({ page, browserName }) => {
  await page.setViewportSize(viewport);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.226.${n + 1}` });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }), id = randomUUID();
  await db.connect();
  const account = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
  const [riya, asha, admin] = [await account("faculty"), await account("student"), await account("admin")];
  const before = (await db.query("UPDATE mentor_assignment SET ended_at=now() WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL RETURNING id", [f.institution, asha])).rows.map(r => r.id);
  await db.query("INSERT INTO mentor_assignment (institution_id,id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$4,$5)", [f.institution, id, riya, asha, admin]);
  try {
    await signIn(page, "faculty");
    await page.goto(`/mentoring?${q("faculty")}`);
    await page.getByRole("region", { name: "Asha Sen" }).getByRole("link", { name: "Open the record" }).click();
    await expect(page.getByRole("heading", { name: "Asha Sen", level: 1 })).toBeVisible();
    for (const name of ["What needs attention", "Subjects this semester", "Meetings with the mentor"]) await expect(page.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByRole("button", { name: "Print this page" })).toBeVisible();
    await noOverflow(page);
    if (browserName === "chromium") {
      const sheets = (await page.pdf({ preferCSSPageSize: true })).toString("latin1").match(/\/Type\s*\/Page(?!s)/g)?.length ?? 0;
      expect(sheets).toBeGreaterThan(0);
      expect(sheets).toBeLessThanOrEqual(2);
    }
    expect((await page.goto(`/mentoring/record/${riya}?${q("faculty")}`))!.status()).toBe(404);

    await signIn(page, "student");
    await page.goto(`/mentoring/record?${q("student")}`);
    await expect(page).toHaveURL(/\/mentoring\/record\/me/);
    await expect(page.getByRole("heading", { name: "My record", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Library books" })).toBeVisible();
    await noOverflow(page);
    expect((await page.goto(`/mentoring/record/${riya}?${q("student")}`))!.status()).toBe(404);
  } finally {
    await db.query("DELETE FROM mentor_assignment WHERE id=$1", [id]);
    if (before.length) await db.query("UPDATE mentor_assignment SET ended_at=NULL WHERE id=ANY($1)", [before]);
    await db.end();
  }
});
