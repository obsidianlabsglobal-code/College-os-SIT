// covers: AD-014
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
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/scholarships?institution=${f.institution}&role=${role}`;

test("the office posts a scheme, a student applies, the office routes it and the principal records the decision", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), name = `Merit support ${tag}`;
  const closes = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 20 * 86400000));
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [student] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  const saved = (await db.query("SELECT usn,semester FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, student.id])).rows[0];
  await db.query(`INSERT INTO person_detail (institution_id,account_id,usn,semester) VALUES ($1,$2,$3,4)
    ON CONFLICT (institution_id,account_id) DO UPDATE SET usn=EXCLUDED.usn,semester=EXCLUDED.semester`, [f.institution, student.id, `4SIE2E${tag.toUpperCase().replace(/[^A-Z0-9]/g, "0")}`]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.116" });
    await signIn(page, "admin");
    await page.goto(at("admin"));
    const post = page.getByRole("region", { name: "Post a scheme" });
    await post.getByLabel("Name").fill(name);
    await post.getByLabel("Offered by").fill("Fictional Education Trust");
    await post.getByLabel("Summary").fill("Tuition support for strong results.");
    await post.getByLabel("Lowest semester").fill("3");
    await post.getByLabel("Highest semester").fill("6");
    await post.getByLabel("Closing date").fill(closes);
    await post.getByRole("button", { name: "Post scheme" }).click();
    await expect(page.getByRole("article", { name })).toContainText("0 applications");

    await signIn(page, "student");
    await page.goto(at("student"));
    const scheme = page.getByRole("article", { name });
    await scheme.getByText("Apply", { exact: true }).click();
    await scheme.getByLabel("Why you are applying").fill("First in my class last semester.");
    await scheme.getByRole("button", { name: "Send application" }).click();
    await expect(scheme).toContainText("You have applied.");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "My applications" }).screenshot({ path: info.outputPath(`scholarships-student-${width}.png`) });
    }

    await signIn(page, "admin");
    await page.goto(at("admin"));
    const pending = page.getByRole("article", { name: `Asha Sen, ${name}` });
    await expect(pending).toContainText("Meets every check");
    await pending.getByLabel("Note for the principal").fill("Statement and record checked.");
    await pending.getByRole("button", { name: "Send to the principal" }).click();
    await expect(pending).toHaveCount(0);

    await signIn(page, "principal");
    await page.goto(at("principal"));
    const decide = page.getByRole("article", { name: `Asha Sen, ${name}` });
    await expect(decide).toContainText("Office note from Mira Bose");
    await decide.getByLabel("Decision").selectOption("awarded");
    await decide.getByLabel("Reason").fill("Strong record and statement.");
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide).toHaveCount(0);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("principal"));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Other applications" }).screenshot({ path: info.outputPath(`scholarships-principal-${width}.png`) });
    }
    await expect(page.getByRole("region", { name: "Other applications" })).toContainText("Leela Varma: Strong record and statement.");
  } finally {
    await db.query(`DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id IN (SELECT id FROM scholarship_scheme WHERE name=$1
      UNION SELECT a.id FROM scholarship_application a JOIN scholarship_scheme s ON s.id=a.scheme_id WHERE s.name=$1))`, [name]);
    await db.query("DELETE FROM scholarship_application WHERE scheme_id IN (SELECT id FROM scholarship_scheme WHERE name=$1)", [name]);
    await db.query("DELETE FROM scholarship_scheme WHERE name=$1", [name]);
    if (saved) await db.query("UPDATE person_detail SET usn=$3,semester=$4 WHERE institution_id=$1 AND account_id=$2", [f.institution, student.id, saved.usn, saved.semester]);
    else await db.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, student.id]);
    await db.end();
  }
});
