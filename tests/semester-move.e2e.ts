// Moving a class to its next semester: the HOD goes through the steps on a phone, leaves one student out, reads what will change, moves the
// class, sees the result on a laptop; the student is told the dates; undo puts the class back.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

const evidence = "docs/evidence/semester-move-2026-12-28";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function noOverflow(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `no horizontal scroll at ${width} px`).toBeLessThanOrEqual(width);
}

test("the HOD moves a class to its next semester on a phone, reads the result on a laptop and can undo it", async ({ page }) => {
  mkdirSync(evidence, { recursive: true });
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6), section = randomUUID(), course = randomUUID(), offering = randomUUID(), repeater = randomUUID();
  const className = `EEE X ${tag}`, term = `Even ${tag}`, stays = `Repeating Student ${tag}`;
  const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
  try {
    const { rows: [who] } = await db.query('SELECT (SELECT id FROM "user" WHERE email=$1) AS student', [demoEmail("student")]);
    await db.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [f.institution, section, className]);
    await db.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [f.institution, course, f.department, `Old subject ${tag}`]);
    await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, offering, course, section, f.term]);
    await db.query('INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)', [repeater, stays, `${repeater}@nexus.example.invalid`]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.institution, repeater]);
    for (const id of [who.student, repeater]) await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, offering, id]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.55" });
    await signIn(page, "hod");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/subjects?institution=${f.institution}&role=hod`);
    await page.getByRole("link", { name: "Move to the next semester" }).click();
    await expect(page.getByRole("heading", { name: "Move to the next semester" })).toBeVisible();
    await page.getByRole("checkbox", { name: new RegExp(className) }).check();
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/choose-390.png`, fullPage: true });
    await page.getByRole("button", { name: "Continue" }).click();

    // Step 1 stops on an empty date; the later steps are not on screen yet.
    await expect(page.getByRole("heading", { name: "Dates", exact: true })).toBeVisible();
    await expect(page.getByLabel("New subjects")).toBeHidden();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Dates", exact: true })).toBeVisible();
    await page.getByLabel("Last day of the old term").fill(day(2));
    await page.getByLabel("First day of the new semester").fill(day(40));
    await page.getByLabel(/Name of the new term/).fill(term);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    // Step 2: a typed list.
    await expect(page.getByRole("heading", { name: "Subjects", exact: true })).toBeFocused();
    await page.getByLabel("New subjects").fill(`X${tag.slice(0, 3)}1, Power Systems ${tag}\nControl Systems ${tag}`);
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/subjects-390.png`, fullPage: true });
    await page.getByRole("button", { name: "Next", exact: true }).click();
    // Step 3: one student is left out, with a reason asked for.
    await page.getByRole("searchbox", { name: /Leave someone out/ }).fill("Repeating");
    await page.getByRole("button", { name: `Leave out ${stays}` }).click();
    await page.getByRole("button", { name: "Check what will change" }).click();
    await expect(page.getByRole("heading", { name: "Students", exact: true })).toBeVisible();  // no reason yet
    await page.getByRole("combobox", { name: "Reason" }).selectOption({ label: "Detained or repeating the semester" });
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/students-390.png`, fullPage: true });
    await page.getByRole("button", { name: "Check what will change" }).click();
    // The answer: counts and names, nothing saved yet.
    await expect(page.getByRole("heading", { name: "This is what will change" })).toBeVisible();
    const plan = page.getByRole("article", { name: className });
    for (const text of ["2 new subjects", `Power Systems ${tag}`, "1 student goes on", "1 student left out", stays]) await expect(plan).toContainText(text);
    expect((await db.query("SELECT 1 FROM semester_move WHERE institution_id=$1 AND section_id=$2", [f.institution, section])).rowCount).toBe(0);
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/check-390.png`, fullPage: true });
    // Going back keeps what was typed.
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByText("1 student of")).toBeVisible();
    await page.getByRole("button", { name: "Check what will change" }).click();
    await page.getByRole("button", { name: `Move ${className} to ${term}` }).click();

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByRole("heading", { name: `${className}: ${term}` })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Moved." })).toBeVisible();
    await expect(page.getByRole("region", { name: /Without a class/ })).toContainText(stays);
    await noOverflow(page, 1366);
    await page.screenshot({ path: `${evidence}/moved-1366.png`, fullPage: true });
    await page.goto(`/subjects?institution=${f.institution}&role=hod&section=${section}`);
    await expect(page.getByRole("region", { name: /Subjects of Term 1/ })).toContainText(`Old subject ${tag}`);
    await expect(page.getByRole("table", { name: `Subjects of ${className} this term` })).toContainText(`Control Systems ${tag}`);
    await page.screenshot({ path: `${evidence}/class-subjects-1366.png`, fullPage: true });

    // The student sees when the new semester starts, not only an empty day.
    await signIn(page, "student");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/timetable?institution=${f.institution}&role=student`);
    await expect(page.getByRole("region", { name: "Your next semester" })).toContainText(`${term} starts on`);
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/student-timetable-390.png`, fullPage: true });

    // Nothing was recorded in the new semester, so one button puts the class back.
    await signIn(page, "hod");
    await page.goto(`/admin/semester?institution=${f.institution}&role=hod&section=${section}`);
    await page.getByRole("button", { name: "Undo the move" }).click();
    await page.getByRole("button", { name: "Put the class back" }).click();
    await expect(page.getByRole("status").filter({ hasText: "The move was undone" })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: new RegExp(className) })).toBeVisible();
    // Students and teachers have no such page.
    await signIn(page, "student");
    expect((await page.goto(`/admin/semester?institution=${f.institution}&role=student`))?.status()).toBe(404);
  } finally {
    await db.query("UPDATE semester_move SET undone_at=now(),undone_by=moved_by WHERE institution_id=$1 AND section_id=$2 AND undone_at IS NULL", [f.institution, section]);
    await db.query(`UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND ended_at IS NULL AND offering_id IN (SELECT id FROM offering WHERE institution_id=$1 AND section_id=$2)`, [f.institution, section]);
    await db.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, repeater]);
    await db.end();
  }
});
