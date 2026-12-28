import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";
import { heightOf } from "./support/size";

// Live pilot: the principal posts to one class, the class is told in the app (unread badge on Notices), opening Notices reads
// it and the principal sees the reach count; each role's phone dock holds at most four places plus More.
const evidence = "docs/evidence/notices-nav-2026-12-07";
mkdirSync(evidence, { recursive: true });

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
async function shots(page: Page, name: string) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `${evidence}/${name}-${width}.png`, fullPage: true, style: "nextjs-portal { visibility: hidden !important; }" });
  }
}
const dockLabels = (page: Page) => page.getByRole("navigation", { name: "Campus workflows" }).locator("a:visible:not(.nx-menu-action)")
  .evaluateAll(links => links.map(link => (link.querySelector(".nx-long") ?? link.querySelector("span"))?.textContent ?? ""));

test("the principal posts to a class; a student there sees the unread badge, reads it, and the principal sees the reach", async ({ page }) => {
  const title = `Lab safety briefing ${randomUUID().slice(0, 6)}`;
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.95" });
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "principal");
  await page.goto(`/notices?institution=${f.institution}&role=principal`);
  await page.getByLabel("Audience").selectOption(`section:${f.section}`);
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Notice", { exact: true }).fill("Bring closed shoes to Thursday's lab.");
  await page.getByText("More choices: files, an end date, a draft").click();
  await page.getByLabel(/Save as a draft instead/).check();
  await page.getByRole("button", { name: "Post notice" }).click();
  const notice = page.getByRole("article").filter({ hasText: title });
  await expect(notice).toContainText("Draft");
  await notice.getByRole("button", { name: "Publish notice" }).click();
  await expect(notice.getByRole("button", { name: "Publish notice" })).toHaveCount(0);
  await expect(notice).toContainText("Section A");
  // No worker runs here: the server itself sends the alert after it has answered the request that published the notice (lib/quick-alerts.ts).
  await expect(async () => {
    await page.reload();
    await expect(notice).toContainText(/Reach: sent to \d+ people · 0 opened it/, { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  await shots(page, "principal-notices");

  await signIn(page, "student");
  await page.setViewportSize({ width: 390, height: 844 });
  const nav = page.getByRole("navigation", { name: "Campus workflows" });
  const link = nav.getByRole("link", { name: "Notices", exact: true });
  await expect(link).toHaveAccessibleDescription(/\d+ unread/);
  await expect(link.locator(".nx-badge")).toBeVisible();
  await shots(page, "student-today-unread");
  await page.setViewportSize({ width: 390, height: 844 });
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/notices\?/);
  const seen = page.getByRole("article").filter({ hasText: title });
  await expect(seen.getByText("New", { exact: true })).toBeVisible();
  await expect(nav.locator(".nx-badge")).toHaveCount(0);
  await shots(page, "student-notices-read");
  await page.reload();
  await expect(seen.getByText("New", { exact: true })).toHaveCount(0);

  await signIn(page, "principal");
  await page.goto(`/notices?institution=${f.institution}&role=principal&filter=published`);
  await expect(page.getByRole("article").filter({ hasText: title })).toContainText(/· 1 opened it/);

  await signIn(page, "outsider");
  await page.goto(`/notices?institution=${f.institution}&role=student`);
  await expect(page.getByRole("heading", { name: title })).toHaveCount(0);
});

const docks = {
  student: ["Today", "Timetable", "Study materials", "Notices"],
  faculty: ["Today", "Timetable", "Notices", "Internal marks"],
  hod: ["Today", "Timetable", "Notices", "Student approvals"],
  principal: ["Today", "Notices", "My work"],
  admin: ["Today", "Student approvals", "College setup", "Notices"],
} as const;

for (const [person, dock] of Object.entries(docks)) {
  test(`${person}: a dock of at most four places plus More on phones, the same places first on laptops`, async ({ page }) => {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.203.${Object.keys(docks).indexOf(person) + 10}` });
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, person);
    const nav = page.getByRole("navigation", { name: "Campus workflows" });
    expect(await dockLabels(page)).toEqual(dock);
    // Each place in the phone's menu bar shows one line that fits inside it (Study materials reads "Materials" there).
    expect(await nav.locator("a:visible").evaluateAll(links => links.filter(link => { const label = link.querySelector(".nx-short") ?? link.querySelector(".nx-link-text")!, box = label.getBoundingClientRect();
      return box.height > 20 || label.scrollWidth > link.clientWidth; }).map(link => link.textContent))).toEqual([]);
    // Help is one tap from any page, for every role; the person's own menu holds the rest, and Sign out is never a stray tap away.
    await expect(page.getByRole("banner").getByRole("link", { name: "Help", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign out" })).toHaveCount(0);
    await page.getByRole("button", { name: "Your account" }).click();
    const mine = page.getByRole("dialog", { name: "Your account" });
    for (const entry of ["Settings", "Help"]) await expect(mine.getByRole("link", { name: entry })).toBeVisible();
    await expect(mine.getByRole("button", { name: "Sign out", exact: true })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(mine).toBeHidden();
    const more = nav.getByRole("button", { name: "More", exact: true });
    await expect(more).toBeVisible();
    expect(await heightOf(more)).toBeGreaterThanOrEqual(44);
    // Everything else sits in a few closed groups in the More sheet, and Ask or search finds all of it.
    await more.click();
    const sheet = page.getByRole("dialog", { name: /menu/ });
    const groups = sheet.locator("details.nx-nav-group");
    expect(await groups.count()).toBeLessThanOrEqual(6);
    for (const summary of await groups.locator("summary").all()) expect(await heightOf(summary)).toBeGreaterThanOrEqual(44);
    await groups.last().locator("summary").press("Enter");
    await expect(sheet.getByRole("link", { name: "Help", exact: true })).toBeVisible();
    await shots(page, `${person}-more-sheet`);
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1366, height: 768 });
    expect((await dockLabels(page)).slice(0, dock.length)).toEqual(dock);
    expect(await nav.locator("details.nx-nav-group").count()).toBeLessThanOrEqual(6);
    await page.keyboard.press("Control+k");
    const ask = page.getByRole("dialog", { name: "What do you need?" });
    await ask.getByLabel("Ask or search in your own words").fill("Policies");
    await expect(ask.getByRole("region", { name: "Pages" }).getByRole("link", { name: /^Policies/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await shots(page, `${person}-today`);
  });
}
