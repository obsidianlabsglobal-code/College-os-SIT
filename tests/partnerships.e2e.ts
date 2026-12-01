// covers: LE-013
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
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

test("an agreement is recorded, approved and given an owned commitment that its owner closes", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const partner = `Test partner ${randomUUID().slice(0, 6)}`;
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.76" });
    await signIn(page, "admin");
    await page.goto(`/partnerships?institution=${f.institution}&role=admin`);
    await page.getByLabel("Partner").fill(partner);
    await page.getByLabel("Purpose and terms").fill("Summer internships for EEE students");
    await page.getByLabel("Starts").fill(day(0));
    await page.getByLabel("Ends", { exact: true }).fill(day(365));
    await page.getByRole("button", { name: "Send to the principal" }).click();
    await expect(page.getByRole("article", { name: partner })).toContainText("Awaiting the principal");

    await signIn(page, "principal");
    await page.goto(`/partnerships?institution=${f.institution}&role=principal`);
    const card = page.getByRole("article", { name: partner });
    await card.getByLabel("Reason").fill("Signed copy on file");
    await card.getByRole("button", { name: "Record decision" }).click();
    await expect(card).toContainText("Approved · in force");

    await signIn(page, "admin");
    await page.goto(`/partnerships?institution=${f.institution}&role=admin`);
    const approved = page.getByRole("article", { name: partner });
    await approved.getByText("Assign a responsibility").click();
    await approved.getByLabel("Commitment").fill("Place six students");
    await approved.getByLabel("Responsible").selectOption({ label: "Riya Rao" });
    await approved.getByLabel("Due").fill(day(30));
    await approved.getByRole("button", { name: "Assign", exact: true }).click();
    await expect(approved.getByRole("list", { name: `Responsibilities for ${partner}` })).toContainText("Place six students");

    await signIn(page, "faculty");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/partnerships?institution=${f.institution}&role=faculty`);
      await expect(page.getByRole("region", { name: "Open commitments" }).getByText("Place six students").filter({ visible: true }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`partnerships-${width}.png`), fullPage: true });
    }
    await page.getByRole("article", { name: partner }).getByRole("button", { name: "Mark done" }).click();
    await expect(page.getByRole("article", { name: partner }).getByText("Done", { exact: true })).toBeVisible();
    await signIn(page, "student");
    expect((await page.goto(`/partnerships?institution=${f.institution}&role=student`))?.status()).toBe(404);
  } finally {
    const ids = "SELECT id FROM partnership_agreement WHERE partner=$1";
    await db.query(`DELETE FROM audit_event WHERE entity_id IN (${ids}) OR entity_id IN (SELECT id FROM partnership_responsibility WHERE agreement_id IN (${ids}))`, [partner]);
    await db.query(`DELETE FROM partnership_responsibility WHERE agreement_id IN (${ids})`, [partner]);
    await db.query("DELETE FROM partnership_agreement WHERE partner=$1", [partner]);
    await db.end();
  }
});
