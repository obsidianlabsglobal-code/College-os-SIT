import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

// ID-009 temporary suspension: the office suspends a teacher, who then finds no workspace at this college, and
// reinstates them. Fictional data only.
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("the office suspends and reinstates a teacher's access", async ({ page }, testInfo) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.78" });
    await signIn(page, "admin");
    await page.goto(`/admin?institution=${f.institution}&role=admin&view=access#suspension-title`);
    const panel = page.getByRole("region", { name: "Pause access for a while" });
    await panel.getByLabel("Person to pause").selectOption({ label: "Rohan Roy" });
    await panel.getByLabel("Reason").fill("Fictional inquiry");
    await panel.getByRole("button", { name: "Review pause" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Pause access" }).click();
    await expect(page.getByRole("status")).toContainText("Access paused");
    await expect(panel).toContainText("Rohan Roy · Paused until you give it back");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: testInfo.outputPath("suspension-390.png"), fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });

    await signIn(page, "replacement");
    await expect(page.getByRole("heading", { name: "Not joined yet" })).toBeVisible();
    await expect(page.getByText(/is suspended/)).toBeVisible();
    // The home page shows "No workspace yet" to anyone without one; a page that resolves the workspace refuses it.
    expect((await page.goto(`/timetable?institution=${f.institution}&role=faculty`))?.status()).toBe(404);

    await signIn(page, "admin");
    await page.goto(`/admin?institution=${f.institution}&role=admin&view=access#suspension-title`);
    await panel.getByRole("button", { name: "Give access back" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Give access back" }).click();
    await expect(page.getByRole("status")).toContainText("Access given back");
    await signIn(page, "replacement");
    await expect(page.getByRole("heading", { name: "Not joined yet" })).toHaveCount(0);
  } finally {
    await db.query("UPDATE account_suspension SET lifted_at=clock_timestamp() WHERE lifted_at IS NULL AND account_id=(SELECT id FROM \"user\" WHERE email=$1)", [demoEmail("replacement")]);
    await db.end();
  }
});
