// covers: FC-021
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { Client, Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { fetchResearchFeeds } from "../lib/research-feeds";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/growth?institution=${f.institution}&role=${role}`;

test("a department head adds a feed, reviews its suggestions and shares one with teachers", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 8);
  const feedUrl = `https://calls.example.org/${tag}/rss`;
  const key = createHash("sha256").update(feedUrl).digest("hex").slice(0, 10);
  const grant = `Fictional seed grant for early-career teachers (${key})`, workshop = `Fictional workshop on campus energy & sensing (${key})`;
  const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 30 * 86400000));
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.21" });
    await signIn(page, "hod");
    await page.goto(at("hod"));
    const feeds = page.getByRole("region", { name: "Opportunity feeds" });
    await expect(feeds).toContainText("Outside feeds are not switched on, so NEXUS does not read these addresses yet.");
    await feeds.getByText("Add a feed").click();
    await feeds.getByLabel("Name").fill(`Fictional board ${tag}`);
    await feeds.getByLabel("Feed address").fill(feedUrl);
    await feeds.getByRole("button", { name: "Add feed" }).click();
    await expect(feeds.getByText("Feed added.")).toBeVisible();
    await expect(feeds.getByRole("article", { name: `Fictional board ${tag}` })).toContainText("Not read yet.");

    // The worker step with the fictional feed (a local database only); the server itself reads no feed.
    await fetchResearchFeeds({ pool: worker, env: { DATABASE_URL: process.env.DATABASE_URL, NEXUS_RESEARCH_FEEDS: "fixture" }, limit: 50 });
    await page.reload();
    await expect(feeds.getByRole("article", { name: `Fictional board ${tag}` })).toContainText(/Last read .*: 2 new\. 2 waiting for review\./);
    const suggestions = page.getByRole("region", { name: "Suggested from feeds" });
    const item = suggestions.getByRole("article", { name: grant });
    await expect(item).toContainText(`Original notice: https://opportunities.example.org/${key}/seed-grant`);
    await expect(item).toContainText("Up to two years of fictional support.");
    await item.getByText("Share with teachers").click();
    await item.getByLabel("Closing date").fill(deadline);
    await item.getByRole("button", { name: "Share opportunity" }).click();
    const shared = page.getByRole("region", { name: "Research opportunities" }).getByRole("article", { name: grant });
    await expect(shared).toContainText("No one has noted a plan to apply yet.");
    await expect(suggestions.getByRole("article", { name: grant })).toHaveCount(0);
    await suggestions.getByRole("article", { name: workshop }).getByRole("button", { name: "Dismiss" }).click();
    await expect(suggestions.getByRole("article", { name: workshop })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("region", { name: "Suggested from feeds" }).getByRole("article", { name: workshop })).toHaveCount(0);
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Opportunity feeds" }).screenshot({ path: info.outputPath(`research-feeds-${width}.png`) });
    }

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const call = page.getByRole("article", { name: grant });
    await expect(call).toContainText(`Original notice: https://opportunities.example.org/${key}/seed-grant`);
    await expect(page.getByRole("article", { name: workshop })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Suggested from feeds" })).toHaveCount(0);
    await call.getByRole("button", { name: "I plan to apply" }).click();
    await expect(call).toContainText("You plan to apply.");
  } finally {
    const feeds = (await db.query("SELECT id FROM research_feed WHERE url=$1", [feedUrl])).rows.map(r => r.id);
    const calls = (await db.query("SELECT call_id FROM research_feed_item WHERE feed_id=ANY($1) AND call_id IS NOT NULL", [feeds])).rows.map(r => r.call_id);
    await db.query("DELETE FROM research_feed_item WHERE feed_id=ANY($1)", [feeds]);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [calls]);
    await db.query("DELETE FROM research_call WHERE id=ANY($1)", [calls]);
    await db.query("DELETE FROM research_feed WHERE id=ANY($1)", [feeds]);
    await Promise.all([db.end(), worker.end()]);
  }
});
