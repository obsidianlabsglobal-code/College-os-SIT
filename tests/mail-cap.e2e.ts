// covers: AD-002, AD-023
// The office's view of the email limit on Email and text alerts, and its in-app notice when email reaches the limit,
// on a phone and a laptop. Fictional data only; the server has no real provider and, in local test mode, no limit, so the
// page says so. The counting, the warnings at 80% and at the cap, and the sign-in message are covered by
// tests/mail-cap.test.ts. Not run on the build computer: Chromium is blocked there.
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

test("the office sees the email limit and its notice when email reaches the limit, on a phone and a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const started = (await db.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0].now;
  const saved = (await db.query("SELECT * FROM mail_limit_notice WHERE institution_id=$1", [f.institution])).rows;
  try {
    // Email reaches today's limit: the same database function the worker and the sign-in page call.
    await db.query("DELETE FROM mail_limit_notice WHERE institution_id=$1", [f.institution]);
    await db.query("SELECT mail_limit_notify('day')");

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(`/overview?institution=${f.institution}&role=admin&all=1`);
    const inbox = page.getByRole("region", { name: "Routed to you" });
    const notice = inbox.getByRole("link", { name: /^Email reached today's limit/ }).first();
    await expect(notice).toHaveAttribute("href", /\/admin\/channels\?/);
    await notice.click();
    await expect(page.getByRole("heading", { name: "Email and text alerts", level: 1 })).toBeVisible();

    const limit = page.getByRole("region", { name: "Email limit" });
    await expect(limit.getByRole("heading", { name: "Email limit" })).toBeVisible();
    await expect(limit.getByText("No daily or monthly email limit applies in test mode. A limit applies once email goes through Resend or Gmail.")).toBeVisible();
    await noOverflow(page, info, "mail-cap-channels");
    await page.setViewportSize({ width: 390, height: 844 });
    await limit.scrollIntoViewIfNeeded();
    await limit.screenshot({ path: info.outputPath("mail-cap-limit-390.png") });
  } finally {
    const events = (await db.query("SELECT id FROM audit_event WHERE action='email.limit_reached' AND occurred_at>=$1", [started])).rows.map(r => r.id);
    await db.query("DELETE FROM notification WHERE event_id = ANY($1::bigint[])", [events]);
    await db.query("DELETE FROM audit_event WHERE id = ANY($1::bigint[])", [events]);
    await db.query("DELETE FROM mail_limit_notice WHERE institution_id=$1 OR created_at>=$2", [f.institution, started]);
    for (const n of saved) await db.query("INSERT INTO mail_limit_notice (institution_id,day,reason,created_at) VALUES ($1,$2,$3,$4)",
      [n.institution_id, n.day, n.reason, n.created_at]);
    await db.end();
  }
});

test("the notice and the email limit stay with the office", async ({ page }) => {
  await signIn(page, "principal");
  await page.goto(`/overview?institution=${f.institution}&role=principal&all=1`);
  await expect(page.getByRole("link", { name: /^Email reached today's limit/ })).toHaveCount(0);
  const response = await page.goto(`/admin/channels?institution=${f.institution}&role=principal`);
  expect(response?.status()).toBe(404);
});
