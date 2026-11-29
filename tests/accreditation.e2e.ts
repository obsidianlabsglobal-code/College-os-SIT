// covers: DH-024, LE-017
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

test("the department head cites a verified record and the principal approves it with its provenance", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const record = randomUUID(), title = `Test drives workshop ${record.slice(0, 6)}`, criterionId = randomUUID(), criterion = `Test framework 5.${record.slice(0, 6)} · Test criterion five`;
  const { rows: [who] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS faculty,(SELECT id FROM "user" WHERE email=$2) AS hod,
    (SELECT id FROM "user" WHERE email=$3) AS admin,(SELECT id FROM "user" WHERE email=$4) AS principal`, [demoEmail("faculty"), demoEmail("hod"), demoEmail("admin"), demoEmail("principal")]);
  // LE-017: evidence is filed under an approved criterion of the catalogue.
  await db.query(`INSERT INTO accreditation_criterion (institution_id,id,framework,code,title,description,applicability,state,proposed_by,decided_by,decided_at)
    VALUES ($1,$2,'Test framework',$3,'Test criterion five','Fictional description','department','approved',$4,$5,now())`, [f.institution, criterionId, `5.${record.slice(0, 6)}`, who.admin, who.principal]);
  await db.query(`INSERT INTO development_record (institution_id,id,faculty_id,department_id,title,completed_on,hours,evidence,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3,$4,$5,current_date-7,8,'Certificate on file','verified',$6,now(),'Certificate checked')`, [f.institution, record, who.faculty, f.department, title, who.hod]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.75" });
    await signIn(page, "hod");
    await page.goto(`/accreditation?institution=${f.institution}&role=hod`);
    await page.getByRole("combobox", { name: "Criterion" }).selectOption({ label: criterion });
    await page.getByLabel("What this record shows").fill("Faculty trained in electric drives");
    await page.getByRole("combobox", { name: "Record" }).selectOption({ label: `Verified development record · Riya Rao · ${title} · ${(await db.query("SELECT name FROM department WHERE id=$1", [f.department])).rows[0].name}` });
    await page.getByRole("button", { name: "Submit evidence" }).click();
    await expect(page.getByRole("heading", { name: criterion })).toBeVisible();

    await signIn(page, "principal");
    await page.goto(`/accreditation?institution=${f.institution}&role=principal`);
    const item = page.getByRole("article", { name: `${criterion} · Riya Rao · ${title}` });
    await item.getByLabel("Reason").fill("Matches the certificate");
    await item.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("region", { name: "Awaiting your decision" }).getByRole("article", { name: `${criterion} · Riya Rao · ${title}` })).toHaveCount(0);

    await signIn(page, "hod");
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/accreditation?institution=${f.institution}&role=hod`);
      const section = page.getByRole("region", { name: criterion });
      await expect(section.getByText("Verified by Dev Iyer").filter({ visible: true }).first()).toBeVisible();
      if (width > 1000) await expect(section.getByRole("table", { name: `Evidence for ${criterion}` })).toContainText("Approved");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`accreditation-${width}.png`), fullPage: true });
    }
    await signIn(page, "faculty");
    expect((await page.goto(`/accreditation?institution=${f.institution}&role=faculty`))?.status()).toBe(404);
  } finally {
    await db.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM accreditation_evidence WHERE source_id=$1)", [record]);
    await db.query("DELETE FROM accreditation_evidence WHERE source_id=$1", [record]);
    await db.query("DELETE FROM development_record WHERE id=$1", [record]);
    await db.query("DELETE FROM accreditation_criterion WHERE id=$1", [criterionId]);
    await db.end();
  }
});
