import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// DH-027 journey: the HOD asks for a department briefing from the dashboard; every item links to a page inside NEXUS.
async function signIn(page: Page, person: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("an HOD asks for a department briefing from the dashboard and gets source-linked items", async ({ page }, testInfo) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.230.34" });
  await signIn(page, "hod");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/overview?institution=${f.institution}&role=hod&all=1`);
  await page.getByRole("link", { name: "Ask for a department briefing" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Department briefing");
  await page.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByRole("heading", { name: "Department totals" })).toBeVisible();
  const hrefs = await page.locator("main li strong a").evaluateAll(nodes => nodes.map(node => node.getAttribute("href") ?? ""));
  expect(hrefs.length).toBeGreaterThan(0);
  for (const href of hrefs) expect(href).toMatch(/^\/(?![/\\])/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: testInfo.outputPath("department-briefing-390.png"), fullPage: true });
});
