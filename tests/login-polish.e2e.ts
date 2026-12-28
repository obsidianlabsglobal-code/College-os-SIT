import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { heightOf } from "./support/size";

// Sign-in polish (batch F): the email-code page's "Send a new code" minute, masked "Code sent to" line, paste-friendly code
// box and plain errors; join links on /login; the install banner floating without moving the page; Internal marks in the menu.
const evidence = "docs/evidence/login-polish-2026-12-07";
mkdirSync(evidence, { recursive: true });
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
test.afterAll(() => owner.end());
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const sizes = [[390, 844], [1366, 768]] as const;
const ip = () => `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [width, height] of sizes) {
  test(`email code at ${width}: countdown, masked address, pasted code, wrong and expired codes, server holds the minute`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { "x-forwarded-for": ip() } });
    const page = await context.newPage();
    const email = `polish-${width}-${Date.now()}@nexus.example.invalid`;
    await page.goto("/login/code");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect(page.getByText(/^Code sent to p…@nexus\.example\.invalid\./)).toBeVisible();
    const resend = page.getByRole("button", { name: /^Send again in \d+ s$/ });
    await expect(resend).toBeDisabled();
    const first = Number((await resend.innerText()).match(/\d+/)![0]);
    await expect.poll(async () => Number((await resend.innerText()).match(/\d+/)![0])).toBeLessThan(first);
    const code = page.getByLabel("6-digit code");
    await expect(code).toHaveAttribute("autocomplete", "one-time-code");
    await expect(code).toHaveAttribute("inputmode", "numeric");
    await page.screenshot({ path: `${evidence}/code-sent-${width}.png`, fullPage: true });

    await code.fill("000 000");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.locator("p.error")).toHaveText(/^That code is not right\./);
    await owner.query(`UPDATE verification SET "expiresAt"=now()-interval '1 minute' WHERE identifier LIKE $1`, [`%${email}%`]);
    await code.fill("123456");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.locator("p.error")).toHaveText(/^This code has expired\./);
    // Forcing the disabled button does not get a second code inside the minute.
    await page.evaluate(() => { const b = [...document.querySelectorAll("button")].find(b => /Send again/.test(b.textContent ?? ""))!; b.disabled = false; b.click(); });
    await expect(page.getByText(/^A code was sent less than a minute ago\./)).toBeVisible();
    expect((await owner.query("SELECT count(*)::int AS n FROM sign_in_code_request WHERE email=$1", [email])).rows[0].n).toBe(1);
    await page.screenshot({ path: `${evidence}/code-errors-${width}.png`, fullPage: true });
    await noOverflow(page, width);

    // A minute later the button sends a new code and the minute starts again.
    await owner.query("UPDATE sign_in_code_request SET requested_at=requested_at-interval '2 minutes' WHERE email=$1", [email]);
    await page.reload();
    await page.getByRole("button", { name: "Send a new code" }).click();
    await expect(page.getByRole("button", { name: /^Send again in \d+ s$/ })).toBeDisabled();
    expect((await owner.query("SELECT count(*)::int AS n FROM sign_in_code_request WHERE email=$1", [email])).rows[0].n).toBe(2);
    await context.close();
  });

  test(`/login at ${width}: join links for students, teachers and staff`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/login");
    const join = page.getByRole("navigation", { name: "Join NEXUS" });
    for (const [name, href] of [["Joining as a student?", "/join/student"], ["Joining as a teacher?", "/join/faculty"], ["Joining as a head of department?", "/join/hod"], ["Joining as college office staff?", "/join/admin"]]) {
      const link = join.getByRole("link", { name });
      await expect(link).toHaveAttribute("href", href);
      expect(await heightOf(link)).toBeGreaterThanOrEqual(44);
    }
    await join.getByRole("link", { name: "Joining as a teacher?" }).focus();
    await expect(join.getByRole("link", { name: "Joining as a teacher?" })).toBeFocused();
    await noOverflow(page, width);
    await page.screenshot({ path: `${evidence}/login-${width}.png`, fullPage: true });
  });

  test(`install banner at ${width}: the last quiet line of Today, clear of the dock and never over the page; Internal marks in the menu`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, userAgent: width === 390 ? IPHONE : undefined, extraHTTPHeaders: { "x-forwarded-for": ip() } });
    await context.addInitScript(() => { if (!sessionStorage.getItem("nexus-visit")) localStorage.setItem("nexus-visits", "2"); });  // their third visit
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    const banner = page.getByRole("complementary", { name: "Install College OS" });
    await expect(banner).toBeVisible();
    // A page rises 6 px as it comes in: its place is read when nothing moves any more.
    const top = () => page.evaluate(async () => { const first = document.querySelector("main > *")!; await Promise.all(first.getAnimations().map(a => a.finished.catch(() => undefined))); return first.getBoundingClientRect().top; });
    const before = await top();
    // It is part of the page, so it covers nothing: every other part of Today ends above it.
    await banner.scrollIntoViewIfNeeded();
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    expect(await banner.evaluate(el => [...el.parentElement!.children].filter(c => c !== el).every(c => c.getBoundingClientRect().bottom <= el.getBoundingClientRect().top + 1))).toBe(true);
    const box = (await banner.boundingBox())!;
    if (width === 390) {
      const dock = (await page.locator(".nx-rail .app-sidebar").boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(dock.y);
    }
    await noOverflow(page, width);
    await page.screenshot({ path: `${evidence}/install-banner-${width}.png` });
    await banner.getByRole("button", { name: "Not now" }).click();
    await expect(banner).toHaveCount(0);
    await page.evaluate(() => scrollTo(0, 0));
    expect(await top()).toBe(before);

    const nav = page.getByRole("navigation", { name: "Campus workflows" });
    // Study materials sits in the student's dock on phones and in the side menu on laptops (10 Dec; Internal marks moved to the menu).
    await nav.getByRole("link", { name: "Study materials", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/materials\\?institution=${f.institution}&role=student`));
    await expect(page.locator('#workspace-navigation a[href^="/materials"]')).toHaveAttribute("aria-current", "page");
    await page.screenshot({ path: `${evidence}/marks-${width}.png`, fullPage: true });
    await context.close();
  });
}
