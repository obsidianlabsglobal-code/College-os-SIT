// covers: FC-030
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { busDelayFixture } from "./bus-delay-fixture";
import { heightOf } from "./support/size";

for (const [width, day] of [[390, "2026-10-28"], [1366, "2026-10-21"]] as const) test(`the teacher accepts a covered bus delay as an excused absence at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const fx = await busDelayFixture(owner, day);
  try {
    await fx.historicalTrip();
    await fx.boardAt(`${day}T04:10:00+05:30`);
    await fx.disrupt();
    await owner.query("UPDATE transport_disruption SET created_at=$3 WHERE institution_id=$1 AND trip_id=$2", [f.institution, fx.trip, `${day}T04:40:00+05:30`]);
    // The teacher recorded the student absent from the first class.
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, fx.ids.first, fx.faculty.account]);
    await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,'absent')", [f.institution, fx.ids.first, fx.student.account]);
    await owner.query("UPDATE class_session SET state='conducted',revision=1 WHERE institution_id=$1 AND id=$2", [f.institution, fx.ids.first]);
    const { rows: [student] } = await owner.query<{ name: string }>('SELECT name FROM "user" WHERE id=$1', [fx.student.account]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/timetable?institution=${f.institution}&role=faculty&day=${day}&session=${fx.ids.first}`, { waitUntil: "networkidle" });
    const region = page.getByRole("region", { name: "Bus delays" });
    await expect(region).toContainText(student.name);
    await expect(region.getByText("Not accepted", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: `test-results/bus-delay-decision-before-${width}.png`, fullPage: true });

    await region.getByLabel(`Reason for ${student.name}`).fill("Bus breakdown confirmed");
    const accept = region.getByRole("button", { name: `Accept as excused absence for ${student.name}`, exact: true });
    expect(await heightOf(accept)).toBeGreaterThanOrEqual(44);
    await accept.focus();
    await page.keyboard.press("Enter");
    await expect(region.getByText("Accepted: excused absence", { exact: true })).toBeVisible();
    await expect.poll(async () => (await owner.query<{ outcome: string }>(`SELECT outcome FROM class_bus_delay_decision
      WHERE institution_id=$1 AND session_id=$2 AND student_id=$3`, [f.institution, fx.ids.first, fx.student.account])).rows.map(r => r.outcome)).toEqual(["excused_absence"]);
    expect((await owner.query<{ status: string }>("SELECT status FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2 AND student_id=$3",
      [f.institution, fx.ids.first, fx.student.account])).rows.map(r => r.status)).toEqual(["absent"]);
    await expect(region.getByRole("button", { name: `Withdraw acceptance for ${student.name}`, exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: `test-results/bus-delay-decision-accepted-${width}.png`, fullPage: true });
  } finally {
    await owner.query("DELETE FROM class_bus_delay_decision WHERE institution_id=$1 AND session_id=$2", [f.institution, fx.ids.first]);
    await fx.clear();
    await owner.end();
  }
});
