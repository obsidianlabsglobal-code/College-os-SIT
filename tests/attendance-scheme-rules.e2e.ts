// covers: SA-007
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

test("the office sets a scheme minimum, the principal approves it, and the student sees it applied", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), title = `AAA attendance ${tag}`;
  const ids = { room: randomUUID(), session: randomUUID() };
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [people] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS faculty,(SELECT id FROM "user" WHERE email=$2) AS student`,
      [demoEmail("faculty"), demoEmail("student")]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, ids.room, `Scheme room ${tag}`]);
    await db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange(now()-interval '7 hours',now()-interval '6 hours'),'conducted',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [f.institution, ids.session, f.offering, people.faculty, ids.room]);
    await db.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, ids.session, people.faculty]);
    await db.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,'present')", [f.institution, ids.session, people.student]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.106" });
    await signIn(page, "admin");
    await page.goto(at("admin", "/policies"));
    const draft = page.getByRole("region", { name: "Draft a policy or a new version" });
    await draft.getByLabel("Title (new policy)").fill(title);
    await draft.getByLabel("Type (new policy)").selectOption("attendance");
    await draft.getByLabel("Audience (new policy)").selectOption("students");
    await draft.getByLabel("Minimum attendance % (attendance policies)").fill("75");
    await draft.getByLabel("Fictional Engineering Scheme minimum %").fill("85");
    await draft.getByLabel("Text").fill("75% overall; 85% for the current scheme.");
    await draft.getByRole("button", { name: "Save draft for approval" }).click();
    await expect(draft.getByText(`${title} v1 · Awaiting principal`)).toBeVisible();

    await signIn(page, "principal");
    await page.goto(at("principal", "/policies"));
    const pending = page.getByRole("article", { name: `${title} version 1` });
    await expect(pending).toContainText("Fictional Engineering Scheme 85%");
    await pending.getByLabel("Decision").selectOption("approve");
    await pending.getByLabel("Reason").fill("Matches the scheme regulations");
    await pending.getByRole("button", { name: "Record policy decision" }).click();
    await expect(page.getByRole("article", { name: title })).toContainText("Fictional Engineering Scheme 85%");

    await signIn(page, "student");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student", "/timetable") + "#attendance");
      const mine = page.getByRole("region", { name: "My attendance" });
      await expect(mine).toContainText(`85% minimum for the Fictional Engineering Scheme in ${title}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await mine.screenshot({ path: info.outputPath(`scheme-minimum-${width}.png`) });
    }
  } finally {
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id IN (SELECT id FROM policy WHERE title=$1))", [title]);
    await db.query("DELETE FROM policy_version WHERE policy_id IN (SELECT id FROM policy WHERE title=$1)", [title]);
    await db.query("DELETE FROM policy WHERE title=$1", [title]);
    await db.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [f.institution, ids.session]);
    await db.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [f.institution, ids.session]);
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, ids.session]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, ids.room]);
    await db.end();
  }
});
