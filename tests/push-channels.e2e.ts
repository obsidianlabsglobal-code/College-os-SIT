// covers: OP-011, TR-022
// The office sees free phone alerts (Web Push) as a channel beside email and text, with subscribed members per role, the
// latest wake-ups and failures, and switches it off and on again, on a phone and on a laptop. Fictional data only; no
// push service is called (the rows below are stored outcomes, not real deliveries).
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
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

test("the office sees phone alerts as a free channel and switches it off and on, on a phone and a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 8);
  const endpoint = `https://fcm.googleapis.com/fcm/send/nexus-e2e-${tag}`;
  const before = (await db.query("SELECT web_push FROM channel_setting WHERE institution_id=$1", [f.institution])).rows[0];
  const { rows: [student] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  try {
    await db.query("INSERT INTO push_subscription (institution_id,account_id,endpoint) VALUES ($1,$2,$3)", [f.institution, student.id, endpoint]);
    // Stored outcomes for the read model: one wake-up sent, one given up after its retries.
    for (const [title, state, category] of [[`Bus update ${tag}`, "sent", null], [`Bus SOS ${tag}`, "failed", "provider_unavailable"]] as const) {
      await db.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,$3,'','/transport','bus')", [f.institution, student.id, title]);
      await db.query("UPDATE push_message SET phone_state=$2,error_category=$3,next_attempt_at=NULL,attempts=5,phone_attempted_at=now() WHERE title=$1",
        [title, state, category]);
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(`/admin/pilot-health?institution=${f.institution}&role=admin`);
    await expect(page.getByText(/Phone alerts: (live|not configured) · free browser push (on|off)/)).toBeVisible();
    await page.getByRole("link", { name: "Change alerts and see what was sent" }).click();
    await expect(page.getByRole("heading", { name: "Phone, email and text alerts", level: 1 })).toBeVisible();
    const phone = page.getByRole("region", { name: "Phone alerts", exact: true });
    await expect(phone.getByText(/Phones with alerts on: .*Students \d+/)).toBeVisible();
    const latest = phone.getByRole("list", { name: "Latest phone alerts" });
    await expect(latest.getByRole("listitem").filter({ hasText: "Bus alert · Sent" }).first()).toBeVisible();
    await expect(latest.getByRole("listitem").filter({ hasText: "Bus alert · Failed" }).first()).toBeVisible();
    await expect(page.getByText(endpoint)).toHaveCount(0);
    await expect(page.getByText(`Bus SOS ${tag}`)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Not sent · last 7 days" }).getByText(/Phone: Provider unavailable/)).toBeVisible();
    if (!process.env.NEXUS_PUSH_PUBLIC_KEY) {
      // Keys missing: the page says how to make them.
      await expect(phone.getByText("npx tsx scripts/generate-vapid-keys.ts")).toBeVisible();
      await expect(phone.getByText(/generateKeyPairSync\('ec',\{namedCurve:'prime256v1'\}\)/)).toBeVisible();
    }
    await noOverflow(page, info, "push-channels");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByLabel("Phone alerts (free browser push)").selectOption("off");
    await page.getByRole("button", { name: "Save alert settings" }).click();
    await expect(page.getByText("Phone, email and text alert settings saved.")).toBeVisible();
    await expect.poll(async () => (await db.query("SELECT web_push FROM channel_setting WHERE institution_id=$1", [f.institution])).rows[0]?.web_push).toBe(false);
    await page.reload();
    await expect(page.getByLabel("Phone alerts (free browser push)")).toHaveValue("off");
    await expect(page.getByRole("listitem").filter({ hasText: "Free browser push:" }).locator(".tag")).toHaveText("Off");

    await page.setViewportSize({ width: 1366, height: 768 });
    const table = page.getByRole("table", { name: "Phone, email and text alert status" });
    await expect(table).toBeVisible();
    await expect(table.getByRole("row", { name: /Phone alerts/ }).getByRole("cell").first()).toHaveText("Off");
    await page.getByLabel("Phone alerts (free browser push)").selectOption("on");
    await page.getByRole("button", { name: "Save alert settings" }).click();
    await expect(page.getByText("Phone, email and text alert settings saved.")).toBeVisible();
    await expect.poll(async () => (await db.query("SELECT web_push FROM channel_setting WHERE institution_id=$1", [f.institution])).rows[0]?.web_push).toBe(true);
    await page.reload();
    await expect(table.getByRole("row", { name: /Phone alerts/ }).getByRole("cell").first()).toHaveText("On");
    await noOverflow(page, info, "push-channels-on");
  } finally {
    if (before) await db.query("UPDATE channel_setting SET web_push=$2 WHERE institution_id=$1", [f.institution, before.web_push]);
    else await db.query("UPDATE channel_setting SET web_push=true WHERE institution_id=$1", [f.institution]);
    await db.query("DELETE FROM push_message WHERE title LIKE $1", [`% ${tag}`]);
    await db.query("DELETE FROM push_subscription WHERE endpoint=$1", [endpoint]);
    await db.end();
  }
});

test("the principal and a teacher cannot open the alert settings", async ({ page }) => {
  for (const [alias, role] of [["principal", "principal"], ["faculty", "faculty"]] as const) {
    await signIn(page, alias);
    const response = await page.goto(`/admin/channels?institution=${f.institution}&role=${role}`);
    expect(response?.status()).toBe(404);
  }
});
