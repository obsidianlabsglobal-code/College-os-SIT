// covers: DH-032, DH-033
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { openWorkflow } from "./workspace-navigation";

// Staff leave and cover: a teacher asks for a day off, the HOD approves and picks a free substitute, the substitute sees the
// class they cover, and the class's students see who takes it. At phone and laptop sizes.
const evidence = "docs/evidence/staff-leave-2026-12-07";
mkdirSync(evidence, { recursive: true });
const at = (role: string, path: string) => `${path}${path.includes("?") ? "&" : "?"}institution=${f.institution}&role=${role}`;

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out" }).first().isVisible()) await page.getByRole("button", { name: "Sign out" }).first().click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" }).first()).toBeVisible();
}
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

for (const [width, height, ahead] of [[390, 844, 210], [1366, 768, 220]]) {
  test(`leave and cover at ${width}px`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, extraHTTPHeaders: { "x-forwarded-for": `198.19.203.${width === 390 ? 11 : 12}` } });
    const page = await context.newPage();
    const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    const tag = randomUUID().slice(0, 6), section = randomUUID(), offering = randomUUID(), other = randomUUID(), room = randomUUID();
    const { rows: [{ day }] } = await db.query(
      // The week shows Monday to Saturday, so a day that falls on a Sunday moves to the Monday after it.
      "SELECT to_char(d+CASE WHEN extract(isodow FROM d)=7 THEN 1 ELSE 0 END,'YYYY-MM-DD') AS day FROM (SELECT current_date+$1::int AS d) x", [ahead]);
    const course = (await db.query("SELECT name FROM course WHERE institution_id=$1 AND id=$2", [f.institution, f.course])).rows[0].name as string;
    try {
      await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Leave e2e')", [f.institution, room, `Leave e2e ${tag}`]);
      for (const [s, o] of [[section, offering], [randomUUID(), other]]) {
        await db.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [f.institution, s, `Leave class ${tag} ${o === other ? "B" : "A"}`]);
        await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, o, f.course, s, f.term]);
      }
      await db.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,CASE WHEN u.email=$5 THEN $3::uuid ELSE $2::uuid END,u.id,
          CASE WHEN u.email=$6 THEN 'student' ELSE 'faculty' END FROM "user" u WHERE u.email IN ($4,$5,$6)`,
      [f.institution, offering, other, demoEmail("faculty"), demoEmail("replacement"), demoEmail("student")]);
      await db.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,published_at,created_by)
        SELECT $1,gen_random_uuid(),$2,$3,u.id,$4,tstzrange(($5::date+time '04:00') AT TIME ZONE 'Asia/Kolkata',($5::date+time '04:40') AT TIME ZONE 'Asia/Kolkata'),'published',now(),u.id
        FROM "user" u WHERE u.email=$6`, [f.institution, offering, section, room, day, demoEmail("faculty")]);

      // The teacher asks for the day off from the Leave menu.
      await signIn(page, "faculty");
      await openWorkflow(page, "Leave");
      await expect(page.getByRole("heading", { name: "Leave", level: 1 })).toBeVisible();
      const ask = page.getByRole("region", { name: "Ask for leave" });
      // The usual kind is chosen already. Sending too early says what is missing beside the box and keeps the rest.
      await expect(ask.getByLabel("Kind of leave")).toHaveValue("Casual leave");
      await ask.getByRole("button", { name: "Tomorrow" }).click();
      await expect(ask.getByLabel("First day", { exact: true })).not.toHaveValue("");
      await ask.getByRole("button", { name: "Send request" }).click();
      await expect(ask.getByText("Enter a reason.")).toBeVisible();
      await expect(ask.getByLabel("Reason")).toBeFocused();
      await ask.getByLabel("First day", { exact: true }).fill(day);
      await ask.getByLabel("Reason").fill(`Family function ${tag}`);
      await ask.getByRole("button", { name: "Send request" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Leave request sent" })).toBeVisible();
      const mine = page.getByRole("region", { name: "Your leave" }).getByRole("listitem").filter({ hasText: `Family function ${tag}` });
      await expect(mine.getByText("Waiting for the department head")).toBeVisible();
      await expect(mine.getByText(`Leave class ${tag} A`)).toBeVisible();
      await mine.getByRole("button", { name: "Take back" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Taken back." })).toBeVisible();
      await expect(mine.getByText("Taken back")).toBeVisible();
      await ask.getByLabel("First day", { exact: true }).fill(day);
      await ask.getByLabel("Reason").fill(`Family function ${tag} again`);
      await ask.getByRole("button", { name: "Send request" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Leave request sent" })).toBeVisible();
      await noOverflow(page, width);
      await page.screenshot({ path: `${evidence}/teacher-request-${width}.png`, fullPage: true });

      // The HOD approves, sees the week, and gives the class to a free teacher.
      await signIn(page, "hod");
      await page.goto(at("hod", "/leave"));
      const waiting = page.getByRole("region", { name: /Waiting for your decision/ }).getByRole("listitem").filter({ hasText: `Family function ${tag}` });
      await waiting.getByRole("button", { name: "Approve", exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Leave approved." })).toBeVisible();
      await page.goto(at("hod", `/leave?week=${day}`));
      await expect(page.getByRole("region", { name: /Who is away/ })).toContainText("Riya Rao · Casual leave");
      await noOverflow(page, width);
      await page.screenshot({ path: `${evidence}/hod-week-${width}.png`, fullPage: true });
      await page.getByRole("region", { name: "Arrange cover" }).getByRole("listitem").filter({ hasText: `Family function ${tag}` })
        .getByRole("link", { name: "Choose substitutes" }).click();
      const card = page.getByRole("listitem").filter({ hasText: `Leave class ${tag} A` });
      await card.getByLabel("Free teacher").selectOption({ label: "Rohan Roy" });
      await card.getByRole("button", { name: "Set substitute" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Substitute set" })).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: `Leave class ${tag} A` }).getByText("Taken by Rohan Roy")).toBeVisible();
      await noOverflow(page, width);
      await page.screenshot({ path: `${evidence}/hod-cover-${width}.png`, fullPage: true });

      // The substitute sees the class they cover; the class's students see who takes it.
      await signIn(page, "replacement");
      await page.goto(at("faculty", `/timetable?day=${day}&view=day`));
      await expect(page.getByText("You are covering for Riya Rao")).toBeVisible();
      await page.screenshot({ path: `${evidence}/substitute-timetable-${width}.png`, fullPage: true });
      await signIn(page, "student");
      await page.goto(at("student", `/timetable?day=${day}&view=day`));
      await expect(page.getByRole("listitem").filter({ hasText: course }).getByText(/Taken by Rohan Roy/).first()).toBeVisible();
      await noOverflow(page, width);
      await page.screenshot({ path: `${evidence}/student-taken-by-${width}.png`, fullPage: true });
    } finally {
      const offerings = [offering, other];
      const sessions = "SELECT id FROM class_session WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])";
      await db.query(`DELETE FROM notification WHERE institution_id=$1 AND entity_id IN (${sessions})`, [f.institution, offerings]);
      await db.query("DELETE FROM class_substitution WHERE institution_id=$1 AND session_id IN (" + sessions + ")", [f.institution, offerings]);
      await db.query(`DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id IN (${sessions}))`, [f.institution, offerings]);
      await db.query(`DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (${sessions})`, [f.institution, offerings]);
      await db.query("DELETE FROM class_session WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", [f.institution, offerings]);
      await db.query("DELETE FROM staff_leave WHERE institution_id=$1 AND reason LIKE $2", [f.institution, `Family function ${tag}%`]);
      await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", [f.institution, offerings]);
      await db.query("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, offerings]);
      await db.query("DELETE FROM section WHERE institution_id=$1 AND name LIKE $2", [f.institution, `Leave class ${tag}%`]);
      await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
      await db.end();
      await context.close();
    }
  });
}
