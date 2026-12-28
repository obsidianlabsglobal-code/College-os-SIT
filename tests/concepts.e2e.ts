// covers: SA-019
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
const at = (role: string) => `/outcomes?institution=${f.institution}&role=${role}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a teacher tags practice questions with a concept and the student sees their own concept evidence with its limits", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const [outcome, quiz, tag] = [randomUUID(), randomUUID(), randomUUID().slice(0, 6)];
  const [title, concept] = [`Concept practice ${tag}`, `Loops ${tag}`];
  try {
    const { rows: [riya] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
    const { rows: [dev] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("hod")]);
    await db.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
      VALUES ($1,$2,$3,'CO96',$4,'approved',$5,$6,'Fictional approval')`, [f.institution, outcome, f.course, `Write iterative programs ${tag}`, riya.id, dev.id]);
    await db.query(`INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,$5,now())`, [f.institution, quiz, f.offering, riya.id, title]);
    for (const n of [1, 2]) await db.query(`INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation)
      VALUES ($1,$2,$3,$4,ARRAY['Right','Wrong'],0,'Fictional explanation')`, [f.institution, quiz, n, `Fictional loop question ${n}`]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.191" });
    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const concepts = page.getByRole("region", { name: "Concepts", exact: true });
    await concepts.getByText("Add a concept", { exact: true }).click();
    const add = concepts.locator("details").filter({ hasText: "Add a concept" });
    await add.getByLabel("Course outcome").selectOption(outcome);
    await add.getByLabel("Concept", { exact: true }).fill(concept);
    await add.getByRole("button", { name: "Add concept" }).click();
    await expect(concepts).toContainText(`Introduction to Programming · CO96 · ${concept}`);
    for (const n of [1, 2]) {
      await page.goto(at("faculty"));
      const question = page.getByRole("article", { name: `${title} question ${n}` });
      await question.getByLabel("Concept").selectOption({ label: `CO96 · ${concept}` });
      await question.getByRole("button", { name: "Tag question" }).click();
      await expect(question.getByRole("button", { name: `Untag ${concept}` })).toBeVisible();
    }

    await signIn(page, "student");
    await page.goto(`/courses/${f.offering}/quizzes/${quiz}?institution=${f.institution}&role=student`);
    await page.locator("input[name=a0][value='0']").check();
    await page.locator("input[name=a1][value='1']").check();
    await page.getByRole("button", { name: "Check my answers" }).click();
    await expect(page.locator("#result")).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      const evidence = page.getByRole("region", { name: "Concept evidence from practice" });
      await expect(evidence).toContainText("not a grade");
      await expect(evidence).toContainText("no per-question marks");
      await expect(evidence).toContainText(concept);
      await expect(evidence).toContainText("1 of 2 correct (50%)");
      await expect(evidence).toContainText(title);
      await fits(page, width);
      await evidence.screenshot({ path: info.outputPath(`concepts-student-${width}.png`) });
    }

    // Another student's page never shows this student's practice.
    await signIn(page, "outsider");
    await page.goto(at("student"));
    await expect(page.getByRole("region", { name: "Concept evidence from practice" })).not.toContainText(concept);
    // A teacher who does not teach the course cannot add concepts or tag its questions.
    await signIn(page, "replacement");
    await page.goto(at("faculty"));
    await expect(page.getByText("Add a concept", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("article", { name: `${title} question 1` })).toHaveCount(0);
  } finally {
    await db.query("DELETE FROM practice_question_concept WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM course_concept WHERE institution_id=$1 AND course_outcome_id=$2", [f.institution, outcome]);
    await db.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=$2", [f.institution, outcome]);
    await db.end();
  }
});
