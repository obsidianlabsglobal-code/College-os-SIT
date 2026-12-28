// covers: ID-013
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { heightOf } from "./support/size";

async function signIn(page: Page, alias: string) {
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
async function noSidewaysScroll(page: Page, width: number) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

for (const [width, height, area] of [[390, 844, "Examinations"], [1366, 768, "Library"]] as const)
  test(`the office records an adoption decision and a training session, and the owner confirms it, at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
    const marker = `e2e ${width} ${Date.now()}`;
    try {
      await signIn(page, "admin");
      await page.goto(`/admin/pilot-health?institution=${f.institution}&role=admin`);
      await expect(page.getByRole("region", { name: "App use in the college" })).toBeVisible();
      await page.getByRole("link", { name: "Record decisions, training and replies" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "App use in the college" })).toBeVisible();
      await noSidewaysScroll(page, width);

      const decisions = page.getByRole("region", { name: "Decisions by area" });
      await decisions.getByText("Record a decision", { exact: true }).click();
      await decisions.getByLabel("Area of college work").selectOption({ label: area });
      await decisions.getByLabel("What NEXUS does there").selectOption({ label: "Overlay: NEXUS beside it, read-only" });
      await decisions.getByLabel("Current system (optional)").fill("Department spreadsheet");
      await decisions.getByLabel("Owner who agrees").selectOption({ label: "Leela Varma · Principal" });
      await decisions.getByLabel("Reason").fill(`Keep the current system while staff learn NEXUS (${marker})`);
      const record = decisions.getByRole("button", { name: "Record decision", exact: true });
      expect(await heightOf(record)).toBeGreaterThanOrEqual(44);
      await record.click();
      await expect(decisions.getByRole("status")).toContainText("Decision recorded.");
      await expect(decisions.getByText("Awaiting Leela Varma to confirm").filter({ visible: true }).first()).toBeVisible();

      const training = page.getByRole("region", { name: "Staff training" });
      await training.getByText("Record a training session", { exact: true }).click();
      await training.getByLabel("Topic").fill(`Overlay walkthrough ${marker}`);
      await training.getByLabel("Who ran it").fill("Obsidian Labs onboarding team");
      await training.getByRole("checkbox", { name: /Leela Varma/ }).check();
      await training.getByRole("button", { name: "Record session", exact: true }).click();
      await expect(training.getByRole("status")).toContainText("Training session recorded.");
      const session = training.getByRole("article", { name: `Overlay walkthrough ${marker}` });
      await session.getByLabel("Attendance").selectOption("attended");
      await session.getByRole("button", { name: "Save attendance for Leela Varma" }).click();
      await expect(session.getByRole("status")).toContainText("Attendance saved.");
      await noSidewaysScroll(page, width);
      await page.screenshot({ path: info.outputPath(`adoption-office-${width}.png`), fullPage: true });

      await signIn(page, "principal");
      await page.goto(`/work?institution=${f.institution}&role=principal`);
      await page.getByRole("link", { name: "App use in the college" }).click();
      const owned = page.getByRole("region", { name: "Decisions you own" });
      const card = owned.getByRole("article", { name: area });
      await expect(card).toContainText("Awaiting you");
      await expect(page.getByRole("region", { name: "Your training" })).toContainText(`Overlay walkthrough ${marker}`);
      await noSidewaysScroll(page, width);
      const confirm = card.getByRole("button", { name: `Confirm ${area} decision`, exact: true });
      expect(await heightOf(confirm)).toBeGreaterThanOrEqual(44);
      await confirm.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("status").filter({ hasText: "You confirmed this decision." })).toBeVisible();  // shown by the page after the form leaves
      await page.reload();
      await expect(owned.getByRole("article", { name: area })).toContainText("Confirmed");
      await noSidewaysScroll(page, width);
      await page.screenshot({ path: info.outputPath(`adoption-owner-${width}.png`), fullPage: true });
    } finally {
      const { rows } = await owner.query<{ id: string }>(`SELECT id FROM adoption_decision WHERE institution_id=$1 AND reason LIKE $2
        UNION ALL SELECT id FROM training_session WHERE institution_id=$1 AND topic LIKE $2`, [f.institution, `%${marker}%`]);
      const ids = rows.map(r => r.id);
      await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [f.institution, ids]);
      await owner.query("DELETE FROM training_invitation WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [f.institution, ids]);
      await owner.query("DELETE FROM training_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, ids]);
      await owner.query("DELETE FROM adoption_decision WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, ids]);
      await owner.end();
    }
  });
