// covers: FC-008
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;

test("a teacher aligns a question to an approved outcome and composes a draft that states marks per outcome", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), outcome = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
      SELECT $1,$2,$3,'CO97',$4,'approved',(SELECT id FROM "user" WHERE email=$5),(SELECT id FROM "user" WHERE email=$6),'Fictional'`,
    [f.institution, outcome, f.course, `Trace loops ${tag}`, demoEmail("faculty"), demoEmail("hod")]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.107" });
    await signIn(page, "faculty");
    await page.goto(at("faculty", "/questions"));
    const add = page.getByRole("region", { name: "Add a question" });
    await add.getByLabel("Topic").fill(`Loops ${tag}`);
    await add.getByLabel("Question").fill("Trace this loop and give its output.");
    await add.getByLabel("Marks").fill("4");
    await add.getByLabel(`Introduction to Programming · CO97: Trace loops ${tag}`).check();
    await add.getByRole("button", { name: "Save question" }).click();
    const question = page.getByRole("article", { name: `Loops ${tag} question` });
    await expect(question).toContainText("Assesses Introduction to Programming CO97");

    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty", "/questions"));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("article", { name: `Loops ${tag} question` }).screenshot({ path: info.outputPath(`question-outcome-${width}.png`) });
    }

    const compose = page.getByRole("region", { name: "Build a draft assignment" });
    await compose.getByLabel("Course").selectOption({ index: 1 });
    await compose.getByLabel("Title").fill(`Aligned quiz ${tag}`);
    const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 10 * 86400000)) + "T17:00";
    await compose.getByLabel(/^Deadline/).fill(deadline);
    await compose.getByLabel(`Loops ${tag} · v1 · 4 marks · CO97`).check();
    await compose.getByRole("button", { name: "Create draft assignment" }).click();
    await expect(page.getByText("Outcome coverage: CO97 4 marks")).toBeVisible();
    await page.screenshot({ path: info.outputPath("question-outcome-draft-1366.png"), fullPage: true });
  } finally {
    await db.query("DELETE FROM assessment_outcome WHERE course_outcome_id=$1", [outcome]);
    await db.query("DELETE FROM assignment WHERE title=$1", [`Aligned quiz ${tag}`]);
    await db.query("DELETE FROM bank_question_version WHERE question_id IN (SELECT id FROM bank_question WHERE topic=$1)", [`Loops ${tag}`]);
    await db.query("DELETE FROM bank_question WHERE topic=$1", [`Loops ${tag}`]);
    await db.query("DELETE FROM course_outcome WHERE id=$1", [outcome]);
    await db.end();
  }
});
