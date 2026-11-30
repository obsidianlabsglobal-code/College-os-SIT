// covers: AGFT-007, AGHD-002
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// Fictional records only, seeded through the owner pool. The office decides a teacher's class-change request and records
// a teaching-hour limit on the timetable page, on a phone and a laptop.
test("the office approves a teacher's class-change request and records a teaching-hour limit", async ({ page }, info) => {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const i = f.institution, room = randomUUID(), session = randomUUID(), request = randomUUID(), tz = "Asia/Kolkata";
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: tz }).format(new Date(Date.now() + 6 * 86_400_000));
  const reason = `Fictional e2e reason ${request.slice(0, 6)}`;
  const { rows: [teacher] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'E2E change room','room','Fictional block')", [i, room]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(($6||' 06:00')::timestamp AT TIME ZONE $7,($6||' 07:00')::timestamp AT TIME ZONE $7),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, session, f.offering, teacher.id, room, day, tz]);
    await owner.query(`INSERT INTO class_change_request (institution_id,id,session_id,session_revision,requested_by,starts_local,ends_local,reason)
      VALUES ($1,$2,$3,0,$4,($5||' 20:00')::timestamp,($5||' 21:00')::timestamp,$6)`, [i, request, session, teacher.id, day, reason]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.81" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("admin"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/timetable?institution=${i}&role=admin`);
      const panel = page.getByRole("region", { name: "Class-change requests" });
      await expect(panel.getByText(reason).filter({ visible: true }).first()).toBeVisible();
      await expect(page.getByRole("region", { name: "Teaching-hour limits" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width === 390) await expect(panel.getByRole("table")).toBeHidden();
      else await expect(panel.getByRole("table", { name: "Class-change requests" })).toBeVisible();
      const button = panel.getByRole("button", { name: "Record decision" }).first();
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await panel.screenshot({ path: info.outputPath(`class-changes-${width}.png`) });
    }

    await page.setViewportSize({ width: 1366, height: 768 });
    const row = page.getByRole("row", { name: new RegExp(reason) });
    await row.getByRole("combobox", { name: /^Decision/ }).selectOption("approved");
    await row.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("row", { name: new RegExp(reason) }).getByText("Approved, class moved")).toBeVisible();
    const { rows: [moved] } = await owner.query("SELECT to_char(lower(slot) AT TIME ZONE $3,'HH24:MI') AS start FROM class_session WHERE institution_id=$1 AND id=$2", [i, session, tz]);
    expect(moved.start).toBe("20:00");

    const limits = page.getByRole("region", { name: "Teaching-hour limits" });
    await limits.getByRole("combobox", { name: /^Teacher/ }).selectOption({ label: "Riya Rao" });
    await limits.getByLabel("Weekly teaching hours").fill("18");
    await limits.getByRole("button", { name: "Save limit" }).click();
    await expect(limits.getByRole("row", { name: /Riya Rao/ }).getByText("18 h a week")).toBeVisible();
  } finally {
    await owner.query("DELETE FROM teaching_hour_limit WHERE institution_id=$1 AND account_id=$2", [i, teacher.id]);
    await owner.query("DELETE FROM class_change_request WHERE institution_id=$1 AND session_id=$2", [i, session]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, session]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
    await owner.end();
  }
});
