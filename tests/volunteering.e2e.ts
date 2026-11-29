// Exercises SL-005 (volunteering) in Chromium. Not run on this computer (the Chromium download is blocked), so it carries no covers line.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, alias: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}

async function noOverflow(page: Page, name: string, outputPath: (name: string) => string) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("the office publishes a service activity, a student logs hours, the coordinator verifies them and they show on the profile", async ({ browser }, info) => {
  test.setTimeout(120000);
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const title = `Fictional tree planting ${randomUUID().slice(0, 6)}`;
  const { rows: [{ today, first }] } = await db.query<{ today: string; first: string }>(`SELECT (clock_timestamp() AT TIME ZONE timezone)::date::text AS today,
    ((clock_timestamp() AT TIME ZONE timezone)::date - 2)::text AS first FROM institution WHERE id=$1`, [f.institution]);
  const last = new Date(today); last.setUTCDate(last.getUTCDate() + 7);
  try {
    // The office, on a phone.
    const office = await (await browser.newContext()).newPage();
    await office.setViewportSize({ width: 390, height: 844 });
    await signIn(office, "admin");
    await office.goto(`/volunteering?institution=${f.institution}&role=admin`);
    const publish = office.getByRole("region", { name: "Publish a service activity" });
    await publish.getByText("New activity").click();
    await publish.locator("input[name=title]").fill(title);
    await publish.locator("textarea[name=description]").fill("Plant fictional saplings along the hostel road.");
    await publish.locator("input[name=location]").fill("Fictional hostel road");
    await publish.locator("input[name=starts]").fill(first);
    await publish.locator("input[name=ends]").fill(last.toISOString().slice(0, 10));
    await publish.locator("select[name=coordinator]").selectOption({ label: "Riya Rao" });
    await publish.getByRole("button", { name: "Publish activity", exact: true }).click();
    await expect(publish.getByText("Activity published. Students can now find it.")).toBeVisible();
    await expect(office.getByRole("region", { name: "All service activities" }).getByText(title).first()).toBeVisible();
    await noOverflow(office, "volunteering-office", (name: string) => info.outputPath(name));

    // A student logs hours.
    const student = await (await browser.newContext()).newPage();
    await student.setViewportSize({ width: 390, height: 844 });
    await signIn(student, "student");
    await student.goto(`/volunteering?institution=${f.institution}&role=student`);
    const card = student.getByRole("region", { name: "Service activities" }).getByRole("listitem").filter({ hasText: title });
    await card.getByText("Log hours").click();
    await card.locator("input[name=served]").fill(today);
    await card.locator("input[name=hours]").fill("2.5");
    await card.locator("textarea[name=summary]").fill("Planted and watered fictional saplings.");
    await card.getByRole("button", { name: "Send hours", exact: true }).click();
    await expect(card.getByText("Hours sent to the coordinator.")).toBeVisible();
    const mine = student.getByRole("region", { name: "My hours" });
    await expect(mine.getByText("Waiting for review").first()).toBeVisible();
    await noOverflow(student, "volunteering-student", (name: string) => info.outputPath(name));

    // The coordinator verifies them, on a laptop.
    const teacher = await (await browser.newContext()).newPage();
    await teacher.setViewportSize({ width: 1366, height: 768 });
    await signIn(teacher, "faculty");
    await teacher.goto(`/volunteering?institution=${f.institution}&role=faculty`);
    const activity = teacher.getByRole("region", { name: title });
    await activity.locator("select[name=decision]").first().selectOption("verify");
    await activity.getByRole("button", { name: "Record review", exact: true }).first().click();
    await expect(activity.getByText("Verified", { exact: true }).first()).toBeVisible();
    await noOverflow(teacher, "volunteering-coordinator", (name: string) => info.outputPath(name));

    // The verified hours are on the student's own profile.
    await student.goto(`/profile?institution=${f.institution}&role=student`);
    const service = student.getByRole("region", { name: "Verified volunteering" });
    await expect(service.getByText(`Volunteering: ${title}`)).toBeVisible();
    await expect(service.getByText(/2\.5 hours on .* verified by Riya Rao/)).toBeVisible();
    await noOverflow(student, "volunteering-profile", (name: string) => info.outputPath(name));
  } finally {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM service_activity WHERE institution_id=$1 AND title=$2", [f.institution, title]);
    const ids = rows.map(r => r.id);
    const entries = (await db.query<{ id: string }>("SELECT id FROM service_contribution WHERE institution_id=$1 AND activity_id=ANY($2)", [f.institution, ids])).rows.map(r => r.id);
    await db.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, [...ids, ...entries]]);
    await db.query("DELETE FROM service_contribution WHERE institution_id=$1 AND activity_id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM service_activity WHERE institution_id=$1 AND id=ANY($2)", [f.institution, ids]);
    await db.end();
  }
});
