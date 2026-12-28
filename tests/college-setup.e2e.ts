import { expect, test, type Page } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// College setup is an index of six small views: few things to press, every old address lands in the right place, one class at a time.
async function office(page: Page) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.41" });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("admin"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const at = (rest = "") => `/admin?institution=${f.institution}&role=admin${rest}`;

test("college setup opens as a short index, and each part is its own page", async ({ page }, info) => {
  test.setTimeout(120_000);
  await office(page);
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await page.goto(at());
    await expect(page).toHaveTitle("College setup · College OS");
    expect(await page.locator("main").locator("a:visible, button:visible, input:visible, select:visible, summary:visible").count()).toBeLessThan(25);
    await page.screenshot({ path: info.outputPath(`college-setup-${width}.png`), fullPage: true });
    for (const [view, heading, region] of [["people", "People and roles", "What each role can do"], ["classes", "Classes", "Add a person to a class"], ["subjects", "Subjects and terms", "Correct a name"],
      ["joining", "Joining the college", "Join QR codes"], ["access", "Pause or end access", "Someone has left the college"], ["college", "College details", "College calendar"]]) {
      await page.goto(at(`&view=${view}`));
      await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
      await expect(page).toHaveTitle(`${heading}, College setup · College OS`);
      await expect(page.getByRole("region", { name: region })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`college-setup-${view}-${width}.png`), fullPage: true });
    }
  }
  // An address from when this was one long page: the line that now holds that part is marked and in view.
  await page.goto(at("#admin-rosters"));
  await expect(page.locator("li:has(> #admin-rosters:target)").getByRole("link", { name: /Classes/ })).toBeInViewport();
});

test("the full overview opens one part at a time, and a link into a part opens it", async ({ page }, info) => {
  await office(page);
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`/overview?institution=${f.institution}&role=admin`);
    const words = (await page.locator("main").innerText()).split(/\s+/).filter(Boolean).length;
    expect(words).toBeLessThan(300);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`overview-admin-${width}.png`), fullPage: true });
  }
  await page.goto(`/overview?institution=${f.institution}&role=admin#admin-tools`);
  await expect(page.getByRole("heading", { name: "Office tools" })).toBeVisible();
  await page.getByRole("link", { name: "Open all parts" }).click();
  await expect(page.getByRole("link", { name: "Close all parts" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Weekly operations digest" })).toBeVisible();
});
