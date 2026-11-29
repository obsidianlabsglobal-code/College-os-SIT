// Browser journey for the faculty assignment drafting assistant. Add a covers line once a recorded Chromium run passes.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

// A teacher picks a section they teach, prepares a cited draft, edits it, confirms, and lands on an unpublished
// assignment that only they can publish. Checked at phone and laptop sizes without sideways scrolling.
async function noOverflow(page: Page, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test("a teacher prepares, edits and saves an unpublished assignment draft with AURA", async ({ browser, baseURL }) => {
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: { width: 390, height: 844 } });
  const marker = randomBytes(3).toString("hex");
  const query = `institution=${fixtures.institution}&role=faculty`;
  try {
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    await page.goto(`/aura/agents?${query}`);
    await page.getByRole("link", { name: "Assignment drafting", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Assignment drafting" })).toBeVisible();
    const sections = page.locator('form [name="offering"]');
    const first = await sections.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean)[0]);
    await sections.selectOption(first);
    await page.locator('form [name="topic"]').fill(`Sampling practice ${marker}`);
    await page.locator('form [name="task"]').fill("Write a short fictional lab note on your sampling results.");
    await page.locator('form [name="questions"]').fill("0");
    await page.getByRole("button", { name: "Prepare" }).click();

    const failed = page.locator("form p.error");
    await expect(page.getByText("Waiting for your confirmation", { exact: true }).or(failed)).toBeVisible();
    expect(await failed.allTextContents()).toEqual([]);
    await expect(page.getByText("No AI model used")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Your authority for this draft" })).toBeVisible();
    await expect(page.getByText("Source: Course sections you currently teach")).toBeVisible();
    await expect(page.getByText(/Nothing is saved until you confirm/)).toBeVisible();
    await noOverflow(page, 390);
    await noOverflow(page, 1366);

    await page.getByRole("textbox", { name: "Title", exact: true }).fill(`Fictional sampling note ${marker}`);
    await page.getByRole("textbox", { name: "Maximum marks", exact: true }).fill("12");
    const instructions = page.getByRole("textbox", { name: "Instructions for students", exact: true });
    await expect(instructions).toHaveValue(/Write a short fictional lab note/);
    await page.getByRole("button", { name: "Confirm and save" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText(/Unpublished assignment saved/)).toBeVisible();

    await page.getByRole("link", { name: "Open what was saved" }).click();
    await expect(page.getByRole("heading", { name: `Fictional sampling note ${marker}` })).toBeVisible();
    await expect(page.getByText("Draft", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish assignment" })).toBeVisible();
    await noOverflow(page, 390);
    await noOverflow(page, 1366);
  } finally {
    await page.close();
  }
});
