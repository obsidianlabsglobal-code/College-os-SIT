// covers: DH-009, LE-018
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
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
const sizes = [[390, 844], [1366, 768], [1920, 1080]] as const;

test("the HOD report shows the scheme minimum in force, and the principal compares two decisions", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), title = `Report rule ${tag}`;
  const ids = { room: randomUUID(), session: randomUUID(), policy: randomUUID(), assignment: randomUUID() };
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [people] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS faculty,(SELECT id FROM "user" WHERE email=$2) AS student,
      (SELECT id FROM "user" WHERE email=$3) AS principal`, [demoEmail("faculty"), demoEmail("student"), demoEmail("principal")]);
    await db.query("INSERT INTO policy (institution_id,id,kind,title,audience,created_by) VALUES ($1,$2,'attendance',$3,'students',$4)", [f.institution, ids.policy, title, people.principal]);
    await db.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,attendance_threshold,state,drafted_by,decided_by,decided_at,decision_reason)
      VALUES ($1,$2,1,'Fictional',60,'approved',$3,$3,clock_timestamp(),'Adopted')`, [f.institution, ids.policy, people.principal]);
    await db.query("INSERT INTO policy_scheme_threshold VALUES ($1,$2,1,$3,90)", [f.institution, ids.policy, f.scheme]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, ids.room, `Report room ${tag}`]);
    await db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange(now()-interval '7 hours',now()-interval '6 hours'),'conducted',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [f.institution, ids.session, f.offering, people.faculty, ids.room]);
    await db.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, ids.session, people.faculty]);
    await db.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,'absent')", [f.institution, ids.session, people.student]);
    // One published result, so the support cut-off has something to compare on a new database too.
    await db.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,$4,'Fictional work',now()-interval '1 day',10,now()-interval '3 days')`, [f.institution, ids.assignment, f.offering, `Report work ${tag}`]);
    const { rows: [submission] } = await db.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
      VALUES ($1,$2,$3,'Fictional answer',now()-interval '2 days',gen_random_uuid()) RETURNING id`, [f.institution, ids.assignment, people.student]);
    await db.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,5,'Fictional',now())", [f.institution, submission.id]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.181" });
    await signIn(page, "hod");
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(at("hod", "/overview") + "&all=1");
      const sections = page.getByRole("region", { name: "Sections and attendance" });
      await expect(sections).toContainText(`90% minimum for Fictional Engineering Scheme in ${title} (version 1)`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await sections.screenshot({ path: info.outputPath(`hod-attendance-report-${width}.png`) });
    }

    await signIn(page, "principal");
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(at("principal", "/decisions"));
      await expect(page.getByRole("heading", { name: "Attendance minimum scenario" })).toBeVisible();
      await expect(page.getByText("each section is compared with its own")).toBeVisible();
      const support = page.getByRole("form", { name: "Support scenario" });
      await support.getByLabel("Proposed cut-off (%)").fill("70");
      await support.getByRole("button", { name: "Compare" }).click();
      await expect(page).toHaveURL(/cutoff=70/);
      await expect(page.getByRole("heading", { name: "Extra support cut-off scenario" })).toBeVisible();
      if (width > 900) await expect(page.getByRole("columnheader", { name: "Below proposed (70%)" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`decisions-${width}.png`), fullPage: true });
    }
    // The other form keeps the cut-off when the attendance minimum changes.
    await page.getByRole("form", { name: "Scenario", exact: true }).getByLabel("Proposed minimum (%)").fill("80");
    await page.getByRole("form", { name: "Scenario", exact: true }).getByRole("button", { name: "Compare" }).click();
    await expect(page).toHaveURL(/threshold=80.*cutoff=70|cutoff=70.*threshold=80/);
  } finally {
    await db.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [f.institution, ids.assignment]);
    await db.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=$2", [f.institution, ids.assignment]);
    await db.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [f.institution, ids.assignment]);
    await db.query("DELETE FROM policy_scheme_threshold WHERE institution_id=$1 AND policy_id=$2", [f.institution, ids.policy]);
    await db.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=$2", [f.institution, ids.policy]);
    await db.query("DELETE FROM policy WHERE institution_id=$1 AND id=$2", [f.institution, ids.policy]);
    await db.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [f.institution, ids.session]);
    await db.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [f.institution, ids.session]);
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, ids.session]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, ids.room]);
    await db.end();
  }
});
