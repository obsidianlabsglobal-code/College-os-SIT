// covers: AGFT-002
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a teacher records a question's difficulty and changes it in a new version, on a phone and a laptop", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), topic = `Circuits ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.80" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    for (const [width, height, level] of [[390, 844, "Hard"], [1366, 768, "Easy"]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/questions?institution=${f.institution}&role=faculty`);
      const question = page.getByRole("article", { name: `${topic} question` });
      if (level === "Hard") {
        const add = page.getByRole("region", { name: "Add a question" });
        await add.getByLabel("Topic").fill(topic);
        await add.getByLabel("Question").fill("Find the current through a fictional resistor.");
        await add.getByRole("combobox", { name: /^Difficulty/ }).selectOption({ label: level });
        await add.getByRole("button", { name: "Save question" }).click();
      } else {
        await question.locator("summary").click();
        await question.getByRole("combobox", { name: /^Difficulty/ }).selectOption({ label: level });
        await question.getByRole("button", { name: "Save new version" }).click();
      }
      await expect(question.locator(".tag")).toContainText(`· ${level} ·`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await question.screenshot({ path: info.outputPath(`question-difficulty-${width}.png`) });
    }
    const { rows } = await db.query("SELECT v.version,v.difficulty FROM bank_question_version v JOIN bank_question q ON q.id=v.question_id WHERE q.topic=$1 ORDER BY v.version", [topic]);
    expect(rows).toEqual([{ version: 1, difficulty: "hard" }, { version: 2, difficulty: "easy" }]);
  } finally {
    await db.query("DELETE FROM bank_question_version WHERE question_id IN (SELECT id FROM bank_question WHERE topic=$1)", [topic]);
    await db.query("DELETE FROM bank_question WHERE topic=$1", [topic]);
    await db.end();
  }
});
