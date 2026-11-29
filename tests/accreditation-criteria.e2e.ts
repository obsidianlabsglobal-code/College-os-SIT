// covers: LE-017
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

test("the office proposes a criterion, the principal approves it, and department heads can then cite against it", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const code = `7.${randomUUID().slice(0, 6)}`, framework = "Test framework", title = "Test student support criterion";
  const label = `${framework} ${code} · ${title}`, record = randomUUID();
  // A verified record of the HOD's department, so the HOD has something to cite.
  const { rows: [who] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS faculty,(SELECT id FROM "user" WHERE email=$2) AS hod`, [demoEmail("faculty"), demoEmail("hod")]);
  await db.query(`INSERT INTO development_record (institution_id,id,faculty_id,department_id,title,completed_on,hours,evidence,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3,$4,'Test mentoring workshop',current_date-7,8,'Certificate on file','verified',$5,now(),'Certificate checked')`, [f.institution, record, who.faculty, f.department, who.hod]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.12" });
    await signIn(page, "admin");
    await page.goto(`/accreditation?institution=${f.institution}&role=admin`);
    const propose = page.getByRole("region", { name: "Propose a criterion" });
    await propose.getByLabel("Framework").fill(framework);
    await propose.getByLabel("Code").fill(code);
    await propose.getByLabel("Criterion title").fill(title);
    await propose.getByLabel("What it asks for").fill("Mentoring and student support records for each department");
    await propose.getByLabel("Applies to").selectOption({ label: "Each department" });
    await propose.getByRole("button", { name: "Send to the principal" }).click();
    await expect(propose.getByRole("status")).toContainText("Criterion sent to the principal.");

    await signIn(page, "principal");
    await page.goto(`/accreditation?institution=${f.institution}&role=principal`);
    const decide = page.getByRole("article", { name: `Decide ${label}` });
    // Returning without a reason is refused; approving adds it to the catalogue.
    await decide.getByLabel("Decision").selectOption({ label: "Return" });
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide.getByRole("alert")).toContainText("Give a reason for returning the criterion.");
    await decide.getByLabel("Decision").selectOption({ label: "Approve" });
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("region", { name: label })).toContainText("No approved evidence yet");

    await signIn(page, "hod");
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/accreditation?institution=${f.institution}&role=hod`);
      await expect(page.getByRole("region", { name: "Propose a criterion" })).toHaveCount(0);
      await expect(page.getByRole("combobox", { name: "Criterion" }).locator("option", { hasText: label })).toHaveCount(1);
      if (width > 1000) await expect(page.getByRole("table", { name: "Criteria catalogue" })).toContainText(code);
      else await expect(page.getByRole("region", { name: "Criteria catalogue" }).getByText(label).filter({ visible: true }).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`accreditation-criteria-${width}.png`), fullPage: true });
    }
    await signIn(page, "faculty");
    expect((await page.goto(`/accreditation?institution=${f.institution}&role=faculty`))?.status()).toBe(404);
  } finally {
    const ids = "SELECT id FROM accreditation_criterion WHERE framework=$1 AND code=$2";
    await db.query(`DELETE FROM audit_event WHERE entity_id IN (${ids})`, [framework, code]);
    await db.query("DELETE FROM accreditation_criterion WHERE framework=$1 AND code=$2", [framework, code]);
    await db.query("DELETE FROM development_record WHERE id=$1", [record]);
    await db.end();
  }
});
