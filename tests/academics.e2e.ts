// covers: SA-001, SA-008, SA-011, SA-015
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { browserIdentity } from "./browser-identity";
import { openWorkflow } from "./workspace-navigation";
import { heightOf } from "./support/size";

// A student opens Today, sees what needs them in order, opens My academics from the menu, reads a subject below the minimum, and follows
// each figure to the page that owns it. At 390 and 1366 px, by keyboard too.
const tag = randomUUID().slice(0, 6), subject = `Fictional Optics ${tag}`;

test("what needs me on Today, then every subject on My academics", async ({ page }, info) => {
  test.setTimeout(120_000);
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const db = new Client({ connectionString: url });
  const i = f.institution, ids = { course: randomUUID(), offering: randomUUID(), room: randomUUID(), section: randomUUID(), scheme: randomUUID(), term: randomUUID() };
  const sessions: string[] = [], work = { due: randomUUID(), late: randomUUID() };
  const titles = { due: `Lens worksheet ${tag}`, late: `Prism report ${tag}` };
  await db.connect();
  const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
  const [student, faculty, admin] = [await id("student"), await id("faculty"), await id("admin")];
  // Its own scheme, term and section, so no other suite's rule, term end or timetable changes the figures.
  const session = async (day: number, state: string, status?: string) => {
    const s = randomUUID();
    sessions.push(s);
    await db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,change_reason,teacher_pending)
      SELECT $1,$2,$2,$3,$4,$5,$6,tstzrange(x.at,x.at+interval '4 minutes','[)'),$7,$8,now(),CASE WHEN $7='cancelled' THEN 'Fictional seminar' END,'Fictional teacher'
      FROM (SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date+$9::int+time '05:00'+make_interval(mins=>$10)) AT TIME ZONE 'Asia/Kolkata' AS at) x`,
    [i, s, ids.offering, ids.section, faculty, ids.room, state, admin, day, sessions.length * 5]);
    if (!status) return;
    await db.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, s, faculty]);
    await db.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [i, s, student, status]);
  };
  try {
    await db.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,$3)", [i, ids.scheme, `Fictional scheme ${tag}`]);
    await db.query("INSERT INTO academic_term (institution_id,id,scheme_id,name,ends_on) VALUES ($1,$2,$3,$4,(now() AT TIME ZONE 'Asia/Kolkata')::date+8)", [i, ids.term, ids.scheme, `Fictional term ${tag}`]);
    await db.query(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,source,set_by)
      VALUES ($1,$2,1,50,40,75,65,true,'Fictional circular',$3)`, [i, ids.scheme, admin]);
    await db.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, ids.section, `Optics ${tag}`]);
    await db.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, ids.course, f.department, subject]);
    await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, ids.offering, ids.course, ids.section, ids.term]);
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'faculty')", [i, ids.offering, student, faculty]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, ids.room, `Optics hall ${tag}`]);
    for (let d = 1; d <= 8; d++) await session(-d, "conducted", d <= 4 ? "absent" : "present"); // 4 of 8
    for (const d of [2, 3, 4, 5, 6, 7, 8, 8]) await session(d, "published");
    await session(1, "cancelled");
    await db.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at) VALUES
      ($1,$2,$4,$5,'Fictional',now()+interval '90 minutes',10,now()-interval '9 days'),($1,$3,$4,$6,'Fictional',now()-interval '30 minutes',10,now()-interval '9 days')`,
    [i, work.due, work.late, ids.offering, titles.due, titles.late]);

    await page.setExtraHTTPHeaders(browserIdentity());
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      const fits = async (what: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what} at ${width} px`).toBe(width);
        await page.screenshot({ path: info.outputPath(`${what}-${width}.png`), fullPage: true });
      };
      await page.setViewportSize({ width, height });
      await page.goto(`/?institution=${i}&role=student`);
      const card = page.getByRole("region", { name: "What needs you" });
      await expect(card.getByRole("heading", { name: "What needs you" })).toBeVisible();
      const due = card.getByRole("listitem").filter({ hasText: titles.due });
      await expect(due).toBeVisible();
      // Past its deadline and still on Today, with what to do about it. Never more than five lines.
      await expect(card.getByRole("listitem").filter({ hasText: /ask your teacher|talk to your teachers/i }).first()).toBeVisible();
      expect(await card.getByRole("listitem").count()).toBeLessThanOrEqual(5);
      for (const link of await card.getByRole("listitem").getByRole("link").all()) expect(await heightOf(link)).toBeGreaterThanOrEqual(44);
      await fits("today");

      await openWorkflow(page, "My academics");
      await expect(page.getByRole("heading", { name: "My academics", level: 1 })).toBeVisible();
      const needs = page.getByRole("region", { name: "What needs you", exact: true });
      const more = needs.locator("details > summary");
      if (await more.count()) await more.press("Enter");
      const items = await needs.getByRole("listitem").allInnerTexts();
      const place = (text: string) => items.findIndex(t => t.includes(text));
      for (const text of [titles.due, titles.late, `${subject} class cancelled`, `${subject} attendance`]) expect(place(text), text).toBeGreaterThanOrEqual(0);
      expect(place(titles.due), "work due today comes before tomorrow's cancelled class").toBeLessThan(place(`${subject} class cancelled`));
      expect(place(`${subject} class cancelled`)).toBeLessThan(place(titles.late));
      expect(place(titles.late), "overdue work comes before attendance").toBeLessThan(place(`${subject} attendance`));

      const row = page.locator(`#subject-${ids.offering}`);
      await expect(row).toContainText("50.0% · 4 of 8 classes");
      await expect(row).toContainText("Below 75%");
      await expect(row).toContainText("Attend at least 8 of the next 8 classes to reach 75%. You can't miss any.");
      await expect(row).toContainText("Nothing published yet. Your teacher publishes these.");
      await expect(row.getByRole("link", { name: "1 to do, 1 overdue" })).toBeVisible();
      await expect(row).toContainText("No date published yet");
      const own = page.getByRole("region", { name: "Your own entries (not college records)" });
      await expect(own.getByText("CGPA", { exact: true })).toBeVisible();
      await fits("academics");

      // The attendance figure is the one on the page it links to.
      await row.getByRole("link", { name: "50.0% · 4 of 8 classes" }).focus();
      await page.keyboard.press("Enter");
      const official = page.getByRole("region", { name: "My attendance" }).getByRole("listitem").filter({ hasText: subject });
      await expect(official).toContainText("4 of 8 classes attended · 50.0%");
      await expect(official).toContainText("Attend at least 8 of the next 8 classes to reach 75%. You can't miss any.");
    }
    for (const role of ["faculty", "admin"]) expect((await page.goto(`/academics?institution=${i}&role=${role}`))?.status()).toBe(404);
  } finally {
    await db.query("DELETE FROM assignment WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
    for (const table of ["class_attendance_mark", "class_attendance_revision"]) await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND session_id=ANY($2::uuid[])`, [i, sessions]);
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, sessions]);
    await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
    await db.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, ids.offering]);
    await db.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [i, ids.course]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, ids.room]);
    await db.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [i, ids.section]);
    await db.query("DELETE FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2", [i, ids.scheme]);
    await db.query("DELETE FROM academic_term WHERE institution_id=$1 AND id=$2", [i, ids.term]);
    await db.query("DELETE FROM academic_scheme WHERE institution_id=$1 AND id=$2", [i, ids.scheme]);
    await db.end();
  }
});
