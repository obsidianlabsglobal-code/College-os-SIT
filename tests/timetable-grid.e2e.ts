// covers: DH-028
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

const zone = "Asia/Kolkata";
const pad = (n: number) => String(n).padStart(2, "0");
const hhmm = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("the HOD sets period times, fills three slots and publishes the week; the student sees today's class", async ({ page }, info) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map(p => [p.type, p.value]));
  const today = parts.weekday as string, now = Number(parts.hour) * 60 + Number(parts.minute);
  test.skip(today === "Sunday" || now > 21 * 60, "Needs a college day with three periods still ahead (Mon–Sat, before 21:00 college time).");
  const other = today === "Monday" ? "Tuesday" : "Monday";
  // Three back-to-back periods starting about half an hour from now, rounded to 5 minutes.
  const start = Math.ceil((now + 30) / 5) * 5;
  const periods = [0, 1, 2].map(i => [`P${i + 1}`, hhmm(start + i * 40), hhmm(start + (i + 1) * 40)]);

  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  // A class of its own (fixture subject, teacher and student), so other tests' drafts never mix in.
  const section = randomUUID(), offering = randomUUID(), name = `Grid class ${randomUUID().slice(0, 6)}`, room = `Room ${name.slice(-6)}`;
  await db.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [f.institution, section, name]);
  await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, offering, f.course, section, f.term]);
  await db.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,id,CASE WHEN email=$3 THEN 'faculty' ELSE 'student' END
    FROM "user" WHERE email IN ($3,$4)`, [f.institution, offering, demoEmail("faculty"), demoEmail("student")]);
  const savedPlan = (await db.query("SELECT periods,revision,updated_by FROM timetable_period_plan WHERE institution_id=$1", [f.institution])).rows[0];
  await db.query("DELETE FROM timetable_period_plan WHERE institution_id=$1", [f.institution]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.183" });
    await signIn(page, "hod");
    const grid = `/timetable/grid?institution=${f.institution}&role=hod&section=${section}`;

    // Phone: set the college's period times, then fill today's P1 from the day card.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(grid);
    await expect(page.getByRole("heading", { name: "Weekly timetable" })).toBeVisible();
    const plan = page.locator("details", { hasText: "Period times" });
    await expect(plan).toHaveAttribute("open", "");
    while (await plan.getByRole("button", { name: /^Remove / }).count() > 3) await plan.getByRole("button", { name: /^Remove / }).last().click();
    for (const [i, [label, from, to]] of periods.entries()) {
      await plan.getByLabel("Name").nth(i).fill(label);
      await plan.getByLabel("Starts").nth(i).fill(from);
      await plan.getByLabel("Ends").nth(i).fill(to);
      await plan.getByLabel("Type").nth(i).selectOption("class");
    }
    await plan.getByRole("button", { name: "Save period times" }).click();
    // The panel stays open after the first save so the confirmation shows; its summary now says the times are saved.
    await expect(plan.getByRole("status")).toHaveText("Period times saved.");
    await expect(plan).toHaveAttribute("open", "");
    await expect(plan.locator("summary")).toContainText("Saved for the whole college");
    await page.reload();

    const fill = async (scope: ReturnType<Page["locator"]>, day: string, period: string, also?: string) => {
      await scope.getByRole("button", { name: new RegExp(`^${day} ${period}, .*free\\. Add a class`) }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Subject").selectOption({ label: "Introduction to Programming" });
      await dialog.getByLabel("Teacher").selectOption({ label: "Riya Rao" });
      await dialog.getByLabel("Room (optional)").fill(room);
      if (also) await dialog.getByLabel(also.slice(0, 3), { exact: true }).check();
      await dialog.getByRole("button", { name: "Save draft" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved as" })).toBeVisible();
    };
    const phone = page.locator(".only-phone");
    await fill(phone.getByRole("region", { name: today }), today, "P1");
    await expect(phone.getByRole("region", { name: today }).getByRole("button", { name: /Introduction to Programming.*draft, not published/ })).toBeVisible();
    await noOverflow(page, 390);
    await page.screenshot({ path: info.outputPath("timetable-grid-hod-390.png"), fullPage: true });

    // Laptop: a real grid table; fill P2 today, and P3 on another day; a clash is explained in plain words.
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(grid);
    // On a laptop the period times are one table: the column headers name the fields once, and each field keeps its label.
    await plan.locator("summary").click();
    const times = plan.getByRole("table", { name: "Period times" });
    await expect(times.getByRole("columnheader")).toHaveText(["Name", "Starts", "Ends", "Type", "Remove"]);
    await expect(times.getByLabel("Starts")).toHaveCount(3);
    await plan.locator("summary").click();
    const table = page.getByRole("table", { name: `${name} weekly timetable` });
    await expect(table).toBeVisible();
    await fill(table, today, "P2");
    await fill(table, other, "P3");
    await expect(table.getByRole("button", { name: /draft, not published/ })).toHaveCount(3);
    await noOverflow(page, 1366);
    await page.getByRole("button", { name: "Publish week" }).click();
    const confirm = page.getByRole("dialog", { name: `Publish ${name}'s week` });
    await expect(confirm).toContainText(`Publish 3 draft weekly classes for ${name}?`);
    await confirm.getByRole("button", { name: "Publish now" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Published 3 weekly classes" })).toBeVisible();
    await page.reload();
    await expect(table.getByRole("button", { name: /Introduction to Programming.*published\. Edit/ })).toHaveCount(3);
    await page.screenshot({ path: info.outputPath("timetable-grid-hod-1366.png"), fullPage: true });

    const { rows: [counts] } = await db.query<{ published: number; drafts: number }>(`SELECT count(*) FILTER (WHERE state='published')::int AS published,
      count(*) FILTER (WHERE state='draft')::int AS drafts FROM class_session WHERE institution_id=$1 AND section_id=$2`, [f.institution, section]);
    expect(counts).toEqual({ published: 48, drafts: 0 });

    // The student sees today's class on the full overview and in My week, at both sizes.
    await signIn(page, "student");
    for (const [width, height] of [[390, 844], [1366, 768]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/overview?institution=${f.institution}&role=student&all=1`);
      const todayCard = page.getByRole("region", { name: "Today's classes" });
      await expect(todayCard).toContainText("Introduction to Programming");
      await expect(todayCard).toContainText(room);
      await noOverflow(page, width);
      await page.screenshot({ path: info.outputPath(`timetable-grid-student-home-${width}.png`), fullPage: true });
      await page.goto(`/timetable/grid?institution=${f.institution}&role=student`);
      await expect(page.getByRole("heading", { name: "My week" })).toBeVisible();
      const week = width < 900 ? page.locator(".only-phone").getByRole("region", { name: today }) : page.getByRole("table", { name: "My week" });
      await expect(week.getByRole("link", { name: /Introduction to Programming/ }).first()).toBeVisible();
      await noOverflow(page, width);
      await page.screenshot({ path: info.outputPath(`timetable-grid-student-week-${width}.png`), fullPage: true });
    }
  } finally {
    const mine = "SELECT id FROM class_session WHERE institution_id=$1 AND section_id=$2 UNION SELECT $2::uuid";
    await db.query(`DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id IN (${mine}))`, [f.institution, section]);
    await db.query(`DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (${mine})`, [f.institution, section]);
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND section_id=$2", [f.institution, section]);
    await db.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [f.institution, offering]);
    await db.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [f.institution, offering]);
    await db.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [f.institution, section]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND name=$2 AND location='Not recorded'", [f.institution, room]);
    await db.query("DELETE FROM timetable_period_plan WHERE institution_id=$1", [f.institution]);
    if (savedPlan) await db.query("INSERT INTO timetable_period_plan (institution_id,periods,revision,updated_by) VALUES ($1,$2,$3,$4)",
      [f.institution, JSON.stringify(savedPlan.periods), savedPlan.revision, savedPlan.updated_by]);
    await db.end();
  }
});
