// covers: SL-010
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { heightOf } from "./support/size";

async function signIn(page: Page, person: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `no horizontal overflow at ${width} px`).toBe(width);

test("a student sets the date and number format and edits interests from Settings, on phone and laptop", async ({ page }, testInfo) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [student] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  const { rows: [before] } = await db.query("SELECT interests FROM student_profile WHERE institution_id=$1 AND student_id=$2", [f.institution, student.id]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    await page.goto(at("student", "/settings"));
    const format = page.getByLabel("Date and number format");
    await expect(format).toHaveValue("en-IN");
    await expect(format.locator("option[value='en-US']")).toContainText("Nov 30, 2026");
    await format.selectOption("kn-IN");
    await page.getByRole("button", { name: "Save preferences" }).click();
    await expect(page.getByRole("status").first()).toHaveText("Preferences saved.");
    await page.reload();
    await expect(page.getByLabel("Date and number format")).toHaveValue("kn-IN");
    await page.goto(at("student", "/calendar") + "&month=2026-11");
    await expect(page.getByRole("heading", { name: /ನವೆಂಬರ್ 2026/ })).toBeVisible();

    await page.goto(at("student", "/settings"));
    const interests = page.getByRole("region", { name: "Interests" });
    await interests.getByLabel("Your interests").fill("robotics, embedded systems");
    await interests.getByRole("button", { name: "Save interests" }).click();
    await expect(interests.getByRole("status")).toHaveText("Interests saved.");
    await page.goto(at("student", "/profile"));
    await expect(page.getByLabel("Interests", { exact: true })).toHaveValue("robotics, embedded systems");
    await page.goto(at("student", "/settings"));
    for (const button of await page.locator("#main .panel").getByRole("button").all()) if (await button.isVisible()) expect(await heightOf(button)).toBeGreaterThanOrEqual(44);
    await noOverflow(page, 390);
    await page.screenshot({ path: testInfo.outputPath("settings-locale-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });
    await noOverflow(page, 1366);
    await page.screenshot({ path: testInfo.outputPath("settings-locale-1366.png"), fullPage: true });
  } finally {
    await db.query("DELETE FROM account_preference WHERE institution_id=$1 AND account_id=$2", [f.institution, student.id]);
    await db.query("UPDATE student_profile SET interests=$3 WHERE institution_id=$1 AND student_id=$2", [f.institution, student.id, before?.interests ?? ""]);
    await db.end();
  }
});
