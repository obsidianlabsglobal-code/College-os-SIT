// covers: a student's own results: a failed subject, a second try that clears it, the next year, and a revaluation date
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a student sees what is left to clear, adds a second try and keeps the last date", async ({ page }) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [{ id }] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  const clean = () => db.query("DELETE FROM student_result_entry WHERE institution_id=$1 AND student_id=$2", [f.institution, id]);
  try {
    await clean();
    await db.query("INSERT INTO student_result_entry (institution_id,student_id,semester,course_code,credits,internal_marks,external_marks) VALUES ($1,$2,1,'ZZ101',4,30,10),($1,$2,2,'ZZ201',4,40,40)", [f.institution, id]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.240.91" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    const results = `/results?institution=${f.institution}&role=student`;
    for (const [width, height] of [[390, 844], [1366, 768]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(results);
      await expect(page.getByRole("heading", { name: "Subjects to clear" })).toBeVisible();
      await expect(page.getByText("VTU decides.")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    const after = page.getByRole("region", { name: "Not happy with a result?" });
    await after.getByLabel("Subject").selectOption({ label: "ZZ101 · F" });
    await after.getByRole("button", { name: "See what more marks change" }).click();
    await expect(page.getByRole("table", { name: "What more exam marks change in ZZ101" }).getByRole("row").nth(1)).toContainText("8 marks");
    const day = new Date(Date.now() + 5.5 * 3600_000 + 3 * 86_400_000).toISOString().slice(0, 10);
    await page.getByLabel("Last date in the notice").fill(day);
    await page.getByRole("button", { name: "Save date" }).click();
    await expect(page.getByRole("note")).toContainText("ZZ101");
    await page.getByText("Add your next try").click();
    await page.getByRole("region", { name: "Subjects to clear" }).getByLabel("Exam marks (of 50)").fill("30");
    await page.getByRole("button", { name: "Save try 2" }).click();
    await expect(page.getByText("Saved as your next try. The earlier one is kept.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Subjects to clear" })).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Every try at ZZ101" })).toContainText("Try 1");
  } finally { await clean(); await db.end(); }
});
