import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

const evidence = "docs/evidence/batch-q-2026-12-07";
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
const file = (role: string) => `/courses/${f.offering}/file?institution=${f.institution}&role=${role}`;

test("the teacher reads the course file, the head signs it off, a student is refused", async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const clean = () => db.query("DELETE FROM course_file_signoff WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]);
  try {
    await clean();
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.240.72" });
    await signIn(page, "faculty");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/courses/${f.offering}?institution=${f.institution}&role=faculty`);
    await page.getByRole("link", { name: "Course file" }).click();
    await expect(page.getByRole("heading", { name: "Course file" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Lesson plan" })).toBeVisible();
    await expect(page.getByText("Not signed off yet")).toBeVisible();
    await expect(page.getByLabel("Sign-off note")).toHaveCount(0);
    await fits(page, 390);
    await page.screenshot({ path: `${evidence}/course-file-teacher-390.png`, fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.reload();
    await fits(page, 1366);
    await page.screenshot({ path: `${evidence}/course-file-teacher-1366.png`, fullPage: true });

    await signIn(page, "student");
    expect((await page.goto(file("student")))!.status()).toBe(404);

    await signIn(page, "hod");
    await page.goto(`/marks?institution=${f.institution}&role=hod`);
    await page.getByRole("region", { name: "Course files" }).getByRole("link").first().click();
    await page.goto(file("hod"));
    await page.getByLabel("Sign-off note").fill("Plan, delivery and marks checked.");
    await page.getByRole("button", { name: "Sign off with today's date" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Sign off" }).click();
    await expect(page.getByText("Sign-off saved with today's date")).toBeVisible();
    await expect(page.getByText("Plan, delivery and marks checked.")).toBeVisible();
    await fits(page, 1366);
    await page.screenshot({ path: `${evidence}/course-file-hod-1366.png`, fullPage: true });
    await page.emulateMedia({ media: "print" });
    await page.screenshot({ path: `${evidence}/course-file-print-1366.png`, fullPage: true });
    await page.emulateMedia({ media: "screen" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await fits(page, 390);
    await page.screenshot({ path: `${evidence}/course-file-hod-390.png`, fullPage: true });
  } finally { await clean(); await db.end(); }
});
