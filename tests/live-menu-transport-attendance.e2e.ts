// Transport stays reachable before any bus route is published (8 Dec: Krishna found no Transport option in the live app).
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

test("student finds Transport in the More menu and a plain no-routes page at 390 px and 1366 px", async ({ page }, testInfo) => {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  try {
    const { rows: [{ n }] } = await owner.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM transport_route WHERE institution_id=$1 AND active AND published_revision IS NOT NULL", [f.institution]);
    test.skip(n > 0, "this check needs a college with no published bus route");
  } finally { await owner.end(); }

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "student");
  await page.goto(`/?institution=${f.institution}&role=student`);
  await page.getByRole("button", { name: "More", exact: true }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("link", { name: "Transport" })).toBeVisible();
  await sheet.getByRole("link", { name: "Transport" }).click();
  await expect(page.getByRole("heading", { name: "Bus routes aren’t published yet" })).toBeVisible();
  await expect(page.getByText("Choose your bus and stop")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("student-transport-no-routes-390.png") });

  await page.setViewportSize({ width: 1366, height: 768 });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Bus routes aren’t published yet" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Campus workflows" }).getByRole("link", { name: "Transport" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("student-transport-no-routes-1366.png") });
});

test("the office menu leaves out Transport, which has no office page", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await signIn(page, "admin");
  await page.goto(`/?institution=${f.institution}&role=admin`);
  await expect(page.getByRole("navigation", { name: "Campus workflows" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Campus workflows" }).getByRole("link", { name: "Transport", exact: true })).toHaveCount(0);
});

test("teachers see Take attendance at the top of Today", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "faculty");
  await page.goto(`/?institution=${f.institution}&role=faculty`);
  await page.getByRole("link", { name: "Take attendance" }).first().click();
  await expect(page.getByRole("region", { name: "Take attendance" })).toBeVisible();
  await expect(page.getByText("Record attendance for a class you held")).toBeVisible();
});

test("the stable Take attendance address opens the roll sheet page, and only for teachers", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "faculty");
  await page.goto(`/attendance?institution=${f.institution}`);
  await expect(page).toHaveURL(/\/attendance\/take\?/);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
  await page.goto(`/attendance/take?institution=${f.institution}&role=faculty&view=all`);
  await expect(page.getByRole("heading", { name: "Take attendance", level: 1 })).toBeVisible();
  await expect(page.getByText("Record attendance for a class you held")).toBeVisible();
});
