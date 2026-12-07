// covers: SA-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

const evidence = "docs/evidence/internal-marks-2026-12-07";
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out" }).isVisible()) await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}
const at = (role: string) => `/marks?institution=${f.institution}&role=${role}${role === "faculty" ? `&offering=${f.offering}` : ""}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a teacher adds IA-1, enters marks from the keyboard and publishes; the student sees them on phone and laptop", async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [neel] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("outsider")]);
  const clean = async () => {
    await db.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2)", [f.institution, f.offering]);
    await db.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]);
    await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'", [f.institution, f.offering, neel.id]);
  };
  try {
    await clean();
    // A second fictional student on the course, so Enter can be seen moving down the grid.
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, f.offering, neel.id]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.240.61" });

    await signIn(page, "faculty");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(at("faculty"));
    await expect(page.getByText("No assessments yet")).toBeVisible();
    await page.getByLabel("Name", { exact: true }).fill("IA-1");
    await page.getByLabel("Out of (maximum marks)").fill("30");
    await page.getByLabel("Weight in internal marks, % (optional)").fill("40");
    await page.getByRole("button", { name: "Add assessment" }).click();
    await expect(page.getByText("Assessment added")).toBeVisible();

    const entry = page.getByRole("region", { name: /IA-1 marks/ });
    await expect(entry).toContainText("Draft");
    const asha = entry.getByRole("textbox", { name: "Marks for Asha Sen" });
    await asha.fill("31");
    await entry.getByRole("button", { name: "Save marks" }).click();
    await expect(entry.getByRole("alert")).toContainText("from 0 to 30");
    await asha.fill("18.5");
    await asha.press("Enter");
    await expect(entry.getByRole("textbox", { name: "Marks for Neel Das" })).toBeFocused();
    await page.keyboard.type("ab");
    await entry.getByRole("button", { name: "Save marks" }).click();
    await expect(entry.getByRole("status")).toContainText("Saved 2 changes");
    await expect(entry).toContainText("Entered 2 of 2 · 1 absent");

    // Drafts stay private until published.
    await signIn(page, "student");
    await page.goto(at("student"));
    await expect(page.getByText("No internal marks have been published yet")).toBeVisible();

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    await entry.getByRole("button", { name: "Publish to students" }).click();
    const dialog = page.getByRole("dialog", { name: "Publish IA-1 marks?" });
    await expect(dialog).toContainText("2 of 2 entered");
    await dialog.getByRole("button", { name: "Publish" }).click();
    await expect(page.getByText("Published. Students on this course")).toBeVisible();
    await expect(entry).toContainText("Published to students");
    await expect(entry.getByRole("button", { name: "Save corrections" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download marks sheet (CSV)" })).toBeVisible();
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty"));
      await expect(entry.getByRole("textbox", { name: "Marks for Asha Sen" })).toHaveValue("18.5");
      await fits(page, width);
      await page.screenshot({ path: `${evidence}/teacher-${width}.png`, fullPage: true });
    }

    await signIn(page, "student");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      await expect(page.getByRole("table", { name: "Internal marks by subject" })).toContainText("18.5 of 30");
      const subject = page.getByRole("article", { name: "Internal marks for Introduction to Programming" });
      await expect(subject).toContainText("IA-1");
      await expect(subject).toContainText("18.5 / 30");
      await fits(page, width);
      await page.screenshot({ path: `${evidence}/student-${width}.png`, fullPage: true });
    }
    expect((await page.request.get(`/marks/export?institution=${f.institution}&role=student&offering=${f.offering}`)).status()).toBe(404);

    await signIn(page, "replacement");
    await page.goto(at("faculty"));
    // Another browser test may give this teacher a class of their own, so check only that this course stays closed to them.
    await expect(page.getByRole("button", { name: "Save marks" })).toHaveCount(0);
    expect((await page.request.get(`/marks/export?institution=${f.institution}&role=faculty&offering=${f.offering}`)).status()).toBe(404);
  } finally {
    await clean();
    await db.end();
  }
});
