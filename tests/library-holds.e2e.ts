// covers: OP-004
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
const at = (role: string, q: string) => `/facilities?institution=${f.institution}&role=${role}&q=${q}`;

test("a teacher waits for a borrowed book, and the borrower can renew once nobody is waiting", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), book = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [admin] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
    const { rows: [student] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
    await db.query("INSERT INTO library_item (institution_id,id,title,author,copies,created_by) VALUES ($1,$2,$3,'Fictional Author',1,$4)", [f.institution, book, `Machines ${tag}`, admin.id]);
    await db.query("INSERT INTO custody_loan (institution_id,book_id,borrower_id,due_on,issued_by) VALUES ($1,$2,$3,current_date+5,$4)", [f.institution, book, student.id, admin.id]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.61" });

    await signIn(page, "faculty");
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty", tag));
      const title = page.getByRole("article", { name: `Machines ${tag}` });
      if (width === 1366) {
        await title.getByRole("button", { name: "Place hold" }).click();
        await expect(page.getByRole("region", { name: "Library" }).getByRole("status")).toHaveText("You are on the waiting list.");
        await page.reload();
      }
      await expect(page.getByRole("group", { name: "My holds" })).toContainText("Next in line");
      await expect(title.getByRole("button", { name: "Cancel hold" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Library" }).screenshot({ path: info.outputPath(`library-holds-${width}.png`) });
    }

    await signIn(page, "admin");
    await page.goto(at("admin", tag));
    await expect(page.getByRole("group", { name: "Holds waiting" })).toContainText("Riya Rao");

    await signIn(page, "student");
    await page.goto(at("student", tag));
    const loan = page.getByRole("article", { name: `Machines ${tag} · Asha Sen` });
    await expect(loan).toBeVisible();
    await expect(loan.getByRole("button", { name: "Renew for 14 days" })).toHaveCount(0);

    await signIn(page, "faculty");
    await page.goto(at("faculty", tag));
    await page.getByRole("article", { name: `Machines ${tag}` }).getByRole("button", { name: "Cancel hold" }).click();
    await expect(page.getByRole("region", { name: "Library" }).getByRole("status")).toHaveText("Hold cancelled.");

    await signIn(page, "student");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(at("student", tag));
    const renewing = page.getByRole("article", { name: `Machines ${tag} · Asha Sen` });
    const due = await renewing.getByText(/^Due /).textContent();
    await renewing.getByRole("button", { name: "Renew for 14 days" }).click();
    // A loan renews once, so the button (and its form's message) goes away and the new due date is the confirmation.
    await expect(renewing.getByRole("button", { name: "Renew for 14 days" })).toHaveCount(0);
    await expect(renewing.getByText(/^Due /)).not.toHaveText(due!);
    await page.getByRole("region", { name: "My loans" }).screenshot({ path: info.outputPath("library-renew-390.png") });
  } finally {
    await db.query("DELETE FROM library_hold WHERE institution_id=$1 AND book_id=$2", [f.institution, book]);
    await db.query("DELETE FROM custody_loan WHERE institution_id=$1 AND book_id=$2", [f.institution, book]);
    await db.query("DELETE FROM library_item WHERE institution_id=$1 AND id=$2", [f.institution, book]);
    await db.end();
  }
});
