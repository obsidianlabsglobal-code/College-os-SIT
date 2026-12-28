// covers: OP-016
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
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const slot = `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 6 * 86400000))}T17:00`;
const due = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 3 * 86400000));
async function fits(page: Page, name: string, info: { outputPath: (p: string) => string }, widths: number[][]) {
  for (const [width, height] of widths) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("a booking, a loaned item and a service request each show their recorded steps to the people who may read them", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), lab = randomUUID(), meter = randomUUID();
  const text = `History bonafide letter ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',40),
      ($1,$4,$5,'equipment','Fictional store',NULL)`, [f.institution, lab, `History lab ${tag}`, meter, `History meter ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.181" });
    await signIn(page, "faculty");
    await page.goto(`/facilities?institution=${f.institution}&role=faculty`);
    const form = page.getByRole("region", { name: "Request a room or lab" });
    await form.getByLabel("Room or lab").selectOption({ label: `History lab ${tag}` });
    await form.getByLabel("Purpose").fill(`Guest talk ${tag}`);
    await form.getByLabel("People expected").fill("25");
    await form.locator("input[name=start]").fill(slot);
    await form.getByRole("button", { name: "Request booking" }).click();
    await expect(page.getByRole("article", { name: `History lab ${tag} · Guest talk ${tag}` })).toContainText("Requested");

    await signIn(page, "student");
    await page.goto(`/requests?institution=${f.institution}&role=student`);
    await page.getByLabel("Purpose and delivery needs").fill(text);
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByRole("article").filter({ hasText: text })).toBeVisible();
    await page.goto(`/facilities?institution=${f.institution}&role=student`);
    await expect(page.getByRole("article", { name: `History lab ${tag} · Guest talk ${tag}` })).toHaveCount(0);

    await signIn(page, "admin");
    await page.goto(`/facilities?institution=${f.institution}&role=admin`);
    const booking = page.getByRole("article", { name: `History lab ${tag} · Guest talk ${tag}` });
    await booking.getByLabel("Reason").fill("Hall is free");
    await booking.getByRole("button", { name: "Record decision" }).click();
    await expect(booking).toContainText("Approved");
    const issue = page.locator("details").filter({ has: page.getByText("Issue a book or equipment") }).locator("form");
    await page.getByText("Issue a book or equipment").click();
    await issue.locator('select[name="item"]').selectOption({ label: `Equipment · History meter ${tag}` });
    await issue.getByLabel("Borrower").selectOption({ label: "Riya Rao" });
    await issue.getByLabel("Due", { exact: true }).fill(due);
    await issue.getByRole("button", { name: "Issue loan" }).click();
    await expect(page.getByRole("article", { name: `History meter ${tag} · Riya Rao` })).toContainText(`Due ${due}`);
    await page.reload();
    await page.setViewportSize({ width: 1366, height: 768 });
    const register = page.getByRole("region", { name: "Equipment register" });
    await register.getByText(`Loans, moves and services of History meter ${tag}`).filter({ visible: true }).click();
    await expect(register.getByText(/Lent · Mira Bose/).filter({ visible: true })).toBeVisible();
    await fits(page, "record-history-office", info, [[390, 844], [1366, 768], [1920, 1080]]);
    await page.goto(`/requests?institution=${f.institution}&role=admin`);
    const queued = page.getByRole("article").filter({ hasText: text });
    await queued.getByRole("button", { name: "Assign" }).click();
    await queued.getByText("History", { exact: true }).click();
    await expect(queued).toContainText("Owner assigned · Mira Bose");

    await signIn(page, "faculty");
    await page.goto(`/facilities?institution=${f.institution}&role=faculty`);
    const mine = page.getByRole("article", { name: `History lab ${tag} · Guest talk ${tag}` });
    await mine.getByText("History", { exact: true }).click();
    await expect(mine).toContainText("Requested · Riya Rao");
    await expect(mine).toContainText("Approved · Mira Bose");
    await fits(page, "record-history-requester", info, [[390, 844], [1366, 768]]);

    await signIn(page, "student");
    await page.goto(`/requests?institution=${f.institution}&role=student`);
    const own = page.getByRole("article").filter({ hasText: text });
    await own.getByText("History", { exact: true }).click();
    await expect(own).toContainText("Submitted · Asha Sen");
    await expect(own).toContainText("Owner assigned");
    await expect(own).not.toContainText("Owner assigned · Mira Bose");
  } finally {
    const ids = (await db.query("SELECT id FROM service_request WHERE institution_id=$1 AND description=$2", [f.institution, text])).rows.map(r => r.id);
    await db.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, ids]);
    await db.query("DELETE FROM service_request WHERE institution_id=$1 AND id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM custody_loan WHERE institution_id=$1 AND resource_id=$2", [f.institution, meter]);
    await db.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2", [f.institution, lab]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id IN ($2,$3)", [f.institution, lab, meter]);
    await db.end();
  }
});
