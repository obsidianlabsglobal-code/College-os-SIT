// covers: FC-030
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { busDelayFixture } from "./bus-delay-fixture";

test("the teacher sees the bus-delay note on the student's first class, with only the reported time", async ({ page }) => {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const fx = await busDelayFixture(owner);
  try {
    await fx.disrupt();
    await fx.board();
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.goto(`/timetable?institution=${f.institution}&role=faculty&session=${fx.ids.first}`);
    const note = page.getByRole("region", { name: "Bus delays" });
    await expect(note).toContainText("Asha Sen");
    await expect(note).toContainText("Record what you observed");
    await expect(note).not.toContainText(/traffic|stop|route/i);
    await page.goto(`/timetable?institution=${f.institution}&role=faculty&session=${fx.ids.second}`);
    await expect(page.getByRole("region", { name: "Bus delays" })).toHaveCount(0);
  } finally {
    await fx.clear();
    await owner.end();
  }
});

// covers: FC-030
// covers: TO-011
for (const width of [390, 1366]) test(`a teacher can excuse recorded lateness and retain authority at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const fx = await busDelayFixture(owner, "2026-11-25");
  try {
    await fx.historicalTrip();
    await fx.boardAt(`${fx.day}T04:10:00+05:30`);
    await fx.disrupt();
    await fx.noticeAt(`${fx.day}T05:10:00+05:30`);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.goto(`/timetable?institution=${f.institution}&role=faculty&session=${fx.ids.first}`, { waitUntil: "networkidle" });
    const { rows: [student] } = await owner.query<{ name: string }>('SELECT name FROM "user" WHERE id=$1', [fx.student.account]);
    const tile = page.getByRole("checkbox", { name: `${student.name}, absent` }), check = page.getByRole("dialog");
    // A late student is tapped like an absent one, then set to Arrived late on the check step.
    await tile.click();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await check.getByRole("group", { name: student.name }).getByRole("radio", { name: "Arrived late" }).check();
    await check.getByRole("button", { name: /^Save \d+ present/ }).click();
    await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
    await page.getByRole("link", { name: "Correct a mark" }).click();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(check.getByText("Bus delay excuse", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: `test-results/bus-delay-excused-${width}.png`, fullPage: true });
    const override = check.getByLabel("Count as late even with a bus delay");
    await override.check();
    await check.getByLabel("Correction reason").fill("Teacher reviewed the record.");
    await check.getByRole("button", { name: "Save correction", exact: true }).click();
    await expect.poll(async () => (await owner.query<{ teacher_counts_late: boolean }>(`SELECT teacher_counts_late FROM class_attendance_mark
      WHERE institution_id=$1 AND session_id=$2 AND student_id=$3 AND revision=2`, [f.institution, fx.ids.first, fx.student.account])).rows[0]?.teacher_counts_late).toBe(true);
    await page.getByRole("link", { name: "Correct a mark" }).click();
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(override).toBeChecked();
    await expect(check.getByText("Bus delay excuse", { exact: true })).toHaveCount(0);
  } finally {
    await fx.clear();
    await owner.end();
  }
});
