// covers: AD-020
// A page is asked for when its link is pressed down (one that writes down that it was opened: when the press ends), once, and never by looking or pointing; a phone that saves data asks only when the press ends.
// The times are printed for the record. They depend on the machine, so the test holds only the order and the number of requests.
import { expect, test, type Page, type Request } from "@playwright/test";
import { at, signInAs } from "./support/core-jobs";

/** Whole pages the router asked for; the small notes about a link's address that Next.js reads ahead (a few hundred bytes, no database) are not among them. */
function pagesAsked(page: Page) {
  const asked: string[] = [];
  page.on("request", (r: Request) => { const h = r.headers(); if (h.rsc === "1" && !h["next-router-prefetch"] && !h["next-router-segment-prefetch"]) asked.push(new URL(r.url()).pathname); });
  return asked;
}
async function home(page: Page) {
  await signInAs(page, "student");
  await page.goto(at("/", "student"));
  await expect(page.locator(".more-trigger")).toBeEnabled();
  await page.waitForLoadState("networkidle");
}
const dock = (page: Page) => page.locator("#workspace-navigation > a:not([aria-current]):visible");

test("pointing asks for nothing, pressing asks once, and that answer opens the page", async ({ page }) => {
  const asked = pagesAsked(page);
  await home(page);
  expect(asked, "a home that is only looked at").toEqual([]);
  const paths = await dock(page).evaluateAll(links => links.map(a => new URL((a as HTMLAnchorElement).href).pathname));
  expect(paths.length).toBeGreaterThanOrEqual(3);
  for (const [n, path] of paths.entries()) {
    const box = (await dock(page).nth(n).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForTimeout(300);
    expect(asked, "pointed at only").toEqual([]);
    await page.mouse.down();
    // Opening notices marks them as read, so that page waits until the press ends (lib/open-ahead.ts).
    const waits = path === "/notices";
    if (!waits) await expect.poll(() => asked).toEqual([path]);
    await page.waitForTimeout(80);  // how long a person's press lasts, about
    expect(asked, "while pressed").toEqual(waits ? [] : [path]);
    const up = Date.now();
    await page.mouse.up();
    await expect(page).toHaveURL(url => url.pathname === path);
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
    console.log(`AHEAD ${path}: open ${Date.now() - up} ms after the press ended`);
    await page.waitForTimeout(300);
    expect(asked, "no second request").toEqual([path]);
    await page.goto(at("/", "student"));
    await expect(page.locator(".more-trigger")).toBeEnabled();
    await page.waitForLoadState("networkidle");
    asked.length = 0;
  }
});

test("a phone that saves data is asked for nothing ahead", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true, effectiveType: "4g" }, configurable: true }));
  const asked = pagesAsked(page);
  await home(page);
  const link = dock(page).first(), path = new URL((await link.evaluate((a: HTMLAnchorElement) => a.href))).pathname, box = (await link.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  expect(asked).toEqual([]);
  await page.mouse.up();
  await expect(page).toHaveURL(url => url.pathname === path);
  expect(asked).toEqual([path]);
});
