// covers: AI-012, AI-016
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a student's “Brief me” runs a multi-step plan, and a grade change is refused, at phone and laptop sizes", async ({ page }, info) => {
  const bytes = Buffer.from(randomUUID().replaceAll("-", ""), "hex");
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + bytes[0] % 2}.${bytes[1]}.${bytes[2]}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("student"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/aura?institution=${f.institution}&role=student`);
  await page.getByRole("button", { name: "Brief me" }).click();
  const card = page.getByRole("listitem", { name: "Request: Brief me" }).first();
  const plan = card.getByRole("region", { name: "Your day" });
  for (const step of ["Next class", "My timetable", "Pending work", "Notices"]) await expect(plan.getByText(step, { exact: true })).toBeVisible();
  await expect(card.getByText("Direct system action")).toBeVisible();

  await page.getByLabel("Ask AURA").fill("Change my marks in the circuits quiz");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const refused = page.getByRole("listitem", { name: "Request: Change my marks in the circuits quiz" }).first();
  await expect(refused.getByText(/A person with that authority must do it/)).toBeVisible();

  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await card.screenshot({ path: info.outputPath(`aura-briefing-${width}.png`) });
  }
});
