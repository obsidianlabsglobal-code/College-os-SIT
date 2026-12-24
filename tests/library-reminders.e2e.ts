// covers: OP-003, OP-004
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const sizes = [[390, 844], [1366, 768]] as const;
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("the desk sees what is overdue, records a return, and the next person sees the book is ready to collect", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), book = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [admin, student, faculty] = [await id("admin"), await id("student"), await id("faculty")];
    await db.query("INSERT INTO library_item (institution_id,id,title,author,copies,created_by) VALUES ($1,$2,$3,'Fictional Author',1,$4)", [f.institution, book, `Ready ${tag}`, admin]);
    await db.query("INSERT INTO custody_loan (institution_id,book_id,borrower_id,due_on,issued_by) VALUES ($1,$2,$3,current_date-3,$4)", [f.institution, book, student, admin]);
    await db.query("INSERT INTO library_hold (institution_id,book_id,member_id) VALUES ($1,$2,$3)", [f.institution, book, faculty]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.71" });

    await signIn(page, "admin");
    const overdue = page.getByRole("region", { name: "Overdue" }), desk = page.getByRole("region", { name: "Library desk" });
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(`/facilities/desk?institution=${f.institution}&role=admin`);
      await expect(overdue.getByRole("article", { name: `Overdue · Ready ${tag} · Asha Sen` })).toContainText("days late");
      await expect(desk.getByRole("group", { name: "Waiting for a copy" })).toContainText(`Ready ${tag} · Riya Rao`);
      await noOverflow(page, width);
      await overdue.screenshot({ path: info.outputPath(`desk-overdue-${width}.png`) });
    }
    const loan = desk.getByRole("article", { name: `Ready ${tag} · Asha Sen` });
    await loan.getByRole("button", { name: "Record return" }).click();
    await expect(desk.getByRole("group", { name: "Ready to collect" })).toContainText(`Ready ${tag} · Riya Rao`);
    await expect(overdue.getByRole("article", { name: `Overdue · Ready ${tag} · Asha Sen` })).toHaveCount(0);

    await signIn(page, "faculty");
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(`/notifications?institution=${f.institution}&role=faculty`);
      await page.getByRole("link", { name: `Ready to collect at the library desk: Ready ${tag}` }).filter({ visible: true }).first().click();
      await expect(page).toHaveURL(/\/facilities\?.*#my-holds$/);
      await expect(page.getByRole("group", { name: "My holds" })).toContainText("Ready to collect");
      await noOverflow(page, width);
      await page.getByRole("region", { name: "Library" }).screenshot({ path: info.outputPath(`ready-to-collect-${width}.png`) });
    }

    // Nobody came: the desk releases the hold, and the member reads why.
    await signIn(page, "admin");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/facilities/desk?institution=${f.institution}&role=admin`);
    const kept = desk.getByRole("article", { name: `Ready to collect · Ready ${tag} · Riya Rao` });
    await kept.getByText("Release this hold").first().click();
    await kept.getByLabel("Reason (they will see it)").fill("Not collected for a week");
    await noOverflow(page, 390);
    await kept.getByRole("button", { name: "Release this hold" }).click();
    await expect(kept).toHaveCount(0);
    await signIn(page, "faculty");
    await page.goto(`/facilities?institution=${f.institution}&role=faculty`);
    await expect(page.getByRole("group", { name: "Holds the library released" })).toContainText("Not collected for a week");
    await noOverflow(page, 390);
  } finally {
    await db.query("DELETE FROM notification WHERE kind='library_hold' AND entity_id IN (SELECT id FROM library_hold WHERE book_id=$1)", [book]);
    await db.query("DELETE FROM library_hold WHERE book_id=$1", [book]);
    await db.query("DELETE FROM custody_loan WHERE book_id=$1", [book]);
    await db.query("DELETE FROM library_item WHERE id=$1", [book]);
    await db.end();
  }
});
