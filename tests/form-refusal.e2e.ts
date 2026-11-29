// A refused submission keeps every value the person typed (shared ActionForm, app/forms.tsx).
// Not run on the build computer (Chromium download blocked), so it carries no coverage marker.
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a form the server refuses keeps the values that were typed", async ({ page }) => {
  const [a, b, c] = randomBytes(3);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("admin"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await page.goto(`/aura/spend?institution=${f.institution}&role=admin`);
  await expect(page.getByRole("heading", { level: 1, name: "AI spending" })).toBeVisible();

  const typed = {
    'input[name="reference"]': "Fictional refused statement",
    'input[name="provider"]': "Fictional AI provider",
    'input[name="from"]': "2026-11-01",
    'input[name="to"]': "2026-11-28",
    'textarea[name="csv"]': "these are not the column names\nreq_1,2026-11-02,fixture-model,10,2,0.0001",
  };
  for (const [selector, value] of Object.entries(typed)) await page.locator(selector).fill(value);
  await page.getByRole("button", { name: "Import and check", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The first line must be the column names" })).toBeVisible();
  for (const [selector, value] of Object.entries(typed)) await expect(page.locator(selector)).toHaveValue(value);
});
