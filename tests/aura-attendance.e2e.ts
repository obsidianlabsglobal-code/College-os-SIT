// covers: AI-001, AI-003, AI-019, SA-008
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { classroom } from "./aura-attendance-support";
import { heightOf } from "./support/size";

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test("a student on a phone asks whether they can miss a class, sees the numbers and opens the subject", async ({ page }, info) => {
  const lookup = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const account = (await lookup.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0].id as string;
  await lookup.end();
  const room = await classroom([{ name: "Fictional Thermodynamics", present: 41, absent: 7, left: 19 }], { endsIn: 25, student: account });
  try {
    await room.session(0, 1, "published", { at: 330, length: 50 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.214.37" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();

    await page.goto(`/aura?institution=${f.institution}&role=student`);
    const question = "can i bunk thermodynmics tmrw?";
    await page.getByLabel("Ask AURA").fill(question);
    await page.getByLabel("Ask AURA").press("Enter");
    const card = page.getByRole("listitem", { name: `Request: ${question}` }).first();
    await expect(card).toContainText("if you miss it you will have 41 of 49, which is 83.7%, below the 85% needed. You would then have to attend the next 5 in a row");
    await expect(card).toContainText("I read \"thermodynmics\" as Fictional Thermodynamics.");
    await expect(card).toContainText("is for your college to decide");
    await expect(card.getByText("Model calls 0 · Tool operations 1")).toBeVisible();
    await noOverflow(page);
    const open = card.getByRole("link", { name: "Open this subject in My academics" });
    expect(await heightOf(open)).toBeGreaterThanOrEqual(44);
    await card.screenshot({ path: info.outputPath("aura-attendance-390.png") });
    await page.setViewportSize({ width: 1366, height: 768 });
    await noOverflow(page);
    await card.screenshot({ path: info.outputPath("aura-attendance-1366.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await open.click();
    await expect(page.locator(`#subject-${room.offerings[0]}`)).toContainText("41 of 48");
    await expect(page.locator(`#subject-${room.offerings[0]}`)).toContainText("85.4%");

    // PR-022: the plain-words page stores a question when it is sent, not each time its address is opened or refreshed.
    const stored = async () => (await room.owner.query("SELECT count(*)::int AS n FROM aura_ask_run WHERE institution_id=$1 AND actor_id=$2 AND question=$3", [f.institution, account, "can i miss thermodynamics tomorrow"])).rows[0].n;
    await page.goto(`/aura/ask?institution=${f.institution}&role=student&q=${encodeURIComponent("can i miss thermodynamics tomorrow")}`);
    await expect(page.getByRole("region", { name: "Your attendance" })).toContainText("41 of 49");
    expect(await stored()).toBe(0);
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByText(/Saved to your question history/)).toBeVisible();
    await expect(page.getByRole("region", { name: "Your attendance" })).toContainText("41 of 49");
    await page.reload();
    await expect(page.getByRole("region", { name: "Your attendance" })).toContainText("41 of 49");
    expect(await stored()).toBe(1);
    await noOverflow(page);
  } finally { await room.done(); }
});
