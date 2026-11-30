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

test("the office records the purchase order and the requesting teacher records the goods' receipt", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const suffix = randomUUID().slice(0, 6).toUpperCase(), item = `Order browser probes ${suffix}`;
  const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
  const [admin, principal, faculty] = [await id("admin"), await id("principal"), await id("faculty")];
  try {
    // An authorized request with two compared proposals, as the principal would leave it.
    const { rows: [request] } = await db.query(`INSERT INTO procurement_request (institution_id,department_id,requested_by,item,quantity,purpose,needed_by,state,submitted_by,submitted_at,recommendation)
      VALUES ($1,$2,$3,$4,4,'Signals lab.',$5,'submitted',$6,clock_timestamp(),'Compared.') RETURNING id`, [f.institution, f.department, faculty, item, date(20), admin]);
    const proposals: string[] = [];
    for (const [vendor, amount] of [["Fictional Probe Works", "2400"], ["Fictional Bench Co", "2900"]]) {
      proposals.push((await db.query("INSERT INTO procurement_proposal (institution_id,request_id,vendor,amount,delivery_days,recorded_by) VALUES ($1,$2,$3,$4,7,$5) RETURNING id",
        [f.institution, request.id, vendor, amount, admin])).rows[0].id);
    }
    await db.query(`UPDATE procurement_request SET state='authorized',chosen_proposal=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason='Lowest price.',budget_check='no_budget'
      WHERE institution_id=$1 AND id=$2`, [f.institution, request.id, proposals[0], principal]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.141" });
    await signIn(page, "admin");
    const office = `/procurement?institution=${f.institution}&role=admin`;
    await page.goto(office);
    const card = page.getByRole("article", { name: item });
    await expect(card).toContainText("The office has not recorded the order yet.");
    await card.getByLabel("Order reference").fill(`po-${suffix}`);
    await card.getByLabel("Order date").fill(date(0));
    await card.getByRole("button", { name: "Record order" }).click();
    await expect(card).toContainText(`Order PO-${suffix} issued on ${date(0)} by Mira Bose.`);
    await page.reload();
    await expect(card).toContainText(`Order PO-${suffix} issued on ${date(0)}`);
    await expect(card.getByRole("button", { name: "Record order" })).toHaveCount(0);

    await signIn(page, "faculty");
    const teacher = `/procurement?institution=${f.institution}&role=faculty`;
    await page.goto(teacher);
    await card.getByLabel("Date received").fill(date(1));
    await card.getByLabel("What arrived").fill("Four probes.");
    await card.getByRole("button", { name: "Record receipt" }).click();
    await expect(card.getByText("The receipt date cannot be in the future.")).toBeVisible();
    await card.getByLabel("Date received").fill(date(0));
    await card.getByRole("button", { name: "Record receipt" }).click();
    await expect(card).toContainText(`Received on ${date(0)}, recorded by Riya Rao: Four probes.`);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(teacher);
      await expect(card).toContainText("Received on");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await card.screenshot({ path: info.outputPath(`procurement-order-${width}.png`) });
    }
  } finally {
    const ids = (await db.query("SELECT id FROM procurement_request WHERE item=$1", [item])).rows.map(r => r.id);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [ids]);
    await db.query("DELETE FROM audit_event WHERE entity_id=ANY($1)", [ids]);
    await db.query("UPDATE procurement_request SET chosen_proposal=NULL,state='declined',order_reference=NULL,ordered_on=NULL,ordered_by=NULL,ordered_at=NULL,received_on=NULL,received_note=NULL,received_by=NULL,received_at=NULL WHERE id=ANY($1)", [ids]);
    await db.query("DELETE FROM procurement_proposal WHERE request_id=ANY($1)", [ids]);
    await db.query("DELETE FROM procurement_request WHERE id=ANY($1)", [ids]);
    await db.end();
  }
});
