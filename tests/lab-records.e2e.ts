import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";
import { toStep } from "./support/size";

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

test("a teacher adds an experiment and marks conduct, record and viva; the student sees their own record", async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const clean = async () => {
    await db.query("DELETE FROM lab_experiment_mark WHERE institution_id=$1 AND experiment_id IN (SELECT id FROM lab_experiment WHERE institution_id=$1 AND offering_id=$2)", [f.institution, f.offering]);
    await db.query("DELETE FROM lab_experiment WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]);
    await db.query("DELETE FROM lab_record_scheme WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]);
  };
  try {
    await clean();
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.240.71" });
    await signIn(page, "faculty");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/marks/lab?institution=${f.institution}&role=faculty&offering=${f.offering}`);
    await expect(page.getByText("Default, not confirmed by the college")).toBeVisible();
    await page.getByText("Add an experiment").click();
    await page.getByLabel("Title").fill("Verification of Ohm's law");
    await page.getByRole("button", { name: "Add experiment" }).click();
    await expect(page.getByText("Experiment added")).toBeVisible();
    await page.getByRole("textbox", { name: /Conduct for Asha Sen/ }).fill("11");
    await page.getByRole("button", { name: /Save marks/ }).click();
    await expect(page.locator("p.error[role=alert]")).toContainText("Enter conduct out of 10");
    await page.getByRole("textbox", { name: /Conduct for Asha Sen/ }).fill("8");
    await page.getByRole("textbox", { name: /Record for Asha Sen/ }).fill("9.5");
    await page.getByRole("textbox", { name: /Viva for Asha Sen/ }).fill("4");
    await page.getByRole("button", { name: /Save marks/ }).click();
    await expect(page.getByText("Saved 1 student")).toBeVisible();
    await expect(page.getByRole("table", { name: /Lab record for/ })).toContainText("21.5 of 25");
    await fits(page, 1366);
    await page.screenshot({ path: `${evidence}/lab-teacher-1366.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await fits(page, 390);
    const box = await page.getByRole("textbox", { name: /Conduct for Asha Sen/ }).boundingBox();
    expect(toStep(box!.height)).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: `${evidence}/lab-teacher-390.png`, fullPage: true });

    await signIn(page, "student");
    await page.goto(`/marks/lab?institution=${f.institution}&role=student`);
    await expect(page.getByText("Total 21.5 of 25")).toBeVisible();
    await fits(page, 390);
    await page.screenshot({ path: `${evidence}/lab-student-390.png`, fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.reload();
    await fits(page, 1366);
    await page.screenshot({ path: `${evidence}/lab-student-1366.png`, fullPage: true });
  } finally { await clean(); await db.end(); }
});
