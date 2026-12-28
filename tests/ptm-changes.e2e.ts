// Batch R: a class mentor moves a parent–teacher meeting, then cancels it with a reason; the section's student sees
// "Time changed", then "Cancelled" with the reason, at phone and laptop sizes.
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
const q = (role: string) => `institution=${f.institution}&role=${role}`;
const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
const day = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));

for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) test.describe(`at ${viewport.width}px`, () => {
  test.use({ viewport });
  test("change and cancel a parent–teacher meeting; the student sees each change", async ({ page }, info) => {
    const tag = randomUUID().slice(0, 6), place = `Seminar hall ${tag}`;
    const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [riya, admin] = [await id("faculty"), await id("admin")];
    await db.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [f.institution, f.section, riya, admin]);
    const { rows: [meeting] } = await db.query<{ id: string }>(`INSERT INTO parent_teacher_meeting (institution_id,section_id,starts_at,place,agenda,scheduled_by)
      VALUES ($1,$2,clock_timestamp()+interval '2 days',$3,'Mid-semester progress.',$4) RETURNING id`, [f.institution, f.section, place, riya]);
    try {
      await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.204.${viewport.width === 390 ? 11 : 12}` });
      await signIn(page, "faculty");
      await page.goto(`/mentoring/ptm?${q("faculty")}`);
      const card = page.getByRole("listitem").filter({ hasText: place }).first();
      await card.getByText("Change or cancel").click();
      await card.getByLabel("Date").fill(day(3));
      await card.getByLabel("Time").fill("11:15");
      await card.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Meeting changed")).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: place }).first()).toContainText("Time changed");
      await noOverflow(page);
      await page.screenshot({ path: info.outputPath(`ptm-changed-${viewport.width}.png`), fullPage: true });

      await signIn(page, "student");
      await page.goto(`/overview?${q("student")}&all=1`);
      await expect(page.getByRole("link", { name: new RegExp(`Time changed: .*${place}`) })).toBeVisible();

      await signIn(page, "faculty");
      await page.goto(`/mentoring/ptm?${q("faculty")}`);
      const again = page.getByRole("listitem").filter({ hasText: place }).first();
      await again.getByText("Change or cancel").click();
      await again.getByLabel(/Reason for cancelling/).fill("Clash with the university exam timetable.");
      await again.getByRole("button", { name: "Cancel meeting" }).click();
      await expect(page.getByText("Meeting cancelled.")).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: place }).first()).not.toContainText("Change or cancel");

      await signIn(page, "student");
      await page.goto(`/mentoring/ptm?${q("student")}`);
      const seen = page.getByRole("listitem").filter({ hasText: place }).first();
      await expect(seen).toContainText("Cancelled");
      await expect(seen).toContainText("Clash with the university exam timetable.");
      await noOverflow(page);
      await page.screenshot({ path: info.outputPath(`ptm-cancelled-student-${viewport.width}.png`), fullPage: true });
    } finally {
      await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=$2)", [f.institution, meeting.id]);
      await db.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [f.institution, meeting.id]);
      await db.query("DELETE FROM parent_teacher_meeting WHERE institution_id=$1 AND id=$2", [f.institution, meeting.id]);
      await db.end();
    }
  });
});
