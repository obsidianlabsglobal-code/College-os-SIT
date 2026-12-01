// One-off check for the Dec 2 demo (check/demo-1366-dec1 branch only): Today -> Timetable at 1366 x 768 on a fresh page,
// and the direct class bookmark the presenter keeps. Fictional demo data only. Runs before dec2.rehearsal.ts and changes nothing.
import "../../scripts/environment";
import { expect, test } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../../scripts/fixtures";

const at = (path: string) => `${path}${path.includes("?") ? "&" : "?"}institution=${f.institution}&role=student`;
const tomorrow = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 86400000));

test("Today -> Timetable at 1366 x 768 and the direct class bookmark", async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  const shot = (name: string, fullPage = false) => page.screenshot({ path: info.outputPath(`${name}.png`), fullPage, caret: "initial" });
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("student"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(url => !url.pathname.startsWith("/login"));
  await page.goto(at("/"));
  await expect(page.getByRole("heading", { name: "Good to see you, Asha." })).toBeVisible();
  await fits();
  await shot("1366-01-today");
  const link = page.getByRole("region", { name: /Today.s classes/ }).getByRole("link", { name: "Introduction to Programming" }).first();
  const href = (await link.getAttribute("href"))!;
  console.log(`[check] class link: ${href}`);
  const before = page.url();
  const started = Date.now();
  await link.click();
  let navigated = true;
  try { await page.waitForURL(url => url.href !== before, { timeout: 20000 }); } catch { navigated = false; }
  console.log(`[check] Today -> class link click ${navigated ? `navigated in ${Date.now() - started} ms` : "did NOT navigate within 20 s"}`);
  if (!navigated) await page.goto(href);
  const detail = page.locator("#class-details");
  await expect(detail.getByText(/Your attendance: (absent|present)/)).toBeVisible();
  await fits();
  await shot("1366-02-timetable-class-from-today");
  await shot("1366-02-timetable-class-from-today-full", true);
  expect(navigated, "Today -> Timetable link should navigate by click within 20 s").toBe(true);
  // The presenter's direct bookmark: same session id, with today's, tomorrow's and no day parameter.
  const session = new URL(href, "http://x").searchParams.get("session");
  for (const [label, url] of [["bookmark-as-clicked", href], ["bookmark-tomorrow-day", at(`/timetable?day=${tomorrow}&view=day&session=${session}`) + "#class-details"], ["bookmark-no-day", at(`/timetable?session=${session}`) + "#class-details"]] as const) {
    const fresh = Date.now();
    await page.goto(url);
    await expect(page.locator("#class-details").getByText(/Your attendance: (absent|present)/)).toBeVisible();
    console.log(`[check] ${label} opened in ${Date.now() - fresh} ms: ${url}`);
    await fits();
    await shot(`1366-03-${label}`);
  }
  await page.goto(at("/timetable"));
  await fits();
  await shot("1366-04-timetable-week");
  await context.close();
});
