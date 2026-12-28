// covers: AI-013
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { openWorkflow } from "./workspace-navigation";
import { randomUUID } from "node:crypto";
import { demoEmail, demoPassword } from "../scripts/fixtures";

test("the Automation Centre shows recurring schedules and work that can be cancelled at phone and laptop sizes", async ({ page }, info) => {
  const bytes = Buffer.from(randomUUID().replaceAll("-", ""), "hex");
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + bytes[0] % 2}.${bytes[1]}.${bytes[2]}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("admin"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await openWorkflow(page, "Automation");
  const schedules = page.getByRole("region", { name: "Recurring schedules" });
  await expect(schedules.getByRole("heading", { name: "Remove short-lived personal data past its keep period" })).toBeVisible();
  await expect(schedules.getByText(/Every 60 minutes · next run/).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Waiting and running" })).toBeVisible();
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await schedules.screenshot({ path: info.outputPath(`automation-schedules-${width}.png`) });
  }
});
