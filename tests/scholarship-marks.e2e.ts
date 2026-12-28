// covers: AD-014, AGST-010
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

test("the office sets a marks minimum, the scheme states the rule and the student sees the marks check on their application", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), name = `Steady results grant ${tag}`;
  const closes = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 20 * 86400000));
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [student] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  const saved = (await db.query("SELECT usn,semester FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, student.id])).rows[0];
  await db.query(`INSERT INTO person_detail (institution_id,account_id,usn,semester) VALUES ($1,$2,$3,4)
    ON CONFLICT (institution_id,account_id) DO UPDATE SET usn=EXCLUDED.usn,semester=EXCLUDED.semester`, [f.institution, student.id, `4SIMK${tag.toUpperCase().replace(/[^A-Z0-9]/g, "0")}`]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.117" });
    await signIn(page, "admin");
    await page.goto(at("admin"));
    const post = page.getByRole("region", { name: "Post a scheme" });
    await expect(post).toContainText("Marks not yet published are not counted.");
    await post.getByLabel("Name").fill(name);
    await post.getByLabel("Offered by").fill("Fictional Education Trust");
    await post.getByLabel("Summary").fill("Support for steady results.");
    await post.getByLabel("Lowest semester").fill("3");
    await post.getByLabel("Highest semester").fill("6");
    await post.getByLabel("Closing date").fill(closes);
    await post.getByLabel("Lowest marks, % (optional)").fill("50");
    await post.getByRole("button", { name: "Post scheme" }).click();
    const posted = page.getByRole("article", { name });
    await expect(posted).toContainText("Published marks of at least 50%");
    await expect(posted).toContainText("0 applications");

    await signIn(page, "student");
    await page.goto(at("student"));
    const scheme = page.getByRole("article", { name });
    await expect(scheme).toContainText("Published marks of at least 50%");
    await expect(page.getByRole("region", { name: "Open schemes" })).toContainText("How marks are checked: NEXUS adds up the student's published assignment results");
    await scheme.getByText("Apply", { exact: true }).click();
    await scheme.getByLabel("Why you are applying").fill("Steady results this year.");
    await scheme.getByRole("button", { name: "Send application" }).click();
    await expect(scheme).toContainText("You have applied.");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      const mine = page.getByRole("region", { name: "My applications" });
      await expect(mine.getByText(/^Published marks of at least 50% \(/).filter({ visible: true }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await mine.screenshot({ path: info.outputPath(`scholarship-marks-student-${width}.png`) });
    }

    await signIn(page, "admin");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("admin"));
      const pending = page.getByRole("article", { name: `Asha Sen, ${name}` });
      await expect(pending.getByText(/^Published marks of at least 50% \(/)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await pending.screenshot({ path: info.outputPath(`scholarship-marks-office-${width}.png`) });
    }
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
