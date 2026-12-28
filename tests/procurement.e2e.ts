// covers: AD-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/procurement?institution=${f.institution}&role=${role}`;

test("a teacher requests goods, the office compares two proposals and the principal authorizes one", async ({ page }, info) => {
  const item = `Oscilloscope probes ${randomUUID().slice(0, 6)}`;
  const needed = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 30 * 86400000));
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.117" });
    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const form = page.getByRole("region", { name: "Request goods" });
    await form.getByLabel("Item").fill(item);
    await form.getByLabel("Quantity").fill("10");
    await form.getByLabel("Purpose").fill("Power electronics lab.");
    await form.getByLabel("Needed by").fill(needed);
    await form.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByRole("article", { name: item })).toContainText("Office collecting proposals");

    await signIn(page, "admin");
    await page.goto(at("admin"));
    const request = page.getByRole("article", { name: item });
    for (const [vendor, amount, days] of [["Fictional Instruments", "18500", "14"], ["Fictional Labs Supply", "16999.50", "21"]]) {
      await request.getByText("Add a proposal").click();
      await request.getByLabel("Vendor").fill(vendor);
      await request.getByLabel("Quoted amount in rupees").fill(amount);
      await request.getByLabel("Days to deliver").fill(days);
      await request.getByRole("button", { name: "Record proposal" }).click();
      await expect(request).toContainText(vendor);
      await page.reload();
    }
    await request.getByLabel("Recommendation").fill("Lower price; delivery is still before the lab starts.");
    await request.getByRole("button", { name: "Send to the principal" }).click();
    await expect(request).toContainText("With the principal");

    await signIn(page, "principal");
    await page.goto(at("principal"));
    const decide = page.getByRole("article", { name: item });
    await expect(decide).toContainText("Lowest price");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("principal"));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await decide.screenshot({ path: info.outputPath(`procurement-principal-${width}.png`) });
    }
    await decide.getByLabel("Decision").selectOption({ label: "Authorize Fictional Labs Supply (₹16,999.50)" });
    await decide.getByLabel("Reason").fill("Lower price meets the lab date.");
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide).toContainText("Leela Varma: Lower price meets the lab date.");

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    await expect(page.getByRole("article", { name: item })).toContainText("Authorized");
  } finally {
    const ids = (await db.query("SELECT id FROM procurement_request WHERE item=$1", [item])).rows.map(r => r.id);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [ids]);
    await db.query("UPDATE procurement_request SET chosen_proposal=NULL,state='declined' WHERE id=ANY($1) AND chosen_proposal IS NOT NULL", [ids]);
    await db.query("DELETE FROM procurement_proposal WHERE request_id=ANY($1)", [ids]);
    await db.query("DELETE FROM procurement_request WHERE id=ANY($1)", [ids]);
    await db.end();
  }
});
