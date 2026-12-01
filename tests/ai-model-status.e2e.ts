// covers: AI-010
// The office reads the AI model's state on Pilot health and follows it to the Agent studio and AI spending, on a phone and
// on a laptop. The browser suite's server has no Gemini settings, so the free-tier Gemini note must not appear here; the
// note's wording when Gemini is switched on is checked in tests/gemini-provider.test.ts. Fictional data only; no AI model
// is called by this test.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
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
const states = /Switched on|Test model|Not configured/;

test("the office reads the AI model's state on Pilot health and opens the Agent studio and AI spending from it", async ({ page, browser, baseURL }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "admin");
  await page.goto(`/admin/pilot-health?institution=${f.institution}&role=admin`);
  const panel = page.locator("section", { has: page.getByRole("heading", { name: "AI model", exact: true }) });
  await expect(panel).toBeVisible();
  await expect(panel.locator(".tag").first()).toHaveText(states);
  await expect(panel.locator("[data-ai-notice]")).toHaveCount(0);
  await noOverflow(page, info, "pilot-health-ai-model");

  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole("link", { name: "See the agents and their limits" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Agent studio" })).toBeVisible();
  const studio = page.locator("section", { has: page.getByRole("heading", { name: "AI model", exact: true }) });
  await expect(studio.locator(".tag").first()).toHaveText(states);
  await expect(studio.locator("[data-ai-notice]")).toHaveCount(0);
  await noOverflow(page, info, "agent-studio-ai-model");

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/admin/pilot-health?institution=${f.institution}&role=admin`);
  await page.locator("section", { has: page.getByRole("heading", { name: "AI model", exact: true }) }).getByRole("link", { name: "AI spending limits" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "AI spending" })).toBeVisible();
  await expect(page.locator("[data-ai-notice]")).toHaveCount(0);
  await noOverflow(page, info, "ai-spending");

  // Pilot health stays office-only: the principal and a student cannot open it.
  for (const [alias, role] of [["principal", "principal"], ["student", "student"]]) {
    const other = await browser.newPage({ baseURL });
    try {
      await signIn(other, alias);
      const response = await other.goto(`/admin/pilot-health?institution=${f.institution}&role=${role}`);
      expect(response?.status(), alias).toBe(404);
    } finally { await other.close(); }
  }
});
