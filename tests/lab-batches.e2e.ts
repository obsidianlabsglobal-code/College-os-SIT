// covers: SA-009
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

test("the office creates a lab batch, places a student and schedules a batch class the student sees", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), room = randomUUID(), batch = `Lab ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Machines lab ${tag}`]);
  try {
    const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(new Date(Date.now() + 3 * 86400000));
    const path = (role: string, extra = "") => `/timetable?institution=${f.institution}&role=${role}${extra}`;
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.108" });
    await signIn(page, "admin");
    await page.goto(path("admin"));
    const section = page.getByRole("article", { name: "Section A lab batches" });
    await section.getByText("Add a batch").click();
    await section.getByLabel("Batch number").fill("9");
    await section.getByLabel("Batch name").fill(batch);
    await section.getByRole("button", { name: "Add batch" }).click();
    await expect(section).toContainText(`${batch}: 0 students`);
    await section.getByLabel("Student").selectOption({ label: "Asha Sen · No batch" });
    await section.getByRole("combobox", { name: /^Batch/ }).selectOption({ label: batch });
    await section.getByRole("button", { name: "Place student" }).click();
    await expect(section).toContainText(`${batch}: 1 student`);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Lab batches" }).screenshot({ path: info.outputPath(`lab-batches-${width}.png`) });
    }

    const form = page.getByRole("heading", { name: "Draft a weekly series in a room" }).locator("..");
    await form.getByLabel("Course and instructor").selectOption({ label: "Introduction to Programming · Section A · Term 1 · Riya Rao" });
    await form.getByLabel("Room").selectOption(room);
    await form.getByLabel("First start").fill(`${day}T15:00`);
    await form.getByLabel("First end").fill(`${day}T16:00`);
    await form.getByLabel("Who attends").selectOption({ label: `Section A · ${batch}` });
    await form.getByRole("button", { name: "Create class draft" }).click();
    await page.getByRole("button", { name: "Publish series" }).click();
    await expect(page.getByRole("button", { name: "Publish series" })).toHaveCount(0);

    await signIn(page, "student");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(path("student", `&day=${day}`));
      await expect(page.getByText(`Section A · ${batch}`).first()).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`lab-batch-student-${width}.png`), fullPage: true });
    }
  } finally {
    const sessions = (await db.query("SELECT id FROM class_session WHERE institution_id=$1 AND room_id=$2", [f.institution, room])).rows.map(r => r.id);
    await db.query("DELETE FROM notification WHERE entity_id=ANY($1)", [sessions]);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [sessions]);
    await db.query("DELETE FROM class_session WHERE id=ANY($1)", [sessions]);
    await db.query("DELETE FROM lab_batch_member WHERE batch_id IN (SELECT id FROM lab_batch WHERE name=$1)", [batch]);
    await db.query("DELETE FROM lab_batch WHERE name=$1", [batch]);
    await db.query("DELETE FROM campus_resource WHERE id=$1", [room]);
    await db.end();
  }
});
