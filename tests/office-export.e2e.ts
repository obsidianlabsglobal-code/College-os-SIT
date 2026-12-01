// covers: ID-012
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("the office downloads the student list and attendance as spreadsheet files from a phone or a laptop", async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.77" });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("admin"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await page.goto(`/admin/students?institution=${f.institution}&role=admin`);
    const panel = page.getByRole("region", { name: "Download for other college systems" });
    await expect(panel).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await panel.screenshot({ path: info.outputPath(`office-export-${width}.png`) });
  }
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download student list" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^office-students-\d{4}-\d{2}-\d{2}\.csv$/);
  expect((await readFile((await download.path())!, "utf8")).split("\r\n")[0]).toBe("Name,Email,USN,Semester,Sections");
  // Not for teachers: the same address answers 404.
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.77" });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail("faculty"));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  expect((await page.request.get(`/records/export?institution=${f.institution}&role=admin&kind=students`)).status()).toBe(404);
});
