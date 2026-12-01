// covers: PL-004, PL-007
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// PL-007 a student edits a card, renames a deck and removes a card; PL-004 downloads the study plan as a calendar file.
for (const [width, height] of [[390, 844], [1366, 768]] as const) test(`a student revises a deck and downloads the plan at ${width} px`, async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6);
  try {
    await page.setViewportSize({ width, height });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.goto(`/learning?institution=${f.institution}&role=student`);
    // Open a disclosure only if it is closed (a saved form may keep it open).
    const open = async (text: string) => {
      const summary = page.locator("summary").filter({ hasText: text }).first();
      if (!await summary.locator("..").evaluate(d => (d as HTMLDetailsElement).open)) await summary.click();
    };

    await open("Plan study time");
    await page.getByLabel("What you will study").fill(`Op-amp circuits ${tag}`);
    await page.getByRole("button", { name: "Add to plan" }).click();
    await expect(page.getByRole("button", { name: `Done: Op-amp circuits ${tag}`, exact: false })).toBeVisible();
    const downloading = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download to your calendar" }).click();
    const file = await (await downloading).path();
    expect(await readFile(file, "utf8")).toContain(`SUMMARY:Study: Op-amp circuits ${tag}`);

    for (const front of [`Gain ${tag}?`, `Slew rate ${tag}?`]) {
      await open("Add a card");
      const adder = page.locator("summary").filter({ hasText: "Add a card" }).locator("..");
      await adder.getByLabel("Deck").fill(`Analog ${tag}`);
      await adder.getByLabel("Front").fill(front);
      await adder.getByLabel("Back").fill("Fictional answer.");
      await page.getByRole("button", { name: "Add card" }).click();
      await expect(page.getByRole("article", { name: `Card: ${front}` })).toBeVisible();
    }
    await open("Edit your decks");
    await open(`Edit card: Gain ${tag}?`);
    const editor = page.locator("summary", { hasText: `Edit card: Gain ${tag}?` }).locator("..");
    await editor.getByLabel("Front").fill(`Closed-loop gain ${tag}?`);
    await page.getByRole("button", { name: `Save card: Gain ${tag}?` }).click();
    await expect(page.getByRole("article", { name: `Card: Closed-loop gain ${tag}?` })).toBeVisible();

    await open("Edit your decks");
    await open(`Rename Analog ${tag}`);
    await page.getByLabel("New deck name").fill(`Analog circuits ${tag}`);
    await page.getByRole("button", { name: `Rename deck Analog ${tag}` }).click();
    await expect(page.getByRole("article", { name: `Card: Slew rate ${tag}?` }).getByText(`Analog circuits ${tag}`)).toBeVisible();

    await open("Edit your decks");
    await open(`Edit card: Slew rate ${tag}?`);
    await page.getByRole("button", { name: `Remove card: Slew rate ${tag}?` }).click();
    await expect(page.getByRole("article", { name: `Card: Slew rate ${tag}?` })).toHaveCount(0);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`learning-revise-${width}.png`), fullPage: true });
  } finally {
    const { rows: [u] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
    await db.query("DELETE FROM study_block WHERE institution_id=$1 AND student_id=$2 AND topic LIKE $3", [f.institution, u.id, `%${tag}`]);
    await db.query("DELETE FROM flashcard WHERE institution_id=$1 AND student_id=$2 AND front LIKE $3", [f.institution, u.id, `%${tag}?`]);
    await db.end();
  }
});
