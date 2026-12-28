// Class subjects: the HOD sets up real subjects for a class, a student approved earlier sees them, a teacher records one subject.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { heightOf } from "./support/size";

const evidence = "docs/evidence/class-subjects-2026-12-07";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

async function noOverflow(page: Page, width: number) {
  const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(scroll, `no horizontal scroll at ${width} px`).toBeLessThanOrEqual(width);
}

test("the HOD adds two subjects to a class, a student approved earlier sees both, a teacher records attendance for one", async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6), section = randomUUID(), course = randomUUID(), offering = randomUUID();
  const className = `EEE Y ${tag}`, first = `Power Electronics ${tag}`, second = `Electrical Machines ${tag}`;
  try {
    const { rows: [who] } = await db.query(`SELECT (SELECT id FROM "user" WHERE email=$1) AS faculty,(SELECT id FROM "user" WHERE email=$2) AS replacement,
      (SELECT id FROM "user" WHERE email=$3) AS student,(SELECT id FROM "user" WHERE email=$4) AS admin`,
    [demoEmail("faculty"), demoEmail("replacement"), demoEmail("student"), demoEmail("admin")]);
    // A class as the pilot has it: one placeholder course and offering, two teachers approved for it, one student already on it.
    await db.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [f.institution, section, className]);
    await db.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [f.institution, course, f.department, `EEE Y class (all subjects) ${tag}`]);
    await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, offering, course, section, f.term]);
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, offering, who.student]);
    for (const teacher of [who.faculty, who.replacement]) await db.query(`INSERT INTO staff_join_request (institution_id,account_id,role,name,sections,state,decided_by,decided_at)
      VALUES ($1,$2,'faculty','Fictional teacher',$3,'approved',$4,now())`, [f.institution, teacher, [section], who.admin]);
    const teacherName = async (id: string) => (await db.query('SELECT name FROM "user" WHERE id=$1', [id])).rows[0].name as string;
    const [riya, rohan] = [await teacherName(who.faculty), await teacherName(who.replacement)];

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.21" });
    await signIn(page, "hod");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/subjects?institution=${f.institution}&role=hod`);
    await page.getByRole("link", { name: `Open subjects of ${className}` }).click();
    await expect(page.getByRole("heading", { name: `${className} subjects` })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Set up this class in three steps" })).toBeVisible();

    const addOne = async (name: string, code: string, teachers: string[]) => {
      const sheet = page.locator("details.add-subject");
      if (await sheet.getAttribute("open") === null) await sheet.locator("summary").click();
      const form = sheet.locator("form");
      await form.getByLabel("Subject name").fill(name);
      await form.getByLabel("Short code (optional)").fill(code);
      for (const t of teachers) await form.getByRole("checkbox", { name: t }).check();
      await form.getByRole("button", { name: "Add subject" }).click();
      // The list refreshes with the new subject; the confirmation names the one student already in the class.
      await expect(page.getByRole("table", { name: `Subjects of ${className} this term` }).getByRole("row", { name: new RegExp(name) })).toBeVisible();
      await expect(form.getByRole("status")).toContainText("Subject added. 1 student was added to it.");
    };
    await addOne(first, "EE51", [rohan]);
    await addOne(second, "EE52", [riya, rohan]);
    await page.reload();
    const table = page.getByRole("table", { name: `Subjects of ${className} this term` });
    await expect(table.getByRole("row", { name: new RegExp(first) })).toContainText(rohan);
    await expect(table.getByRole("row", { name: new RegExp(second) })).toContainText(riya);

    // Retire the placeholder from its Manage panel; its records stay.
    await table.getByRole("link", { name: `Manage EEE Y class (all subjects) ${tag}` }).click();
    await page.getByText("Retire this subject").click();
    await page.getByRole("button", { name: "Retire subject" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Retire" }).click();
    // The panel switches to the retired view (the retire form is gone), offering a restore instead.
    await expect(page.locator("#manage")).toContainText("Retired. Its classes, attendance and marks stay readable");
    await page.reload();
    await expect(page.getByRole("heading", { name: "Retired subjects (1)" })).toBeVisible();

    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/subjects?institution=${f.institution}&role=hod&section=${section}`);
      if (width < 800) {
        await expect(page.getByRole("table", { name: `Subjects of ${className} this term` })).toBeHidden();
        const manage = page.getByRole("link", { name: `Manage ${first}` });
        await expect(manage).toBeVisible();
        expect(await heightOf(manage)).toBeGreaterThanOrEqual(44);
      } else await expect(page.getByRole("table", { name: `Subjects of ${className} this term` })).toBeVisible();
      // Keyboard: the Manage link takes focus with a visible outline.
      const link = page.getByRole("link", { name: `Manage ${second}` }).filter({ visible: true });
      await link.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(link).toBeFocused();
      expect(await link.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe("none");
      await noOverflow(page, width);
      await page.screenshot({ path: `${evidence}/hod-class-subjects-${width}.png`, fullPage: true });
    }

    // The student was on the class before the subjects existed; both subjects are on their full overview now.
    await signIn(page, "student");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/overview?institution=${f.institution}&role=student&all=1`);
    const courses = page.getByRole("region", { name: "My courses" });
    await expect(courses.getByRole("link", { name: new RegExp(first) })).toBeVisible();
    await expect(courses.getByRole("link", { name: new RegExp(second) })).toBeVisible();
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/student-sees-subjects-390.png`, fullPage: true });

    // The teacher of the first subject records a class they held yesterday for that subject.
    await signIn(page, "replacement");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/?institution=${f.institution}&role=faculty`);
    const tz = (await db.query("SELECT timezone FROM institution WHERE id=$1", [f.institution])).rows[0].timezone as string;
    const yesterday = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: tz }).format(new Date(Date.now() - 24 * 3600_000));
    const held = page.locator("details").filter({ hasText: "Record attendance for a class you held" });
    if (await held.getAttribute("open") === null) await held.locator("summary").click();
    const subject = held.getByLabel("Subject");
    await expect(subject.locator("option", { hasText: `EEE Y class (all subjects) ${tag}` })).toHaveCount(0);
    await subject.selectOption({ label: `${first} · ${className}` });
    await held.getByLabel("Date").fill(yesterday);
    await held.getByLabel("Started at").fill("06:05");
    await held.getByLabel("Ended at").fill("06:55");
    await held.getByRole("button", { name: "Open roll sheet" }).click();
    await expect(page).toHaveURL(/\/attendance\/take\?.*session=/);
    await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toContainText(first);
    await page.screenshot({ path: `${evidence}/teacher-roll-sheet-1366.png`, fullPage: true });
  } finally {
    // The demo teachers and student keep only their fixture courses, so later tests see the same Today and course lists.
    await db.query(`UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND ended_at IS NULL
      AND offering_id IN (SELECT id FROM offering WHERE institution_id=$1 AND section_id=$2)`, [f.institution, section]);
    await db.end();
  }
});
