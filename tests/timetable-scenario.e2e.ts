// covers: LE-018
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

test("the principal compares moving a section's classes to a smaller room an hour later", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const [current, small, tag] = [randomUUID(), randomUUID(), randomUUID().slice(0, 6)];
  try {
    const { rows: [riya] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional',60),($1,$4,$5,'room','Fictional',1)",
      [f.institution, current, `Lecture hall ${tag}`, small, `Seminar room ${tag}`]);
    const days = 500 + Math.floor(Math.random() * 200);
    await db.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,tstzrange(date_trunc('hour',now())+make_interval(days=>$6),date_trunc('hour',now())+make_interval(days=>$6,hours=>1)),'published',$4,now())`,
    [f.institution, f.offering, f.section, riya.id, current, days]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.193" });
    await signIn(page, "principal");
    await page.goto(`/decisions?institution=${f.institution}&role=principal`);
    const form = page.getByRole("form", { name: "Timetable scenario" });
    await form.getByLabel("Course and section").selectOption({ label: "Introduction to Programming · Section A · Term 1" });
    await form.getByLabel("Move to room").selectOption(small);
    await form.getByRole("combobox", { name: /^Time\b/ }).selectOption("60");
    await form.getByRole("button", { name: "Compare" }).click();
    const results = page.getByRole("region", { name: "Timetable scenario results" });
    await expect(results).toContainText("Seat shortfall");
    await expect(results).toContainText(`Seminar room ${tag}`);
    await expect(page.getByRole("region", { name: "Room or time change scenario" })).toContainText("Nothing is changed");
    const url = page.url();
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(url);
      await expect(page.getByRole("region", { name: "Timetable scenario results" })).toContainText(`Lecture hall ${tag}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Room or time change scenario" }).screenshot({ path: info.outputPath(`timetable-scenario-${width}.png`) });
    }
    // Choosing no change is refused with a plain message.
    await page.goto(`/decisions?institution=${f.institution}&role=principal&tt_offering=${f.offering}&tt_shift=0`);
    await expect(page.getByRole("alert").filter({ hasText: "Choose a different room" })).toBeVisible();

    // Bible p18: a HOD compares attendance and support rules for their own department, but not timetable or fee changes.
    await signIn(page, "hod");
    expect((await page.goto(`/decisions?institution=${f.institution}&role=hod&tt_offering=${f.offering}&tt_shift=60`))?.status()).toBe(200);
    await expect(page.getByRole("region", { name: "Room or time change scenario" })).toHaveCount(0);
  } finally {
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND room_id=ANY($2)", [f.institution, [current, small]]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [f.institution, [current, small]]);
    await db.end();
  }
});
