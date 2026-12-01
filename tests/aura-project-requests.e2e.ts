// covers: AGST-011
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a student sends a mentor request from project discovery only after confirming it, on a phone and a laptop", async ({ page }, info) => {
  const tag = randomBytes(3).toString("hex"), message = `Fictional request ${tag}: could you guide my sensor project?`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const ids = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
  const [faculty, student] = [await ids("faculty"), await ids("student")];
  const { rows: [previous] } = await db.query("SELECT expertise,state FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2", [f.institution, faculty]);
  try {
    await db.query("DELETE FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [f.institution, faculty, student]);
    await db.query(`INSERT INTO mentor_listing (institution_id,faculty_id,expertise,state) VALUES ($1,$2,$3,'published')
      ON CONFLICT (institution_id,faculty_id) DO UPDATE SET expertise=EXCLUDED.expertise,state='published'`, [f.institution, faculty, `Fictional sensing mentoring ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.83" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    await page.goto(`/aura/agents/project-discovery?institution=${f.institution}&role=student`);
    await page.getByRole("combobox", { name: /^Join a team or ask a mentor/ }).selectOption({ label: "Ask mentor: Riya Rao" });
    await page.getByRole("button", { name: "Prepare" }).click();
    const failed = page.locator("form p.error");
    await expect(page.getByText("Waiting for your confirmation", { exact: true }).or(failed)).toBeVisible();
    expect(await failed.allTextContents()).toEqual([]);
    expect((await db.query("SELECT count(*)::int AS n FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [f.institution, faculty, student])).rows[0].n).toBe(0);
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(message);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath("project-request-390.png"), fullPage: true });
    await page.getByRole("button", { name: "Confirm and save" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Mentor request sent. The teacher can accept or decline it.")).toBeVisible();
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.reload();
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
    await page.screenshot({ path: info.outputPath("project-request-1366.png"), fullPage: true });
    const { rows } = await db.query("SELECT message,state FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [f.institution, faculty, student]);
    expect(rows).toEqual([{ message, state: "pending" }]);
  } finally {
    await db.query("DELETE FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [f.institution, faculty, student]);
    if (previous) await db.query("UPDATE mentor_listing SET expertise=$3,state=$4 WHERE institution_id=$1 AND faculty_id=$2", [f.institution, faculty, previous.expertise, previous.state]);
    else await db.query("DELETE FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2", [f.institution, faculty]);
    await db.end();
  }
});
