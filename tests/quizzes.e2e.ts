// covers: PL-008
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

const signIn = async (page: Page, alias: string) => {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
};

test("a teacher writes and publishes a practice quiz; a student takes it and reviews the explanations", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const title = `Signals warm-up ${randomUUID().slice(0, 6)}`;
  const course = (role: string) => `/courses/${f.offering}?institution=${f.institution}&role=${role}`;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "faculty");
    await page.goto(course("faculty"));
    const quizzes = page.getByRole("region", { name: "Practice quizzes" });
    await quizzes.getByText("Write a practice quiz").click();
    await quizzes.getByLabel("Quiz title").fill(title);
    const q1 = quizzes.getByRole("group", { name: "Question 1" });
    await q1.getByLabel("Question", { exact: true }).fill("Nyquist rate for a 4 kHz signal?");
    await q1.getByLabel("Option 1", { exact: true }).fill("4 kHz");
    await q1.getByLabel("Option 2", { exact: true }).fill("8 kHz");
    await q1.getByRole("radio", { name: "Option 2 is correct" }).check();
    await q1.getByLabel("Explanation shown after answering").fill("Sample at twice the highest frequency.");
    await quizzes.getByRole("button", { name: "Save draft quiz" }).click();
    await expect(quizzes.getByText("Draft quiz saved.")).toBeVisible();
    await quizzes.getByRole("link", { name: title }).click();
    await expect(page.getByRole("heading", { name: "Answer key" })).toBeVisible();
    await page.getByRole("button", { name: "Publish to the course" }).click();
    await expect(page.getByRole("heading", { name: "Published", exact: true })).toBeVisible();

    await signIn(page, "student");
    await page.goto(course("student"));
    await page.getByRole("region", { name: "Practice quizzes" }).getByRole("link", { name: title }).click();
    await expect(page.getByRole("heading", { name: "Answer every question" })).toBeVisible();
    await expect(page.getByText("Sample at twice the highest frequency.")).toHaveCount(0);
    await page.getByRole("radio", { name: "4 kHz" }).check();
    await page.getByRole("button", { name: "Check my answers" }).click();
    await expect(page.getByRole("heading", { name: "You got 0 of 1" })).toBeVisible();
    await expect(page.getByText("Sample at twice the highest frequency.")).toBeVisible();

    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`quiz-review-${width}.png`), fullPage: true });
    }
    await page.getByRole("link", { name: "Try again" }).click();
    await page.getByRole("radio", { name: "8 kHz" }).check();
    await page.getByRole("button", { name: "Check my answers" }).click();
    await expect(page.getByRole("heading", { name: "You got 1 of 1" })).toBeVisible();
    await page.goto(course("student"));
    await expect(page.getByRole("region", { name: "Practice quizzes" }).getByText("Best 1 of 1")).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Practice quizzes" }).screenshot({ path: info.outputPath(`quiz-course-${width}.png`) });
    }
  } finally {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM practice_quiz WHERE institution_id=$1 AND title=$2", [f.institution, title]);
    for (const { id } of rows) {
      await db.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2", [f.institution, id]);
      await db.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [f.institution, id]);
      await db.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [f.institution, id]);
    }
    await db.end();
  }
});
