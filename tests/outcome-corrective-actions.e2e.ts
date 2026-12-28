// covers: DH-013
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
const at = (role: string) => `/outcomes?institution=${f.institution}&role=${role}&offering=${f.offering}`;
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));

test("the HOD raises a corrective action on an outcome that needs support, and the teacher sees it", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), title = `Extra tutorial ${tag}`;
  const ids = { co: randomUUID(), assignment: randomUUID() };
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [people] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS faculty,(SELECT id FROM "user" WHERE email=$2) AS student,
      (SELECT id FROM "user" WHERE email=$3) AS hod`, [demoEmail("faculty"), demoEmail("student"), demoEmail("hod")]);
    await db.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
      VALUES ($1,$2,$3,'CO83','Fictional outcome','approved',$4,$5,'Fictional')`, [f.institution, ids.co, f.course, people.faculty, people.hod]);
    await db.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',10,now()-interval '5 days')`, [f.institution, ids.assignment, f.offering, `Corrective check ${tag}`]);
    const { rows: [s] } = await db.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
      VALUES ($1,$2,$3,'Fictional',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [f.institution, ids.assignment, people.student]);
    await db.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,2,'Fictional',now())", [f.institution, s.id]);
    await db.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4)", [f.institution, ids.assignment, ids.co, people.faculty]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.184" });
    await signIn(page, "hod");
    await page.goto(at("hod"));
    const section = page.getByRole("region", { name: "Corrective actions" });
    await section.getByText("Raise a corrective action for CO83").click();
    await section.getByLabel("Action", { exact: true }).fill(title);
    await section.getByLabel("How success is measured").fill("CO83 at level 2 in the next test");
    await section.getByLabel("Owner").selectOption({ label: "Riya Rao" });
    await section.getByLabel("Due").fill(ist(14));
    await section.getByRole("button", { name: "Raise action for CO83" }).click();
    await expect(section.getByText(`CO83 · ${title}`)).toBeVisible();
    await expect(section).toContainText("raised at level 0 (0% attained)");
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(at("hod"));
      await expect(page.getByRole("region", { name: "Corrective actions" })).toContainText(title);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Corrective actions" }).screenshot({ path: info.outputPath(`corrective-actions-hod-${width}.png`) });
    }

    await signIn(page, "faculty");
    for (const [width, height] of [[390, 844], [1366, 768]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty"));
      const mine = page.getByRole("region", { name: "Corrective actions" });
      await expect(mine).toContainText(`CO83 · ${title}`);
      await expect(mine.getByRole("button", { name: /Raise action/ })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await mine.screenshot({ path: info.outputPath(`corrective-actions-teacher-${width}.png`) });
    }
  } finally {
    const actions = (await db.query("SELECT action_id FROM outcome_corrective_action WHERE institution_id=$1 AND course_outcome_id=$2", [f.institution, ids.co])).rows.map(r => r.action_id);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [f.institution, [...actions, ids.assignment]]);
    await db.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [f.institution, actions]);
    await db.query("DELETE FROM outcome_corrective_action WHERE institution_id=$1 AND course_outcome_id=$2", [f.institution, ids.co]);
    await db.query("DELETE FROM improvement_action WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, actions]);
    await db.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=$2", [f.institution, ids.assignment]);
    await db.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [f.institution, ids.assignment]);
    await db.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=$2", [f.institution, ids.assignment]);
    await db.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [f.institution, ids.assignment]);
    await db.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=$2", [f.institution, ids.co]);
    await db.end();
  }
});
