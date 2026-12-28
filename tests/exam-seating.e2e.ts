// covers: AD-029, AD-009, SA-015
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
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test("the exam cell makes a seating plan, a second person publishes it, and a student finds their own seat", async ({ page }, testInfo) => {
  test.setTimeout(120000);
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const [room, exam, delegation] = [randomUUID(), randomUUID(), randomUUID()], hall = `Seating hall ${room.slice(0, 6)}`, title = `Seating test ${exam.slice(0, 6)}`;
  const who = async (alias: string) => (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  try {
    const [admin, hod, faculty] = [await who("admin"), await who("hod"), await who("faculty")];
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',12)", [f.institution, room, hall]);
    await db.query("INSERT INTO delegation (institution_id,id,duty,delegate_id,reason,granted_by,expires_at) VALUES ($1,$2,'exam_cell',$3,'Fictional exam cell',$4,now()+interval '2 days')", [f.institution, delegation, hod, admin]);
    await db.query(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
      SELECT o.institution_id,$3,o.id,o.section_id,'internal',$4,tstzrange(date_trunc('hour',now())+interval '400 days',date_trunc('hour',now())+interval '400 days 1 hour','[)'),$5,$6,'published',$7,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$2`,
    [f.institution, f.offering, exam, title, room, faculty, admin]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.40" });
    await page.setViewportSize({ width: 1366, height: 768 });
    await signIn(page, "admin");
    await page.goto(`/exams?institution=${f.institution}&role=admin`);
    await page.getByRole("link", { name: "Seating plans" }).click();
    const start = page.getByRole("listitem").filter({ hasText: title }).filter({ has: page.getByRole("button", { name: "Start a plan for these" }) });
    await start.getByRole("button", { name: "Start a plan for these" }).click();
    await expect(page.getByRole("status")).toContainText("Plan started");
    const plan = page.url().match(/seating\/([0-9a-f-]{36})/)![1];
    const rooms = page.getByRole("region", { name: "Rooms and invigilators" });
    await rooms.locator("select[name=room]").selectOption(room);
    await rooms.getByLabel("Rows", { exact: true }).fill("3");
    await rooms.getByLabel("Seats in each row").fill("4");
    await rooms.getByRole("button", { name: "Add this room" }).click();
    await expect(rooms.getByRole("heading", { name: hall })).toBeVisible();
    await page.getByRole("button", { name: "Make the seating" }).click();
    await expect(page.getByRole("region", { name: "Who sits where" })).toContainText("Same paper side by side: 0 pairs");
    await rooms.getByText("Choose invigilators").click();
    await rooms.getByLabel("Add a teacher").selectOption(faculty);
    await rooms.getByRole("button", { name: "Save invigilators" }).click();
    await expect(rooms).toContainText("Invigilator: Riya Rao");
    await expect(page.getByRole("region", { name: "Check and publish" })).toContainText("somebody else must look through this plan and publish it");
    await expect(page.getByRole("button", { name: "Approve and publish" })).toHaveCount(0);
    await fits(page);
    await page.screenshot({ path: testInfo.outputPath("seating-draft-1366.png"), fullPage: true });

    // Not published yet: the student sees no seat.
    await signIn(page, "student");
    await page.goto(`/exams?institution=${f.institution}&role=student`);
    await expect(page.getByRole("article", { name: new RegExp(title) })).not.toContainText("Your seat");

    await signIn(page, "hod");
    await page.goto(`/exams/seating/${plan}?institution=${f.institution}&role=hod`);
    await page.getByRole("button", { name: "Approve and publish" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await expect(page.getByRole("status")).toContainText("Published");

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    await page.goto(`/exams?institution=${f.institution}&role=student`);
    const mine = page.getByRole("article", { name: new RegExp(title) });
    await expect(mine).toContainText("Your seat");
    await expect(mine).toContainText(new RegExp(`${hall}, row \\d, seat \\d`));
    await fits(page);
    await page.screenshot({ path: testInfo.outputPath("seating-student-390.png"), fullPage: true });
    // Trying the plan or the room list directly gives nothing.
    for (const path of [`/exams/seating/${plan}`, `/exams/seating/${plan}/rooms/${room}`, "/exams/seating"]) {
      await page.goto(`${path}?institution=${f.institution}&role=student`);
      await expect(page.getByText("Riya Rao")).toHaveCount(0);
      await expect(page.getByRole("heading", { name: hall })).toHaveCount(0);
    }

    await signIn(page, "faculty");
    await page.goto(`/exams/seating?institution=${f.institution}&role=faculty`);
    await page.getByRole("link", { name: `Open ${hall} list` }).click();
    await expect(page.getByRole("table")).toContainText("Asha Sen");
    await fits(page);
    await page.screenshot({ path: testInfo.outputPath("seating-room-390.png"), fullPage: true });
  } finally {
    const plans = (await db.query<{ plan_id: string }>("SELECT plan_id FROM exam_seating_sitting WHERE sitting_id=$1", [exam])).rows.map(r => r.plan_id);
    await db.query("DELETE FROM notification WHERE kind='exam_seat' AND entity_id=ANY($1)", [plans]);
    for (const table of ["exam_room_record", "exam_seat", "exam_seating_invigilator", "exam_seating_room", "exam_seating_sitting"]) await db.query(`DELETE FROM ${table} WHERE plan_id=ANY($1)`, [plans]);
    await db.query("DELETE FROM exam_seating_plan WHERE id=ANY($1)", [plans]);
    await db.query("DELETE FROM exam_sitting WHERE id=$1", [exam]);
    await db.query("DELETE FROM delegation WHERE id=$1", [delegation]);
    await db.query("DELETE FROM campus_resource WHERE id=$1", [room]);
    await db.end();
  }
});
