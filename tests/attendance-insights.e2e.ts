// covers: SA-006, DH-009
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

const evidence = "docs/evidence/attendance-insights-2026-12-07";
const at = (role: string, path = "/overview") => `${path}?institution=${f.institution}&role=${role}${path === "/overview" ? "&all=1" : ""}`;
const phone = [390, 844] as const, laptop = [1366, 768] as const, office = [1920, 1080] as const;

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
async function noOverflow(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test("attendance insights for the student, teacher, mentor, HOD and principal, and the office minimum", async ({ page }) => {
  const ids = { course: randomUUID(), offering: randomUUID(), room: randomUUID() };
  const sessions: string[] = [];
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const before = Number((await db.query("SELECT coalesce(max(revision),0) AS r FROM attendance_minimum WHERE institution_id=$1", [f.institution])).rows[0].r);
  const { rows: [people] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS faculty,(SELECT id FROM "user" WHERE email=$2) AS student,
    (SELECT id FROM "user" WHERE email=$3) AS admin`, [demoEmail("faculty"), demoEmail("student"), demoEmail("admin")]);
  try {
    // Exercise a college override independently of changes to the built-in scheme.
    await db.query("INSERT INTO attendance_minimum (institution_id,revision,percent,actor_id) VALUES ($1,$2,75,$3)", [f.institution, before + 1, people.admin]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, ids.room, `Insight room ${ids.room.slice(0, 6)}`]);
    await db.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,'Fictional Power Systems')", [f.institution, ids.course, f.department]);
    await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, ids.offering, ids.course, f.section, f.term]);
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'faculty')", [f.institution, ids.offering, people.student, people.faculty]);
    await db.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [f.institution, f.section, people.faculty, people.admin]);
    // 1 of 4 present: below 75%, and needs 8 classes in a row.
    for (const [days, status] of [[1, "present"], [2, "absent"], [9, "absent"], [10, "absent"]] as const) {
      const session = randomUUID();
      sessions.push(session);
      await db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
        VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(date_trunc('day',now())-make_interval(days=>$7)+make_interval(mins=>$8),
          date_trunc('day',now())-make_interval(days=>$7)+make_interval(mins=>$8+5),'[)'),'conducted',$9,now())`,
      [f.institution, session, ids.offering, f.section, people.faculty, ids.room, days, 1100 + 13 * sessions.length, people.admin]);
      await db.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, session, people.faculty]);
      await db.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [f.institution, session, people.student, status]);
    }
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.193" });

    await signIn(page, "student");
    for (const [width, height] of [phone, laptop]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      const panel = page.getByRole("region", { name: "Attendance", exact: true });
      await expect(panel.getByRole("note")).toContainText("Fictional Power Systems");
      const subject = panel.getByRole("list", { name: "Attendance by subject" }).getByRole("listitem").filter({ hasText: "Fictional Power Systems" });
      await expect(subject.getByText("Below 75%")).toBeVisible();
      await expect(subject.getByText("Attend the next 8 classes to reach 75%.")).toBeVisible();
      await expect(subject.getByRole("img", { name: /^Fictional Power Systems attendance: 1 of 4, 25\.0%, target 75%/ })).toBeVisible();
      await expect(panel.getByRole("img", { name: /^Recorded attendance: / })).toBeVisible();
      await noOverflow(page, width);
      await panel.screenshot({ path: `${evidence}/student-${width}.png` });
    }

    await signIn(page, "faculty");
    for (const [width, height] of [phone, laptop]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty"));
      const panel = page.getByRole("region", { name: "Class attendance", exact: true });
      const cls = panel.locator("details").filter({ hasText: "Fictional Power Systems" });
      if ((await cls.getAttribute("open")) === null) await cls.locator("summary").click();
      await expect(cls.getByRole("list", { name: /Students below 75%/ })).toContainText("needs the next 8 classes");
      const heat = cls.getByRole("region", { name: /Attendance marks for Fictional Power Systems/ });
      await expect(heat.getByRole("table")).toBeVisible();
      await expect(heat.getByRole("cell", { name: "Absent" }).first()).toBeAttached();
      await heat.focus();
      await expect(heat).toBeFocused();
      await noOverflow(page, width);
      await panel.screenshot({ path: `${evidence}/teacher-${width}.png` });

      await page.goto(at("faculty", "/mentoring"));
      const mentees = page.getByRole("region", { name: "Mentee attendance" });
      await expect(mentees.getByRole("list", { name: "Mentees" })).toContainText("Fictional Power Systems");
      await expect(mentees.getByText(/below minimum/).first()).toBeVisible();
      await noOverflow(page, width);
      await mentees.screenshot({ path: `${evidence}/mentor-${width}.png` });
    }

    await signIn(page, "hod");
    for (const [width, height] of [phone, laptop, office]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("hod"));
      const panel = page.getByRole("region", { name: "Department attendance", exact: true });
      await expect(panel.getByText("Classes not marked today", { exact: true }).first()).toBeVisible();
      if (width < 900) await expect(panel.getByRole("list", { name: "Students below the minimum" })).toContainText("Fictional Power Systems");
      else await expect(panel.getByRole("region", { name: "Students below the minimum" }).getByRole("row").filter({ hasText: "Fictional Power Systems" })).toContainText("25.0%");
      await noOverflow(page, width);
      await panel.screenshot({ path: `${evidence}/hod-${width}.png` });
    }

    await signIn(page, "principal");
    for (const [width, height] of [phone, laptop, office]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("principal"));
      const panel = page.getByRole("region", { name: "Attendance across departments", exact: true });
      await expect(panel.getByText("Average attendance").first()).toBeVisible();
      await expect(panel.getByText("Electronics and Communication Engineering").filter({ visible: true }).first()).toBeVisible();
      await noOverflow(page, width);
      await panel.screenshot({ path: `${evidence}/principal-${width}.png` });
    }

    // The office changes the minimum and the student sees the new figure (a stale revision is refused in the node tests).
    await signIn(page, "admin");
    await page.setViewportSize({ width: laptop[0], height: laptop[1] });
    await page.goto(at("admin"));
    const minimum = page.getByRole("region", { name: "Attendance minimum" });
    await minimum.getByLabel("Minimum attendance (%)").fill("20");
    await minimum.getByRole("button", { name: "Save minimum" }).click();
    await expect(minimum.getByText(/Attendance minimum saved/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole("region", { name: "Attendance minimum" })).toContainText("20%, set by the college.");
    await page.getByRole("region", { name: "Attendance minimum" }).screenshot({ path: `${evidence}/office-minimum-1366.png` });
    await signIn(page, "student");
    await page.goto(at("student"));
    const subject = page.getByRole("list", { name: "Attendance by subject" }).getByRole("listitem").filter({ hasText: "Fictional Power Systems" });
    await expect(subject.getByText("At or above 20%")).toBeVisible();
  } finally {
    await db.query("DELETE FROM attendance_minimum WHERE institution_id=$1 AND revision>$2", [f.institution, before]);
    await db.query("DELETE FROM attendance_shortage_state WHERE institution_id=$1 AND offering_id=$2", [f.institution, ids.offering]);
    await db.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [f.institution, sessions]);
    await db.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [f.institution, sessions]);
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, sessions]);
    await db.query("DELETE FROM section_mentor WHERE institution_id=$1 AND section_id=$2 AND account_id=$3", [f.institution, f.section, people.faculty]);
    await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [f.institution, ids.offering]);
    await db.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [f.institution, ids.offering]);
    await db.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [f.institution, ids.course]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, ids.room]);
    await db.end();
  }
});
