// covers: SA-006, SA-007
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

const signIn = async (page: Page, alias: string) => {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
};

test("a student asks for medical leave on a phone and the HOD approves it on a laptop", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const reason = `Fever, doctor's note ${randomUUID().slice(0, 6)}`;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    await page.goto(`/timetable?institution=${f.institution}&role=student#attendance`);
    await page.getByRole("link", { name: "Ask for medical leave or official duty to be excused" }).click();
    await expect(page.getByRole("heading", { name: "Attendance exceptions", level: 1 })).toBeVisible();
    await page.getByLabel("What happened (the HOD reads this)").fill(reason);
    await page.getByRole("button", { name: "Send to the HOD" }).click();
    await expect(page.getByText("Request sent to the HOD.")).toBeVisible();
    const mine = page.getByRole("listitem").filter({ hasText: reason });
    await expect(mine.getByText("Awaiting the HOD")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath("exception-student-390.png"), fullPage: true });

    await page.setViewportSize({ width: 1366, height: 768 });
    await signIn(page, "hod");
    await page.goto(`/overview?institution=${f.institution}&role=hod&all=1`);
    await page.getByRole("link", { name: /attendance exception/i }).first().click();
    const request = page.getByRole("listitem").filter({ hasText: reason });
    await request.getByLabel("Decision").selectOption("approve");
    await request.getByLabel("Reason the student will see").fill("Doctor's note seen");
    await request.getByRole("button", { name: "Record decision for Asha Sen" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: reason }).getByText("Approved")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
    await page.screenshot({ path: info.outputPath("exception-hod-1366.png"), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    await page.goto(`/attendance-exceptions?institution=${f.institution}&role=student`);
    await expect(page.getByRole("listitem").filter({ hasText: reason }).getByText("Doctor's note seen")).toBeVisible();
  } finally {
    await db.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND reason=$2", [f.institution, reason]);
    await db.end();
  }
});
