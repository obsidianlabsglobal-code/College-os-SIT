// covers: LE-011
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
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

test("the office drafts a plan, the principal approves it, and an action delivering its goal is measured against it", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const title = `Test plan ${randomUUID().slice(0, 6)}`, goal = "Faster feedback on assignments", action = `Test plan action ${randomUUID().slice(0, 6)}`;
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.11" });
    await signIn(page, "admin");
    await page.goto(`/improvement/plans?institution=${f.institution}&role=admin`);
    const draft = page.getByRole("region", { name: "Draft a plan" });
    await draft.getByLabel("Plan title").fill(title);
    await draft.getByLabel("Purpose").fill("Students receive marked work sooner");
    await draft.getByLabel("Starts").fill(day(0));
    await draft.getByLabel("Ends").fill(day(120));
    const first = draft.getByRole("group", { name: "Goal 1" });
    await first.getByLabel("Goal", { exact: true }).fill(goal);
    await first.getByLabel("Target", { exact: true }).fill("Marks returned within 10 days");
    await draft.getByRole("button", { name: "Send to the principal" }).click();
    await expect(page.getByRole("article", { name: title, exact: true })).toContainText("Awaiting the principal");

    await signIn(page, "principal");
    await page.goto(`/improvement/plans?institution=${f.institution}&role=principal`);
    const decide = page.getByRole("article", { name: `Decide ${title}` });
    await expect(decide).toContainText("Version 1");
    // Returning without a reason is refused; approving records the decision.
    await decide.getByLabel("Decision").selectOption({ label: "Return for changes" });
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide.getByRole("alert")).toContainText("Give a reason for returning the plan.");
    await decide.getByLabel("Decision").selectOption({ label: "Approve" });
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("article", { name: title, exact: true })).toContainText("Approved · in its period");

    await page.goto(`/improvement?institution=${f.institution}&role=principal`);
    const create = page.getByRole("region", { name: "New institution action" });
    await create.getByLabel("Action", { exact: true }).fill(action);
    await create.getByLabel("How success is measured").fill("Median days to return marks");
    await create.getByLabel("Owner").selectOption({ label: "Dev Iyer · Department head" });
    await create.getByLabel("Due").fill(day(30));
    await create.getByLabel("Plan goal it delivers").selectOption({ label: `${title} · Goal 1: ${goal}` });
    await create.getByRole("button", { name: "Create action" }).click();
    await expect(page.getByRole("article", { name: action })).toContainText(`Plan: ${title} · Goal 1: ${goal}`);

    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/improvement/plans?institution=${f.institution}&role=principal`);
      const plan = page.getByRole("article", { name: title, exact: true });
      await expect(plan.getByLabel(`Progress on ${title}`)).toContainText("Actions1");
      if (width > 1000) await expect(plan.getByRole("table", { name: `Goals and progress for ${title}` })).toContainText(goal);
      else await expect(plan.getByRole("list", { name: `Goals of ${title}` })).toContainText("1 actions");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`improvement-plans-${width}.png`), fullPage: true });
    }

    await signIn(page, "faculty");
    await page.goto(`/improvement/plans?institution=${f.institution}&role=faculty`);
    await expect(page.getByRole("article", { name: title, exact: true })).toHaveCount(0);
    await signIn(page, "student");
    expect((await page.goto(`/improvement/plans?institution=${f.institution}&role=student`))?.status()).toBe(404);
  } finally {
    const plans = "SELECT id FROM improvement_plan WHERE title=$1";
    await db.query(`DELETE FROM audit_event WHERE entity_id IN (${plans}) OR entity_id IN (SELECT id FROM improvement_action WHERE title=$2)`, [title, action]);
    await db.query("DELETE FROM improvement_action WHERE title=$1", [action]);
    await db.query(`DELETE FROM improvement_plan_goal WHERE plan_id IN (${plans})`, [title]);
    await db.query("DELETE FROM improvement_plan WHERE title=$1", [title]);
    await db.end();
  }
});
