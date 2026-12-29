// The office makes a key for other software, it works, and it stops when it is taken back; on a phone and a laptop. Runs in CI. Made-up data only.
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) test(`a key for other software, at ${viewport.width} px`, async ({ page, request }) => {
  const [a, b, c] = randomBytes(3), name = `Fictional website ${b}${c}`, address = `/api/college/${f.institution}/notices`, fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` });
  await page.setViewportSize(viewport);
  expect((await request.get(address)).status()).toBe(401);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("admin")); await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`/admin/software?institution=${f.institution}&role=admin`);
  await page.getByLabel("Which software is it for?").fill(name); await page.getByRole("button", { name: "Make a key" }).click();
  const key = await page.getByLabel("The new key (shown once)").inputValue(), ask = () => request.get(address, { headers: { authorization: `Bearer ${key}` } });
  expect(key).toMatch(/^cos_/); expect((await ask()).status()).toBe(200); await fits();
  await page.getByRole("button", { name: `Take back the key for ${name}` }).click();
  await expect(page.getByRole("button", { name: `Take back the key for ${name}` })).toHaveCount(0); expect((await ask()).status()).toBe(401);
  await page.getByRole("link", { name: "How to use a key" }).click(); await expect(page.getByRole("heading", { name: "What it never gives" })).toBeVisible(); await fits();
});
