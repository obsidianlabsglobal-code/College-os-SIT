// covers: LE-003
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/indicators?institution=${f.institution}&role=${role}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("the office proposes cohort indicators, the principal approves them and the cohort board shows them against targets", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  // One indicator set per college: set aside any existing versions and put them back afterwards.
  const sets = (await db.query("SELECT * FROM cohort_indicator_set WHERE institution_id=$1", [f.institution])).rows;
  const indicators = (await db.query("SELECT * FROM cohort_indicator WHERE institution_id=$1", [f.institution])).rows;
  const wipe = async () => {
    await db.query("DELETE FROM cohort_indicator WHERE institution_id=$1", [f.institution]);
    await db.query("DELETE FROM cohort_indicator_set WHERE institution_id=$1", [f.institution]);
  };
  try {
    await wipe();
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.192" });
    await signIn(page, "admin");
    await page.goto(at("admin"));
    await expect(page.getByRole("region", { name: "Approved indicators" })).toContainText("No indicators are approved yet");
    const propose = page.getByRole("region", { name: "Propose indicators" });
    const attendance = propose.getByRole("group", { name: "Attendance", exact: true });
    await attendance.getByLabel("Track attendance").check();
    await attendance.getByLabel("Target (%)").fill("75");
    const below = propose.getByRole("group", { name: "Students below the attainment line" });
    await below.getByLabel("Track students below the attainment line").check();
    await below.getByLabel("Target (%)").fill("20");
    await propose.getByRole("button", { name: "Send to the principal" }).click();
    await expect(page.getByRole("region", { name: /Waiting for the principal/ })).toContainText("Attendance");

    await signIn(page, "principal");
    await page.goto(at("principal"));
    const waiting = page.getByRole("region", { name: /Waiting for the principal/ });
    await waiting.getByLabel("Decision").selectOption("approved");
    await waiting.getByLabel("Reason").fill("Matches the academic plan for this year.");
    await waiting.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("region", { name: "Approved indicators" })).toContainText("Matches the academic plan for this year.");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(at("principal"));
    await fits(page, 390);
    await page.screenshot({ path: info.outputPath("indicators-principal-390.png"), fullPage: true });

    for (const [width, height] of [[1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/overview?institution=${f.institution}&role=principal&all=1`);
      const board = page.getByRole("region", { name: "Cohort progress" });
      await expect(board).toContainText("Section A");
      await expect(board).toContainText("Attendance (target at least 75%)");
      await expect(board).toContainText("Students below the attainment line (target at most 20%)");
      await expect(board).not.toContainText("Average score");
      await expect(page.getByLabel("Indicator definitions")).toContainText("latest record");
      await fits(page, width);
      await page.locator("section", { has: page.getByRole("heading", { name: "Academic progress by cohort" }) }).screenshot({ path: info.outputPath(`cohort-board-${width}.png`) });
    }

    // Department heads and teachers have no access to the indicator set.
    await signIn(page, "hod");
    const denied = await page.goto(at("hod"));
    expect(denied?.status()).toBe(404);
  } finally {
    await wipe();
    for (const [table, rows] of [["cohort_indicator_set", sets], ["cohort_indicator", indicators]] as const)
      for (const row of rows) {
        const cols = Object.keys(row);
        await db.query(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map((_, n) => `$${n + 1}`).join(",")})`, cols.map(c => row[c]));
      }
    await db.end();
  }
});
