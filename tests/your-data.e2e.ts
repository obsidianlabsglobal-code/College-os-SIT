// Your data and the second step on a phone and a laptop, for one student and the office. Written on a computer without a browser: runs in CI.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function open(page: Page, person: string, path: string) {
  const [a, b, c] = randomBytes(3);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`${path}?institution=${f.institution}&role=${person}`);
}
for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
  test(`a student downloads their data and asks for deletion at ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, "student", "/settings");
    await page.getByRole("link", { name: "Open your data" }).click();
    await expect(page.getByRole("heading", { name: "Your data", level: 1 })).toBeVisible();
    const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download my data" }).click()]);
    expect(file.suggestedFilename()).toMatch(/^my-college-data-\d{4}-\d{2}-\d{2}\.html$/);
    await page.getByLabel("Which records, or anything the office should know").fill("My old study notes");
    await page.getByRole("button", { name: "Send to the college office" }).click();
    await expect(page.getByText("Waiting for the college")).toBeVisible();
    await page.getByRole("button", { name: "Take back this request" }).click();
    await expect(page.getByText("You took it back").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  });
  test(`the office starts a second step and nothing changes until a code is entered, at ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, "admin", "/settings");
    const step = page.getByRole("region", { name: /Second step when you sign in/ });
    await step.getByLabel("Password").fill(demoPassword);
    await step.getByRole("button", { name: "Set up the second step" }).click();
    await expect(step.getByRole("img", { name: "Picture for your authenticator app" })).toBeVisible();
    await expect(step.getByText(/^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/)).toHaveCount(10);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await page.reload();
    await expect(page.getByRole("heading", { name: /Second step when you sign in/ })).toContainText("Off");
    await page.goto(`/admin/privacy?institution=${f.institution}&role=admin`);
    await expect(page.getByRole("heading", { name: "Privacy and staff sign-in", level: 1 })).toBeVisible();
  });
}
