// covers: AI-020, AI-019
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a student tries a failed AURA request once more, and Ask AURA keeps the question with the policy versions it quoted", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 8);
  const { rows: [student] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  // A request that failed reading records, as a broken read leaves it.
  const { rows: [failed] } = await db.query(`INSERT INTO aura_request (institution_id,actor_id,actor_role,nonce,message,route,state,failure,finished_at)
    VALUES ($1,$2,'student',gen_random_uuid(),'My timetable','direct','failed','The records could not be read. Try again.',clock_timestamp()) RETURNING id`, [f.institution, student.id]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.143" });
    await signIn(page, "student");
    const at = `/aura?institution=${f.institution}&role=student`;
    const card = page.locator(`#aura-request-${failed.id}`);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at);
      await expect(card).toContainText("The records could not be read.");
      await noOverflow(page, width);
      await card.screenshot({ path: info.outputPath(`aura-chat-retry-${width}.png`) });
    }
    const retry = card.getByRole("button", { name: "Try once more" });
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(card).toContainText("Asked again once.");
    await page.reload();
    await expect(card).toContainText("Asked again once.");
    await expect(card.getByRole("button", { name: "Try once more" })).toHaveCount(0);

    const question = `How do I get a bonafide letter ${tag}`;
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/aura/ask?institution=${f.institution}&role=student`);
      await page.getByRole("textbox", { name: "Question" }).fill(question);
      await page.getByRole("button", { name: "Ask", exact: true }).click();
      await expect(page.getByText(/Saved to your question history/)).toBeVisible();
      const history = page.getByRole("region", { name: "Your recent questions" });
      await expect(history).toContainText(question);
      await noOverflow(page, width);
      await history.screenshot({ path: info.outputPath(`ask-aura-history-${width}.png`) });
    }
  } finally {
    const ids = (await db.query("SELECT id FROM aura_request WHERE institution_id=$1 AND (id=$2 OR retry_of=$2)", [f.institution, failed.id])).rows.map(r => r.id);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [ids]);
    await db.query("DELETE FROM audit_event WHERE entity_id=ANY($1)", [ids]);
    await db.query("DELETE FROM aura_request WHERE institution_id=$1 AND retry_of=$2", [f.institution, failed.id]);
    await db.query("DELETE FROM aura_request WHERE institution_id=$1 AND id=$2", [f.institution, failed.id]);
    await db.query("DELETE FROM aura_ask_citation WHERE run_id IN (SELECT id FROM aura_ask_run WHERE question LIKE $1)", [`%${tag}`]);
    await db.query("DELETE FROM aura_ask_run WHERE question LIKE $1", [`%${tag}`]);
    await db.end();
  }
});
