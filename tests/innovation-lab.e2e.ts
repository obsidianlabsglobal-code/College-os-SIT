// Screen check for every innovation lab experiment (INV-001..015). Add a covers line once a recorded Chromium run of this file passes.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { experiments } from "../lib/innovation/index";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

const evidence = "docs/evidence/innovation-lab-2026-11-29";
mkdirSync(evidence, { recursive: true });

async function signIn(page: Page, alias: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
async function noOverflow(page: Page, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test("the principal measures every experiment and records one decision at phone and laptop sizes", async ({ browser, baseURL }) => {
  test.setTimeout(600_000);
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: { width: 1366, height: 768 } });
  const query = `institution=${fixtures.institution}&role=principal`;
  try {
    await signIn(page, "principal");
    await page.goto(`/innovation?${query}`);
    await expect(page.getByRole("heading", { level: 1, name: "Innovation lab" })).toBeVisible();
    const mine = experiments.filter(item => (item.roles as readonly string[]).includes("principal"));
    for (const item of mine) await expect(page.getByRole("link", { name: item.label, exact: true })).toBeVisible();
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/principal-lab-390.png`, fullPage: true });
    await noOverflow(page, 1366);
    let decided = false;
    for (const item of mine) {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`/innovation/${item.key}?${query}`);
      await expect(page.getByRole("heading", { level: 1, name: item.label })).toBeVisible();
      for (const field of item.fields.filter(entry => entry.required)) {
        const control = page.locator(`form [name="${field.name}"]`);
        if (field.kind === "select") {
          const values = await control.locator("option").evaluateAll(options => options.map(option => (option as HTMLOptionElement).value).filter(Boolean));
          if (values.length) await control.selectOption(values[0]);
        } else if (field.kind === "date") await control.fill(new Date().toISOString().slice(0, 10));
        else if (field.kind === "number") await control.fill("1");
        else await control.fill("fictional");
      }
      await page.getByRole("button", { name: "Measure", exact: true }).click();
      const failed = page.locator("form p.error");
      await expect(page.getByRole("heading", { name: "Result", exact: true }).or(failed), `${item.id} answers`).toBeVisible();
      expect(await failed.allTextContents(), `${item.id} shows no error`).toEqual([]);
      await noOverflow(page, 390);
      await page.screenshot({ path: `${evidence}/${item.id}-390.png`, fullPage: true });
      await noOverflow(page, 1366);
      await page.screenshot({ path: `${evidence}/${item.id}-1366.png`, fullPage: true });
      if (!decided) {
        await page.locator('select[name="decision"]').selectOption("revise");
        await page.locator('textarea[name="reason"]').fill("Fictional: run an opt-in pilot before deciding.");
        await page.getByRole("button", { name: "Record decision" }).click();
        await page.getByRole("dialog").getByRole("button", { name: "Record", exact: true }).click();
        await expect(page.getByText("Decision recorded.")).toBeVisible();
        decided = true;
      }
    }
  } finally {
    await page.close();
  }
});
