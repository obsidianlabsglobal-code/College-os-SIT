import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// AURA catalog agents page: the principal opens the agent list, prepares a read-only preview, and reads it with its
// sources on a phone and a laptop without sideways scrolling. Fictional demo data only.
async function signIn(page: Page, person: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}

test("the principal prepares an unresolved-issues preview and reads it on a phone and a laptop", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "principal");
  await page.goto(`/aura/agents?institution=${f.institution}&role=principal`);
  await expect(page.getByRole("heading", { name: "AURA agents", level: 1 })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Leadership" })).toBeVisible();
  await page.getByRole("link", { name: "Unresolved issues" }).click();
  await expect(page.getByRole("heading", { name: "Unresolved issues", level: 1 })).toBeVisible();
  await expect(page.getByText("Reads records")).toBeVisible();
  await page.getByRole("button", { name: "Prepare preview" }).click();
  const card = page.getByRole("listitem", { name: /^Unresolved issues,/ }).first();
  await expect(card.getByText("Answered from records")).toBeVisible();
  await expect(card.getByText(/unresolved item/)).toBeVisible();
  await expect(card.getByRole("region", { name: "Service requests" })).toBeVisible();
  await expect(card.getByText(/Sources: Service requests, Estate repair cases, Improvement actions/)).toBeVisible();
  await expect(card.getByText(/No AI model used/)).toBeVisible();
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`aura-agents-principal-${width}.png`), fullPage: true });
  }
});

