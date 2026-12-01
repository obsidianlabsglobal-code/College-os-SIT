// covers: AD-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const year = () => { const [y, m] = date(0).split("-").map(Number); const start = m >= 4 ? y : y - 1; return `${start}-${String((start + 1) % 100).padStart(2, "0")}`; };

test("the principal sees the department's remaining budget and a proposal above it is refused", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const item = `Budget check probes ${randomUUID().slice(0, 6)}`, title = `Budget check browser ${randomUUID().slice(0, 6)}`;
  const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
  const [admin, principal, hod] = [await id("admin"), await id("principal"), await id("hod")];
  try {
    // Seed an approved budget with a ₹17,000 head for the department and a request with two quotes, one above it.
    const { rows: [budget] } = await db.query(`INSERT INTO budget (institution_id,financial_year,title,state,drafted_by,submitted_by,decided_by,decided_at)
      VALUES ($1,$2,$3,'approved',$4,$4,$5,clock_timestamp()) RETURNING id`, [f.institution, year(), title, admin, principal]);
    await db.query("INSERT INTO budget_head (institution_id,budget_id,revision,position,name,department_id,allocated_paise) VALUES ($1,$2,1,1,'Laboratory consumables',$3,1700000)",
      [f.institution, budget.id, f.department]);
    const { rows: [request] } = await db.query(`INSERT INTO procurement_request (institution_id,department_id,requested_by,item,quantity,purpose,needed_by)
      VALUES ($1,$2,$3,$4,10,'Power electronics lab.',$5) RETURNING id`, [f.institution, f.department, hod, item, date(30)]);
    for (const [vendor, amount] of [["Fictional Instruments", "18500"], ["Fictional Labs Supply", "16999.50"]]) {
      await db.query("INSERT INTO procurement_proposal (institution_id,request_id,vendor,amount,delivery_days,recorded_by) VALUES ($1,$2,$3,$4,14,$5)",
        [f.institution, request.id, vendor, amount, admin]);
    }
    await db.query("UPDATE procurement_request SET state='submitted',submitted_by=$3,submitted_at=clock_timestamp(),recommendation='Compared.' WHERE institution_id=$1 AND id=$2",
      [f.institution, request.id, admin]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.131" });
    await signIn(page, "principal");
    const at = `/procurement?institution=${f.institution}&role=principal`;
    await page.goto(at);
    const decide = page.getByRole("article", { name: item });
    await expect(decide).toContainText("Remaining budget balance: ₹17,000.00 (largest head: Laboratory consumables)");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await decide.screenshot({ path: info.outputPath(`procurement-budget-${width}.png`) });
    }
    await decide.getByRole("combobox", { name: /^Decision/ }).selectOption({ label: "Authorize Fictional Instruments (₹18,500.00)" });
    await decide.getByLabel("Reason").fill("Faster delivery.");
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide.getByText("more than the remaining budget balance")).toBeVisible();
    await page.reload();
    await expect(decide).toContainText("With the principal");

    await decide.getByRole("combobox", { name: /^Decision/ }).selectOption({ label: "Authorize Fictional Labs Supply (₹16,999.50)" });
    await decide.getByLabel("Reason").fill("Within the budget.");
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide).toContainText("Authorized within the budget balance of ₹17,000.00 at the time.");
  } finally {
    const ids = (await db.query("SELECT id FROM procurement_request WHERE item=$1", [item])).rows.map(r => r.id);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [ids]);
    await db.query("DELETE FROM audit_event WHERE entity_id=ANY($1)", [ids]);
    await db.query("UPDATE procurement_request SET chosen_proposal=NULL,state='declined' WHERE id=ANY($1) AND chosen_proposal IS NOT NULL", [ids]);
    await db.query("DELETE FROM procurement_proposal WHERE request_id=ANY($1)", [ids]);
    await db.query("DELETE FROM procurement_request WHERE id=ANY($1)", [ids]);
    await db.query("DELETE FROM budget_head WHERE budget_id IN (SELECT id FROM budget WHERE title=$1)", [title]);
    await db.query("DELETE FROM budget WHERE title=$1", [title]);
    await db.end();
  }
});
