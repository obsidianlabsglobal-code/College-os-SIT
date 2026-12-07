// covers: PL-006, PL-015, PL-011, PL-014, PL-007, PL-005, PL-004
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a student keeps goals, flashcards and a shared reflection in My learning at phone and laptop sizes", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.goto(`/learning?institution=${f.institution}&role=student`);
    await expect(page.getByRole("heading", { name: "My learning", level: 1 })).toBeVisible();

    await page.getByText("Add a goal").click();
    await page.getByLabel("Goal", { exact: true }).fill(`Revise sampling ${tag}`);
    await page.getByRole("button", { name: "Add goal" }).click();
    await page.getByText("Plan study time", { exact: true }).click();
    await page.getByLabel("Start time").fill("19:30");
    await page.getByLabel("What you will study").fill(`Network theorems ${tag}`);
    await page.getByLabel("Revise for a goal (optional)").selectOption({ label: `Revise sampling ${tag}` });
    await page.getByRole("button", { name: "Add to plan" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: `Network theorems ${tag}` }).getByText(`Goal: Revise sampling ${tag}`)).toBeVisible();
    await page.getByRole("button", { name: `Mark done: Revise sampling ${tag}` }).click();
    await expect(page.getByRole("button", { name: `Mark done: Revise sampling ${tag}` })).toHaveCount(0);
    await page.getByRole("button", { name: `Done: Network theorems ${tag} at 7:30 pm` }).click();
    await expect(page.getByRole("button", { name: `Done: Network theorems ${tag} at 7:30 pm` })).toHaveCount(0);

    await page.getByText("Add a card").click();
    await page.getByLabel("Deck").fill("Signals");
    await page.getByLabel("Front").fill(`Nyquist rate ${tag}?`);
    await page.getByLabel("Back").fill("Twice the highest frequency.");
    await page.getByRole("button", { name: "Add card" }).click();
    const card = page.getByRole("article", { name: `Card: Nyquist rate ${tag}?` });
    await card.getByText("Show answer").click();
    await card.getByRole("button", { name: "I knew it" }).click();
    await expect(card).toHaveCount(0);

    await page.getByLabel("What went well, what was hard, what you will try next").fill(`Filters made sense ${tag}`);
    await page.getByLabel("Share with my mentor").check();
    await page.getByRole("button", { name: "Save reflection" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: `Filters made sense ${tag}` }).getByText("Shared with your mentor")).toBeVisible();
    await expect(page.getByRole("timer")).toHaveText("25:00");

    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`learning-${width}.png`), fullPage: true });
    }
  } finally {
    const { rows: [u] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
    await db.query("DELETE FROM study_block WHERE institution_id=$1 AND student_id=$2 AND topic LIKE $3", [f.institution, u.id, `%${tag}`]);
    await db.query("DELETE FROM learning_goal WHERE institution_id=$1 AND student_id=$2 AND title LIKE $3", [f.institution, u.id, `%${tag}`]);
    await db.query("DELETE FROM flashcard WHERE institution_id=$1 AND student_id=$2 AND front LIKE $3", [f.institution, u.id, `%${tag}?`]);
    await db.query("DELETE FROM learning_reflection WHERE institution_id=$1 AND student_id=$2 AND body LIKE $3", [f.institution, u.id, `%${tag}`]);
    await db.end();
  }
});
