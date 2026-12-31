// covers: FC-025
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

// A teacher's yearly appraisal at phone and laptop sizes: off, turned on by the principal, written and sent, approved by the head, accepted, and as it prints.
const evidence = "docs/evidence/appraisal-2026-12-31";
mkdirSync(evidence, { recursive: true });
const at = (role: string) => `/appraisal?institution=${f.institution}&role=${role}`;
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [width, height] of [[390, 844], [1366, 768]]) test(`a yearly appraisal at ${width}px`, async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { "x-forwarded-for": `198.19.223.${width === 390 ? 11 : 12}` } }), page = await context.newPage();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }), tag = randomUUID().slice(0, 6);
  await db.connect();
  const clean = async () => { for (const table of ["teacher_year", "teacher_year_setting"]) await db.query(`DELETE FROM ${table} WHERE institution_id=$1`, [f.institution]); await db.query("DELETE FROM notification WHERE kind IN ('appraisal','decide_appraisal')"); };
  const shot = (name: string) => page.screenshot({ path: `${evidence}/${name}-${width}.png`, fullPage: true });
  try {
    await clean();
    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    await expect(page.getByText("Your college has not started appraisals in College OS.")).toBeVisible();
    await signIn(page, "admin");
    expect((await page.goto(at("admin")))!.status()).toBe(404);
    await signIn(page, "principal");
    await page.goto(at("principal"));
    await shot("off");
    await page.getByRole("button", { name: "Turn on for the college" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Turned on." })).toBeVisible();

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    await expect(page.getByRole("heading", { name: "1. What you did this year" })).toBeVisible();
    await fits(page, width); await shot("teacher");
    await page.locator("[name=word-teaching]").fill(`Taught circuits ${tag}`);
    const target = page.getByRole("group", { name: "Target 1" });
    await target.getByLabel("Target", { exact: true }).fill("One paper");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(target.getByText("Enter how many.")).toBeVisible();
    await target.getByLabel("How many").fill("1");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    await expect(page.locator("[name=word-teaching]")).toHaveValue(`Taught circuits ${tag}`);
    await page.getByRole("button", { name: "Send to your head of department" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sent to your head of department." })).toBeVisible();
    await expect(page.getByRole("button", { name: "Take it back" })).toBeVisible();

    await signIn(page, "hod");
    await page.goto(at("hod"));
    await fits(page, width); await shot("head-list");
    await page.getByRole("link", { name: "Open Riya Rao" }).click();
    await expect(page.getByText(`Taught circuits ${tag}`)).toBeVisible();
    await fits(page, width); await shot("sheet");
    await page.getByRole("button", { name: "Approve and send to the principal" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Approved." })).toBeVisible();

    await signIn(page, "principal");
    await page.goto(at("principal"));
    await page.getByRole("link", { name: "Open Riya Rao" }).click();
    await page.emulateMedia({ media: "print" });
    await expect(page.getByRole("button", { name: "Accept" })).toBeHidden(); await expect(page.getByRole("button", { name: "Print this form" })).toBeHidden();
    await expect(page.getByText(`Taught circuits ${tag}`)).toBeVisible();
    await shot("print");
    await page.emulateMedia({ media: "screen" });
    await page.getByRole("button", { name: "Accept" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Accepted." })).toBeVisible();
  } finally { await clean(); await db.end(); await context.close(); }
});
