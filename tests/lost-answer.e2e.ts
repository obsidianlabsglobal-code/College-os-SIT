// covers: AD-020
// The office received the request, but the answer never reached the phone: the words stay, and pressing again stores nothing twice.
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a request whose answer is lost keeps its words and is stored once", async ({ page }) => {
  const words = `Fictional lost answer ${randomUUID().slice(0, 8)}`, db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const stored = async () => (await db.query("SELECT 1 FROM service_request WHERE description=$1", [words])).rowCount;
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.77.12" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/requests?institution=${f.institution}&role=student`);
    const box = page.getByLabel("Purpose and delivery needs");
    await box.fill(words);
    let lost = false;
    await page.route("**/requests**", async route => {
      if (lost || route.request().method() !== "POST") return route.continue();
      lost = true;
      await route.fetch();  // the server does its work
      await route.abort("connectionreset");
    });
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByText(/The connection was lost before an answer came/)).toBeVisible();
    await expect(box).toHaveValue(words);
    expect(await stored()).toBe(1);
    await page.getByRole("button", { name: "Submit request" }).click();
    await expect(page.getByText(/Sent to the office/)).toBeVisible();
    expect(await stored()).toBe(1);
  } finally {
    await db.query("DELETE FROM service_request WHERE description=$1", [words]);
    await db.end();
  }
});
