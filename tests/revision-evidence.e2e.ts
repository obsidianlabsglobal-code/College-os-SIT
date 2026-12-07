// covers: PL-006
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a student schedules revision from a weak practice-quiz try and sees it marked improved after a better try, at phone and laptop sizes", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6);
  const title = `Sampling recap ${tag}`;
  const quiz = randomUUID();
  const idOf = async (alias: string) => (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  const [student, faculty] = [await idOf("student"), await idOf("faculty")];
  const learning = `/learning?institution=${f.institution}&role=student`;
  try {
    // A published practice quiz on the student's course, and their own earlier try: 0 of 2.
    await db.query("INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,$5,now())",
      [f.institution, quiz, f.offering, faculty, title]);
    for (const [position, prompt] of [[1, `Nyquist rate ${tag}?`], [2, `Aliasing ${tag}?`]] as const)
      await db.query("INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,$3,$4,$5,0,'Fictional explanation.')",
        [f.institution, quiz, position, prompt, ["Right", "Wrong"]]);
    await db.query("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total) VALUES ($1,$2,$3,'{1,1}',0,2)", [f.institution, quiz, student]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.goto(learning);
    await expect(page.getByRole("heading", { name: "My learning", level: 1 })).toBeVisible();

    await page.getByText("Add a goal").click();
    await page.getByLabel("Goal", { exact: true }).fill(`Pass signals ${tag}`);
    await page.getByRole("button", { name: "Add goal" }).click();
    await expect(page.getByRole("button", { name: `Mark done: Pass signals ${tag}` })).toBeVisible();

    const suggestion = page.getByRole("article", { name: `Suggestion: ${title}` });
    await expect(suggestion.getByText(`You missed 2 of 2 questions in your last try of the practice quiz "${title}"`)).toBeVisible();
    await suggestion.getByText("Schedule revision").click();
    await suggestion.getByLabel("Start time").fill("19:15");
    await suggestion.getByLabel("Revise for a goal (optional)").selectOption({ label: `Pass signals ${tag}` });
    await suggestion.getByRole("button", { name: "Add revision to plan" }).click();
    await expect(suggestion.getByText("Revision added to your plan.")).toBeVisible();
    await expect(suggestion.getByText(/In your plan: .* at 7:15 pm/)).toBeVisible();

    const planned = page.getByRole("listitem").filter({ hasText: `Revise: ${title}` });
    await expect(planned.getByText(`Goal: Pass signals ${tag}`)).toBeVisible();
    await expect(planned.getByText(`Why: You missed 2 of 2 questions in your last try of the practice quiz "${title}"`)).toBeVisible();
    await expect(planned.getByText("Evidence improved")).toHaveCount(0);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`revision-scheduled-${width}.png`), fullPage: true });
    }

    // A better try on the same quiz: the suggestion goes and the planned session reads "Evidence improved".
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/courses/${f.offering}/quizzes/${quiz}?institution=${f.institution}&role=student`);
    await expect(page.getByRole("heading", { name: "Answer every question" })).toBeVisible();
    await page.getByRole("group", { name: `1. Nyquist rate ${tag}?` }).getByRole("radio", { name: "Right" }).check();
    await page.getByRole("group", { name: `2. Aliasing ${tag}?` }).getByRole("radio", { name: "Right" }).check();
    await page.getByRole("button", { name: "Check my answers" }).click();
    await expect(page.getByRole("heading", { name: "You got 2 of 2" })).toBeVisible();

    await page.goto(learning);
    await expect(page.getByRole("heading", { name: "My learning", level: 1 })).toBeVisible();
    await expect(page.getByRole("article", { name: `Suggestion: ${title}` })).toHaveCount(0);
    await expect(planned.getByText("Evidence improved")).toBeVisible();
    await expect(planned.getByText(/2 of 2 right/)).toBeVisible();
    await expect(planned.getByText(`Why: You missed 2 of 2 questions in your last try of the practice quiz "${title}"`)).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`revision-improved-${width}.png`), fullPage: true });
    }
  } finally {
    await db.query("DELETE FROM study_block WHERE institution_id=$1 AND student_id=$2 AND (topic LIKE $3 OR evidence_attempt_id IN (SELECT id FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$4))",
      [f.institution, student, `%${tag}`, quiz]);
    await db.query("DELETE FROM learning_goal WHERE institution_id=$1 AND student_id=$2 AND title LIKE $3", [f.institution, student, `%${tag}`]);
    await db.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [f.institution, quiz]);
    await db.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [f.institution, quiz]);
    await db.end();
  }
});
