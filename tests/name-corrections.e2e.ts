// Exercises AD-005 in a browser (not run on the build computer: Chromium cannot be downloaded there).
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out", exact: true }).isVisible()) await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
async function fits(page: Page, shot: string, info: { outputPath: (name: string) => string }) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${shot}-${width}.png`), fullPage: true });
  }
}

test("the office asks for a name correction and the principal approves it; the record shows the corrected name", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const id = randomUUID(), word = randomUUID().replace(/[^a-f]/g, "").slice(0, 6) || "abcdef";
  const signInName = `Meera Kulkarni ${word}`, corrected = `Meera Shankar Kulkarni ${word}`;
  try {
    await db.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, signInName, `${id}@nexus.example.invalid`]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.institution, id]);
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(`${at("admin", "/admin/students")}&q=${encodeURIComponent(word)}&student=${id}`);
    const record = page.getByRole("region", { name: signInName });
    await record.getByText("Correct the name on college records").click();
    await record.locator("input[name=name]").fill(corrected);
    await record.locator("form:has(input[name=name]) input[name=reason]").fill("Spelling on the admission letter");
    await record.getByRole("button", { name: "Request name correction", exact: true }).click();
    const waiting = page.getByRole("region", { name: "Name corrections waiting for a decision" });
    await expect(waiting.getByRole("article", { name: `Name correction for ${signInName}` })).toContainText("You asked for this, so someone else decides it.");
    await fits(page, "name-correction-requested", info);

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "principal");
    await page.goto(at("principal", "/approvals/delegated"));
    const item = page.getByRole("article", { name: `Name correction for ${signInName}` });
    await item.locator("select[name=decision]").selectOption("approve");
    await item.locator("input[name=reason]").fill("Admission letter checked");
    await item.getByRole("button", { name: "Record name decision", exact: true }).click();
    await expect(page.getByRole("region", { name: "Name corrections waiting for a decision" }).getByText("No name corrections are waiting.")).toBeVisible();
    await fits(page, "name-correction-principal", info);

    await signIn(page, "admin");
    await page.goto(`${at("admin", "/admin/students")}&q=${encodeURIComponent(word)}&student=${id}`);
    await expect(page.getByRole("heading", { name: corrected, exact: true })).toBeVisible();
    await expect(page.getByText(`Sign-in name: ${signInName}.`)).toBeVisible();
    await fits(page, "name-correction-record", info);
  } finally {
    await db.query("DELETE FROM record_name WHERE account_id=$1", [id]);
    await db.query("DELETE FROM name_correction WHERE account_id=$1", [id]);
    await db.query("DELETE FROM audit_event WHERE subject_id=$1", [id]);
    await db.query("DELETE FROM membership WHERE account_id=$1", [id]);
    await db.query('DELETE FROM "user" WHERE id=$1', [id]);
    await db.end();
  }
});
