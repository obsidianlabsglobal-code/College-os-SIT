// Exercises CR-025 and PL-016 in Chromium (credential checks and agent studio pages). Not run on the build computer.
import "../scripts/environment";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// A form that changes a record's state can leave the page with its confirmation. Wait for the request to finish, then accept
// the confirmation or, if its form has gone, the absence of any error; later steps check the saved state itself.
async function settled(message: Locator) {
  const page = message.page();
  await page.waitForLoadState("networkidle");
  await expect(async () => {
    if (await message.isVisible()) return;
    const errors = (await page.locator("p.error, [role=alert]").allTextContents()).map(text => text.trim()).filter(text => text && !/^NEXUS/.test(text));
    expect(errors, "no error is shown").toEqual([]);
  }).toPass({ timeout: 8000 });
}

async function signIn(page: Page, alias: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function noOverflow(page: Page, info: { outputPath(name: string): string }, name: string, widths = [390, 1366]) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1920 ? 1080 : 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("the office checks a presented certificate, sees a flagged issuer and records the outcome; the student sees the check", async ({ page, browser }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const code = randomBytes(6).toString("hex").toUpperCase();
  let certificate = "";
  try {
    const [student, admin] = await Promise.all(["student", "admin"].map(async alias => (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id));
    certificate = (await db.query<{ id: string }>(`INSERT INTO certificate (institution_id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
      VALUES ($1,$2,'bonafide','Fictional bonafide text','["offering:x"]','issued',$3,$3,now(),$4) RETURNING id`, [f.institution, student, admin, code])).rows[0].id;
    await db.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$3,'certificate.issued')", [f.institution, admin, certificate]);

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(`/certificates?institution=${f.institution}&role=admin`);
    await page.getByRole("link", { name: "Check a presented certificate" }).click();
    await page.getByLabel("Verification code").fill(code);
    await page.getByLabel("Holder’s name as printed").fill("Asha Sen");
    await page.getByLabel("Issuing college as printed").fill("Fictional Unaccredited Institute");
    await page.getByRole("button", { name: "Run checks" }).click();
    const result = page.getByRole("region", { name: /flagged/ });
    await expect(result.getByText("Issuing college")).toBeVisible();
    await expect(result.getByText("Flagged").first()).toBeVisible();
    await expect(result.getByLabel("Outcome").locator("option").filter({ hasText: /^Authentic$/ })).toHaveCount(0);
    await result.getByLabel("Outcome").selectOption({ label: "Not authentic" });
    await result.getByLabel("Note").fill("Issuer name altered on the copy.");
    await result.getByRole("button", { name: "Record outcome" }).click();
    await settled(result.getByText("Outcome recorded with the checks shown."));
    await noOverflow(page, info, "credential-checks");

    const holder = await browser.newPage();
    await signIn(holder, "student");
    await holder.goto(`/certificates?institution=${f.institution}&role=student`);
    await expect(holder.getByText(/Checked by the office 1 time; latest .*: not authentic\./)).toBeVisible();
    await holder.close();
  } finally {
    await db.query("DELETE FROM credential_check WHERE code=$1", [code]);
    if (certificate) {
      await db.query("DELETE FROM certificate_fingerprint WHERE certificate_id=$1", [certificate]);
      await db.query("DELETE FROM audit_event WHERE entity_id=$1", [certificate]);
      await db.query("DELETE FROM certificate WHERE id=$1", [certificate]);
    }
    await db.end();
  }
});

test("the principal reads the agent studio on a phone and on wide screens", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "principal");
  await page.goto(`/aura/agents?institution=${f.institution}&role=principal`);
  await page.getByRole("link", { name: /Agent studio/ }).click();
  await expect(page.getByRole("heading", { name: "Agent studio" })).toBeVisible();
  await expect(page.getByText("This page changes nothing and runs nothing.", { exact: false })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Learning assistant" })).toBeVisible();
  await noOverflow(page, info, "agent-studio", [390, 1366, 1920]);
  await expect(page.getByRole("table", { name: "AURA agents and their configuration" })).toBeVisible();
});
