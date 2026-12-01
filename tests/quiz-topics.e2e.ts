// covers: AGFT-005
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a teacher links a practice-quiz question to a question-bank topic, on a phone and a laptop", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), topic = `Filters ${tag}`, question = randomUUID(), quiz = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [faculty] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
    await db.query("INSERT INTO bank_question (institution_id,id,owner_id,department_id,topic,visibility) VALUES ($1,$2,$3,$4,$5,'private')", [f.institution, question, faculty.id, f.department, topic]);
    await db.query("INSERT INTO bank_question_version (institution_id,question_id,version,prompt,marks) VALUES ($1,$2,1,'Explain a fictional filter.',4)", [f.institution, question]);
    await db.query("INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title) VALUES ($1,$2,$3,$4,$5)", [f.institution, quiz, f.offering, faculty.id, `Filters check ${tag}`]);
    await db.query("INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,1,'Fictional cutoff question',ARRAY['a','b'],0,'Because.')", [f.institution, quiz]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.81" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    for (const [width, height, choice] of [[390, 844, topic], [1366, 768, "Not linked"]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/courses/${f.offering}/quizzes/${quiz}?institution=${f.institution}&role=faculty`);
      const key = page.getByRole("region", { name: "Answer key" });
      await key.getByRole("combobox", { name: /^Question-bank topic/ }).selectOption({ label: choice });
      await key.getByRole("button", { name: "Save topic for question 1" }).click();
      await expect.poll(async () => (await db.query("SELECT topic FROM practice_question_topic WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz])).rows[0]?.topic ?? "Not linked").toBe(choice);
      await page.reload();
      await expect(key.getByRole("combobox", { name: /^Question-bank topic/ })).toHaveValue(choice === "Not linked" ? "" : topic);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await key.screenshot({ path: info.outputPath(`quiz-topic-${width}.png`) });
    }
  } finally {
    await db.query("DELETE FROM practice_question_topic WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=$2", [f.institution, question]);
    await db.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=$2", [f.institution, question]);
    await db.end();
  }
});
