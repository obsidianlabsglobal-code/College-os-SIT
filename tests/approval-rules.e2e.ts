// Exercises AD-016 in a browser (not run on the build computer: Chromium cannot be downloaded there).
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

test("the principal lends policy decisions to a department head, who approves a draft under the rule; the principal then revokes it", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6), title = `Lab safety ${tag}`;
  try {
    const { rows: [admin] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
    const { rows: [policy] } = await db.query("INSERT INTO policy (institution_id,kind,title,audience,created_by) VALUES ($1,'general',$2,'everyone',$3) RETURNING id",
      [f.institution, title, admin.id]);
    await db.query("INSERT INTO policy_version (institution_id,policy_id,version,body,drafted_by) VALUES ($1,$2,1,'Wear goggles in every lab.',$3)", [f.institution, policy.id, admin.id]);

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "principal");
    await page.goto(at("principal", "/approvals/delegated"));
    const lend = page.getByRole("region", { name: "Lend decisions" });
    await lend.locator("select[name=kind]").selectOption("policy");
    await lend.locator("select[name=delegate]").selectOption({ label: "Dev Iyer" });
    await lend.locator("input[name=days]").fill("7");
    await lend.locator("input[name=reason]").fill(`Covering while on leave ${tag}`);
    await lend.getByRole("button", { name: "Lend decisions", exact: true }).click();
    await expect(lend.getByRole("article", { name: "Rule for Dev Iyer" }).first()).toContainText("Active");
    await fits(page, "approval-rule-lent", info);

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "hod");
    await page.goto(at("hod", "/approvals/delegated"));
    const item = page.getByRole("article", { name: title });
    await expect(item).toContainText("Wear goggles in every lab.");
    await item.locator("select[name=decision]").selectOption("approve");
    await item.locator("input[name=reason]").fill("Approved while covering");
    await item.getByRole("button", { name: "Record policy decision", exact: true }).click();
    await expect(page.getByRole("article", { name: title })).toHaveCount(0);
    await fits(page, "approval-rule-delegate", info);

    await signIn(page, "principal");
    await page.goto(at("principal", "/approvals/delegated"));
    const rule = page.getByRole("article", { name: "Rule for Dev Iyer" }).first();
    await expect(rule).toContainText(`${title} · Approved · Approved while covering`);
    await rule.getByRole("button", { name: "Revoke rule", exact: true }).click();
    await expect(page.getByRole("article", { name: "Rule for Dev Iyer" }).first()).toContainText("Revoked");
  } finally {
    const rules = (await db.query("SELECT id FROM approval_rule WHERE institution_id=$1 AND reason LIKE $2", [f.institution, `% ${tag}`])).rows.map(r => r.id);
    await db.query("DELETE FROM delegated_decision WHERE institution_id=$1 AND rule_id=ANY($2)", [f.institution, rules]);
    await db.query("DELETE FROM approval_rule WHERE institution_id=$1 AND id=ANY($2)", [f.institution, rules]);
    await db.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id IN (SELECT id FROM policy WHERE institution_id=$1 AND title=$2)", [f.institution, title]);
    await db.query("DELETE FROM policy WHERE institution_id=$1 AND title=$2", [f.institution, title]);
    await db.end();
  }
});
