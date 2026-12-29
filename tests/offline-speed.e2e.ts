import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

// The service worker is what keeps and serves the last-seen copies, so this file lets it run (the config blocks it).
test.use({ serviceWorkers: "allow" });

async function signIn(page: Page, alias: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

const copies = (page: Page) => page.evaluate(async () =>
  (await caches.has("nexus-pages-v2")) ? (await (await caches.open("nexus-pages-v2")).keys()).map(r => new URL(r.url).pathname) : []);
/** The page itself is there, not its last copy. */
const itself = (page: Page) => expect(page.locator(".nexus-offline-note")).toHaveCount(0);
const noSidewaysScroll = async (page: Page, width: number) =>
  expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [width, height] of [[390, 844], [1366, 768]] as const)
  test(`offline shows the last copy with its time, blocks sending, and sign-out wipes every copy, at ${width}px`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height });
    const timetable = `/timetable?institution=${f.institution}&role=student`;
    await signIn(page, "student");
    await page.evaluate(async () => { await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }); await navigator.serviceWorker.ready; });
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

    // A full page load is kept as it arrives.
    await page.goto(timetable);
    await expect(page.locator("h1").first()).toBeVisible();
    await expect.poll(() => copies(page)).toContain("/timetable");

    // Offline: the same address shows that copy, read-only, with a dated note; a form in it sends nothing.
    await context.setOffline(true);
    await page.goto(timetable);
    await expect(page.getByRole("status").filter({ hasText: /You're offline — showing what you saw at .+\d/ })).toBeVisible();
    await expect(page.locator("h1").first()).toBeVisible();
    await noSidewaysScroll(page, width);
    await page.screenshot({ path: info.outputPath(`offline-copy-${width}.png`) });
    await signOut(page);
    await expect(page.getByRole("alert")).toContainText("Nothing was sent");
    await expect(page).toHaveURL(/\/timetable/);

    // A page never opened on this device gets the plain offline page, not someone else's copy.
    await page.goto(`/marks?institution=${f.institution}&role=student`).catch(() => undefined);
    await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();

    // Live page, then the connection drops: a calm note, and a form is stopped with a plain message instead of failing.
    await context.setOffline(false);
    await page.goto(timetable);
    await itself(page);
    await expect(page.locator(".more-trigger")).toBeEnabled();  // its scripts run
    await context.setOffline(true);
    await expect(page.getByRole("status").filter({ hasText: "You're offline. You can keep reading" })).toBeVisible();
    await signOut(page);
    await expect(page.getByRole("alert").filter({ hasText: "Nothing was sent; what you typed is still here" })).toBeVisible();
    await noSidewaysScroll(page, width);
    await page.screenshot({ path: info.outputPath(`offline-form-${width}.png`) });
    // Even offline, pressing Sign out wipes the copies on this phone.
    await expect.poll(() => copies(page)).toEqual([]);

    // Online sign-out: copies opened since are wiped as well, so the next person sees only the offline page.
    await context.setOffline(false);
    await page.goto(timetable);
    await itself(page);
    await expect.poll(() => copies(page)).toContain("/timetable");
    await signOut(page);
    await expect(page).toHaveURL(/\/login/);
    await expect.poll(() => copies(page)).toEqual([]);
    await context.setOffline(true);
    await page.goto(timetable).catch(() => undefined);
    await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();
    await expect(page.getByText("showing what you saw")).toHaveCount(0);
    await context.setOffline(false);
  });

test("a slow link tap shows a progress line that ends when the page opens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "student");
  await page.route("**/timetable**", async route => { await new Promise(r => setTimeout(r, 1500)); await route.continue(); });
  await page.getByRole("navigation", { name: "Campus workflows" }).getByRole("link", { name: "Timetable", exact: true }).click();
  await expect(page.locator("[data-nav-progress]")).toHaveCount(1);
  await expect(page).toHaveURL(/\/timetable/);
  await expect(page.locator("[data-nav-progress]")).toHaveCount(0);
});

test("a page seen today opens from the phone first and is then replaced by the page itself, for an address and for a link", async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const at = (path: string) => `${path}?institution=${f.institution}&role=student`;
  await signIn(page, "student");
  await page.evaluate(async () => { await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }); await navigator.serviceWorker.ready; });
  await page.goto(at("/"));
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await page.goto(at("/timetable")); await itself(page);
  await expect.poll(() => copies(page)).toContain("/timetable");
  // The copy on the phone is given words of its own, so that it can be told from the page.
  const mark = () => page.evaluate(async url => {
    const cache = await caches.open("nexus-pages-v2"), kept = (await cache.match(url))!, html = await kept.text();
    await cache.put(url, new Response(html.replace(/(<h1[^>]*>)/, "$1Seen before. "), { headers: kept.headers }));
  }, new URL(at("/timetable"), page.url()).href);
  await mark();
  // Every page writes its first heading down when it is ready, so a copy that was there for a moment is not missed.
  await page.addInitScript(() => addEventListener("DOMContentLoaded", () => { sessionStorage.seen = `${sessionStorage.seen ?? ""}|${document.querySelector("h1")?.textContent ?? ""}`; }));
  await page.goto(at("/timetable"));
  await itself(page);
  await expect(page.getByRole("heading", { level: 1 })).not.toContainText("Seen before");
  const seen = await page.evaluate(() => sessionStorage.seen as string);
  expect(seen).toMatch(/^\|Seen before\. [^|]+\|(?!Seen before)[^|]+$/);

  // The same for a link inside the app, on a slow line.
  await expect.poll(async () => page.evaluate(async url => !(await (await (await caches.open("nexus-pages-v2")).match(url))!.text()).includes("Seen before"), new URL(at("/timetable"), page.url()).href)).toBe(true);
  await mark();
  await page.goto(at("/")); await itself(page);
  await expect(page.locator(".more-trigger")).toBeEnabled();
  const line = await context.newCDPSession(page);
  await line.send("Network.enable");
  await line.send("Network.emulateNetworkConditions", { offline: false, latency: 1500, downloadThroughput: -1, uploadThroughput: -1 });
  await page.getByRole("navigation", { name: "Campus workflows" }).getByRole("link", { name: "Timetable", exact: true }).click();
  const copy = page.locator("[data-last-copy]");
  await expect(copy).toContainText("Seen before");
  await expect(copy).toBeVisible();
  expect(new URL(page.url()).pathname, "the page itself is still on its way").toBe("/");
  await expect(copy).toHaveCount(0, { timeout: 15_000 });
  await expect(page).toHaveURL(/\/timetable/);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).not.toContainText("Seen before");
  await noSidewaysScroll(page, 390);
});
