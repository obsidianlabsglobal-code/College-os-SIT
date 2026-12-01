// covers: PL-016
// The office switches a catalog agent off for the college from the agent studio on a phone, the student sees it marked
// off and cannot run it, the office then switches it back on with a lower daily limit on a laptop, and the principal
// reads the settings without a form. Fictional data only.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, alias: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function noOverflow(page: Page, info: { outputPath(name: string): string }, name: string) {
  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}
const planner = "AGST-001";
const setting = async (db: Client) => (await db.query("SELECT enabled,daily_limit FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2)", [f.institution, planner])).rows[0];

test("the office switches the daily planner off and back on with a daily limit; the student and the principal see it", async ({ page, browser, baseURL }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const before = (await db.query("SELECT enabled,daily_limit,reason,changed_by,changed_at FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2)",
    [f.institution, planner])).rows[0];
  const started = (await db.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0].now;
  if (before) await db.query("DELETE FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2)", [f.institution, planner]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(`/aura/agents?institution=${f.institution}&role=admin`);
    await page.getByRole("link", { name: "Agent studio: how each agent is configured" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Agent studio" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Switch an agent on or off" })).toBeVisible();
    await expect(page.getByText("Every agent is on for this college.")).toBeVisible();
    await noOverflow(page, info, "agent-studio");

    // Phone: switch the daily planner off with a reason.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('select[name="agent"]').selectOption("daily-planner");
    await page.locator('select[name="state"]').selectOption("off");
    await page.locator('textarea[name="reason"]').fill("Paused while the fictional timetable is rebuilt.");
    await page.getByRole("button", { name: "Save agent setting", exact: true }).click();
    await expect(page.getByText("Agent switched off for this college.")).toBeVisible();
    await expect.poll(() => setting(db)).toEqual({ enabled: false, daily_limit: null });
    await page.reload();
    await expect(page.getByText("1 agent is switched off for this college: Daily planner.")).toBeVisible();
    await expect(page.locator("#agent-daily-planner").getByText("Switched off for this college", { exact: true })).toBeVisible();
    await expect(page.locator("#agent-daily-planner").getByText(/Paused while the fictional timetable is rebuilt\./)).toBeVisible();

    // The student sees the agent marked off in the picker and cannot run it.
    const student = await browser.newPage({ baseURL });
    try {
      await student.setViewportSize({ width: 390, height: 844 });
      await signIn(student, "student");
      await student.goto(`/aura/agents?institution=${f.institution}&role=student`);
      await expect(student.getByRole("heading", { name: "Daily planner", exact: true })).toBeVisible();
      await expect(student.getByRole("link", { name: "Daily planner", exact: true })).toHaveCount(0);
      await expect(student.getByText("Switched off for your college", { exact: true }).first()).toBeVisible();
      await student.goto(`/aura/agents/daily-planner?institution=${f.institution}&role=student`);
      await expect(student.getByText(/The office has switched this agent off for your college/)).toBeVisible();
      await expect(student.getByRole("button", { name: "Check now", exact: true })).toBeDisabled();
      await noOverflow(student, info, "agent-switched-off-student");
    } finally { await student.close(); }

    // Laptop: the table shows it off; switch it back on with a lower daily limit.
    await page.setViewportSize({ width: 1366, height: 768 });
    const row = page.getByRole("table", { name: "AURA agents and their configuration" }).getByRole("row").filter({ hasText: "Daily planner" });
    await expect(row.getByRole("cell", { name: "Off", exact: true })).toBeVisible();
    await page.locator('select[name="agent"]').selectOption("daily-planner");
    await page.locator('select[name="state"]').selectOption("on");
    await page.locator('input[name="dailyLimit"]').fill("5");
    await page.locator('textarea[name="reason"]').fill("Back on, five runs a day during the fictional pilot.");
    await page.getByRole("button", { name: "Save agent setting", exact: true }).click();
    await expect(page.getByText("Agent setting saved.")).toBeVisible();
    await expect.poll(() => setting(db)).toEqual({ enabled: true, daily_limit: 5 });
    await page.reload();
    await expect(page.getByText("Every agent is on for this college.")).toBeVisible();
    await expect(row.getByRole("cell", { name: "On · 5 runs a day", exact: true })).toBeVisible();
    await noOverflow(page, info, "agent-studio-limit");
  } finally {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM aura_agent_setting_change WHERE institution_id=$1 AND agent=$2 AND changed_at >= $3",
      [f.institution, planner, started]);
    await db.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [f.institution, rows.map(r => r.id)]);
    await db.query("DELETE FROM aura_agent_setting_change WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, rows.map(r => r.id)]);
    await db.query("DELETE FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2)", [f.institution, planner]);
    if (before) await db.query("INSERT INTO aura_agent_setting (institution_id,agent,enabled,daily_limit,reason,changed_by,changed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [f.institution, planner, before.enabled, before.daily_limit, before.reason, before.changed_by, before.changed_at]);
  }

  // The principal reads the same settings but has no form to change them.
  const principal = await browser.newPage({ baseURL });
  try {
    await signIn(principal, "principal");
    await principal.goto(`/aura/studio?institution=${f.institution}&role=principal`);
    await expect(principal.getByRole("heading", { level: 1, name: "Agent studio" })).toBeVisible();
    await expect(principal.getByText("Only the office can change these settings.")).toBeVisible();
    await expect(principal.getByRole("button", { name: "Save agent setting", exact: true })).toHaveCount(0);
    await noOverflow(principal, info, "agent-studio-principal");
  } finally {
    await principal.close();
    await db.end();
  }
});
