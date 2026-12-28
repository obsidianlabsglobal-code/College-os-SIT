// covers: ID-017, ID-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { openWorkflow } from "./workspace-navigation";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { help, tours } from "../lib/guide-content";
import { heightOf } from "./support/size";

// A fresh fictional student and teacher (the seeded demo accounts start with the tour turned off) meet the welcome tour,
// step through it by keyboard, finish it, do not see it after a reload, then replay it from Help.
const evidence = "docs/evidence/guide-2026-11-30";
mkdirSync(evidence, { recursive: true });
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `no horizontal overflow at ${width} px`).toBe(width);

for (const role of ["student", "faculty"] as const) test(`a new ${role} gets the welcome tour once and can replay it from Help`, async ({ page }) => {
  test.setTimeout(120000);
  const id = `guide-${role}-${randomUUID().slice(0, 8)}`, email = `${id}@nexus.example.invalid`, steps = tours[role];
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const outcome = async () => (await db.query("SELECT outcome FROM guide_walkthrough WHERE institution_id=$1 AND account_id=$2 AND role=$3", [f.institution, id, role])).rows[0]?.outcome;
  try {
    // Same password hash as the demo accounts, so the fresh account signs in like them.
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [id, role === "student" ? "Kavya Fictional" : "Arun Fictional", email]);
    await db.query(`INSERT INTO account (id,"accountId","providerId","userId",password,"updatedAt")
      SELECT $1,$1,'credential',$1,a.password,now() FROM account a JOIN "user" u ON u.id=a."userId" WHERE u.email=$2 AND a."providerId"='credential'`, [id, demoEmail("student")]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [f.institution, id, role]);
    await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,$4)", [f.institution, f.offering, id, role]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const tour = page.locator("dialog.guide-tour");
    await expect(tour).toBeVisible();
    await expect(tour.getByRole("heading", { name: steps[0].title })).toBeVisible();
    await expect(tour.getByRole("button", { name: "Next" })).toBeFocused();
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/${role}-tour-390.png` });

    await expect(page.locator(steps[1].target!), "the section the next step points at is on Today").toBeVisible();
    await page.keyboard.press("Enter");
    await expect(tour.getByRole("heading", { name: steps[1].title })).toBeVisible();
    await expect(page.locator("[data-guide-target]"), "the step outlines its section of Today").toHaveCount(1);
    for (const control of await tour.locator("button, label").all()) expect(await heightOf(control), "44 px targets").toBeGreaterThanOrEqual(44);
    // Tab and Shift+Tab stay inside the tour: Don't show again, Back, Skip, Next.
    for (const key of ["Tab", "Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab"]) {
      await page.keyboard.press(key);
      expect(await page.evaluate(() => !!document.activeElement?.closest("dialog.guide-tour")), `${key} keeps focus in the tour`).toBe(true);
    }
    expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle), "visible focus").not.toBe("none");
    await page.keyboard.press("Shift+Tab");
    await expect(tour.getByRole("button", { name: "Back" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(tour.getByRole("heading", { name: steps[0].title })).toBeVisible();
    await tour.getByRole("button", { name: "Next" }).focus();
    for (const step of steps.slice(1)) {
      await page.keyboard.press("Enter");
      await expect(tour.getByRole("heading", { name: step.title })).toBeVisible();
    }
    await expect(tour.getByRole("button", { name: "Done" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(tour).toBeHidden();
    expect(await outcome()).toBe("finished");

    await page.reload();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await expect(page.locator("dialog.guide-tour"), "finished: not shown again after a reload").toHaveCount(0);

    await page.setViewportSize({ width: 1366, height: 768 });
    await openWorkflow(page, "Help");
    await expect(page.getByRole("heading", { level: 1, name: "Help" })).toBeVisible();
    for (const section of help[role]) await expect(page.getByRole("heading", { level: 2, name: section.title })).toBeVisible();
    await expect(page.getByText(help[role][0].steps[0])).toBeVisible();
    if (role === "faculty") {
      await page.getByRole("link", { name: "Student guide" }).click();
      await expect(page.getByRole("heading", { level: 2, name: help.student[0].title })).toBeVisible();
      await page.getByRole("link", { name: "Back to my guide" }).click();
    } else await expect(page.getByRole("heading", { name: "Guides for other roles" })).toHaveCount(0);
    await noOverflow(page, 1366);
    await page.screenshot({ path: `${evidence}/${role}-help-1366.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await noOverflow(page, 390);
    await page.screenshot({ path: `${evidence}/${role}-help-390.png`, fullPage: true });

    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByRole("link", { name: "Show the welcome tour again" }).click();
    const replay = page.locator("dialog.guide-tour");
    await expect(replay.getByRole("heading", { name: steps[0].title })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(replay.getByRole("heading", { name: steps[1].title })).toBeVisible();
    await noOverflow(page, 1366);
    await page.screenshot({ path: `${evidence}/${role}-tour-1366.png` });
    if (role === "faculty") {
      await replay.getByLabel("Don’t show again").check();
      await replay.getByRole("button", { name: "Skip" }).click();
      await expect(replay).toBeHidden();
      expect(await outcome()).toBe("turned_off");
    } else {
      await page.keyboard.press("Escape");
      await expect(replay).toBeHidden();
      expect(await outcome()).toBe("skipped");
    }
    await page.reload();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await expect(page.locator("dialog.guide-tour"), "the replay link does not stick after a reload").toHaveCount(0);
  } finally {
    await db.query("DELETE FROM audit_event WHERE actor_id=$1", [id]);
    await db.query("DELETE FROM guide_walkthrough WHERE account_id=$1", [id]);
    await db.query(`DELETE FROM session WHERE "userId"=$1`, [id]);
    await db.query(`DELETE FROM account WHERE "userId"=$1`, [id]);
    await db.query("DELETE FROM roster WHERE account_id=$1", [id]);
    await db.query("DELETE FROM membership WHERE account_id=$1", [id]);
    await db.query('DELETE FROM "user" WHERE id=$1', [id]);
    await db.end();
  }
});
