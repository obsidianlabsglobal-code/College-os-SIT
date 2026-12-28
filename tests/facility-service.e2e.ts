// covers: OP-006, OP-015, OP-016, OP-011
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
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, kind: string) => `/cases?institution=${f.institution}&role=${role}&kind=${kind}`;
async function fits(page: Page, name: string, info: { outputPath: (p: string) => string }) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("a reporter confirms a resolved repair from its history, and the principal approves a new safety response window", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6);
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const hadPolicy = !!(await db.query("SELECT 1 FROM incident_response_policy WHERE institution_id=$1", [f.institution])).rowCount;
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.93" });
    await signIn(page, "student");
    await page.goto(at("student", "facility"));
    await page.getByLabel("Subject").fill(`Tap leaking ${tag}`);
    await page.getByLabel("Details").fill("The tap outside Room 101 does not close.");
    await page.getByRole("button", { name: "Report repair" }).click();
    await expect(page.getByRole("article", { name: `Tap leaking ${tag}` })).toContainText("Open");

    await signIn(page, "admin");
    await page.goto(at("admin", "facility"));
    const repair = page.getByRole("article", { name: `Tap leaking ${tag}` });
    await repair.getByLabel("Owner").selectOption({ label: "Mira Bose" });
    await repair.getByRole("button", { name: "Assign" }).click();
    await repair.getByText("Close this case").click();
    await repair.getByLabel("Reason").fill("Replaced the washer");
    await repair.getByRole("button", { name: "Record outcome" }).click();
    await expect(repair).toContainText("Outcome: Replaced the washer");

    await signIn(page, "student");
    await page.goto(at("student", "facility"));
    const mine = page.getByRole("article", { name: `Tap leaking ${tag}` });
    await mine.getByText("History").click();
    await expect(mine).toContainText("Owner assigned");
    await expect(mine).not.toContainText("Mira Bose");
    await mine.getByRole("button", { name: "Confirm it is fixed" }).focus();
    await expect(mine.getByRole("button", { name: "Confirm it is fixed" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(mine).toContainText("confirmed fixed");
    await expect(mine.getByText("Not fixed? Reopen")).toHaveCount(0);
    await expect(mine).toContainText("Confirmed fixed");
    await fits(page, "repair-confirmed", info);

    await signIn(page, "admin");
    await page.goto(at("admin", "safety"));
    const window = page.getByRole("region", { name: "Response window" });
    await expect(window).toContainText("24 hours");
    await window.getByText("Propose a different window").click();
    await window.getByLabel("Hours before a report is flagged").fill("4");
    await window.getByLabel("Reason").fill(`Hazards need a same-day response ${tag}`);
    await window.getByRole("button", { name: "Send to the principal" }).click();
    await expect(window).toContainText("Proposed by Mira Bose: 4 hours");
    await fits(page, "response-window-proposed", info);

    await signIn(page, "principal");
    await page.goto(at("principal", "safety"));
    const decide = page.getByRole("region", { name: "Response window" });
    await decide.getByRole("button", { name: "Approve new window" }).click();
    await expect(decide).toContainText("4 hours");
    await expect(decide).toContainText("Approved by Leela Varma");
    await fits(page, "response-window-approved", info);
  } finally {
    const caseIds = (await db.query("SELECT id FROM case_record WHERE title LIKE $1", [`% ${tag}`])).rows.map(r => r.id);
    await db.query("DELETE FROM notification WHERE entity_id=ANY($1)", [caseIds]);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [caseIds]);
    await db.query("DELETE FROM case_note WHERE case_id=ANY($1)", [caseIds]);
    await db.query("DELETE FROM case_record WHERE id=ANY($1)", [caseIds]);
    if (!hadPolicy) await db.query("DELETE FROM incident_response_policy WHERE institution_id=$1", [f.institution]);
    await db.end();
  }
});
