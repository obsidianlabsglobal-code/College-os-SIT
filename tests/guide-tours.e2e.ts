// covers: ID-017, ID-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { tours } from "../lib/guide-content";
import type { Role } from "../lib/scope";

// Every role's tour, replayed from Help at phone and laptop sizes: each step lights a real part of the screen (the
// spotlight surrounds it), the card stays on the screen, and steps whose part is missing are left out of the count.
// Demo accounts keep their "Don't show again" choice; transport and driver use a fresh fictional account each.
const evidence = "docs/evidence/guide-tours-2026-11-30";
mkdirSync(evidence, { recursive: true });
const demo: Role[] = ["student", "faculty", "hod", "admin", "principal"];

async function walk(page: Page, role: Role, width: number) {
  const height = width === 390 ? 844 : 768;
  await page.setViewportSize({ width, height });
  await page.goto(`/?institution=${f.institution}&role=${role}&tour=1`);
  const tour = page.locator("dialog.guide-tour");
  await expect(tour.getByRole("heading", { name: tours[role][0].title })).toBeVisible();
  // For its first 2.5 seconds the tour counts every step as coming (Today fills in as it loads); then steps whose part is
  // not on this page (for example Transport before any route is published) drop out of the count.
  await page.waitForTimeout(2600);
  const counter = tour.getByText(/^Step \d+ of \d+$/);
  const titles = new Set(tours[role].map(step => step.title));
  let shot = false;
  for (let n = 1; ; n++) {
    await expect(counter).toHaveText(new RegExp(`^Step ${n} of \\d+$`));
    const total = Number((await counter.textContent())!.split(" of ")[1]);
    expect(total, "missing parts are left out of the count").toBeLessThanOrEqual(tours[role].length);
    const title = (await tour.getByRole("heading", { level: 2 }).textContent())!;
    expect(titles.has(title), `"${title}" is one of the ${role} steps`).toBe(true);
    // A step without a part of its own lights nothing; the mark of the step before goes a moment after the words change.
    const target = page.locator("[data-guide-target]"), lit = tours[role].some(step => step.title === title && (step.target || step.menu));
    await expect(target).toHaveCount(lit ? 1 : 0);
    if (lit) {
      expect(await target.evaluate(el => el.checkVisibility()), `${role} ${width}px: "${title}" lights something a person can see`).toBe(true);
      // The spotlight settles around the lit part once it has scrolled into view.
      await expect.poll(async () => {
        const [t, s] = [await target.boundingBox(), await page.locator(".guide-spotlight").boundingBox()];
        return !!t && !!s && s.x <= t.x + 1 && s.y <= t.y + 1 && s.x + s.width >= t.x + t.width - 1 && s.y + s.height >= t.y + t.height - 1;
      }, { message: `${role} ${width}px: the spotlight surrounds "${title}"` }).toBe(true);
    }
    await expect.poll(async () => {
      const c = await page.locator(".guide-card").boundingBox();
      return !!c && c.x >= 0 && c.y >= 0 && c.x + c.width <= width && c.y + c.height <= height;
    }, { message: `${role} ${width}px: the card for "${title}" is on the screen` }).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), "no horizontal overflow").toBe(width);
    if (!shot && lit) {
      // Let the spotlight finish moving (it eases between steps) before the evidence screenshot.
      let last = "";
      await expect.poll(async () => { const b = JSON.stringify(await page.locator(".guide-spotlight").boundingBox()); const still = b === last; last = b; return still; },
        { intervals: [300] }).toBe(true);
      await page.screenshot({ path: `${evidence}/${role}-${width}.png` });
      shot = true;
    }
    if (n === total) {
      await tour.getByLabel("Don’t show again").check();
      await tour.getByRole("button", { name: "Done" }).focus();
      await page.keyboard.press("Enter");
      await expect(tour).toBeHidden();
      return;
    }
    await tour.getByRole("button", { name: "Next" }).focus();
    await page.keyboard.press("Enter");
  }
}

for (const role of [...demo, "transport", "driver"] as Role[]) test(`the ${role} tour lights each part at phone and laptop sizes`, async ({ page }) => {
  test.setTimeout(120000);
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const fresh = !demo.includes(role), id = `tour-${role}-${randomUUID().slice(0, 8)}`;
  const email = fresh ? `${id}@nexus.example.invalid` : demoEmail(role);
  try {
    if (fresh) {
      // Same password hash as the demo accounts, so the fresh account signs in like them.
      await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [id, `Tour ${role} fictional`, email]);
      await db.query(`INSERT INTO account (id,"accountId","providerId","userId",password,"updatedAt")
        SELECT $1,$1,'credential',$1,a.password,now() FROM account a JOIN "user" u ON u.id=a."userId" WHERE u.email=$2 AND a."providerId"='credential'`, [id, demoEmail("student")]);
      await db.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [f.institution, id, role]);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    // A fresh account gets the tour on its own at first sign-in; close it so each size starts from a clean replay.
    if (fresh) {
      await expect(page.locator("dialog.guide-tour")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.locator("dialog.guide-tour")).toBeHidden();
    }
    for (const width of [390, 1366]) await walk(page, role, width);
  } finally {
    if (fresh) {
      await db.query("DELETE FROM audit_event WHERE actor_id=$1", [id]);
      await db.query("DELETE FROM guide_walkthrough WHERE account_id=$1", [id]);
      await db.query(`DELETE FROM session WHERE "userId"=$1`, [id]);
      await db.query(`DELETE FROM account WHERE "userId"=$1`, [id]);
      await db.query("DELETE FROM membership WHERE account_id=$1", [id]);
      await db.query('DELETE FROM "user" WHERE id=$1', [id]);
    } else {
      // Keep the demo account's tour turned off, as the seed leaves it, for every other browser test.
      await db.query(`INSERT INTO guide_walkthrough (institution_id,account_id,role,outcome) SELECT $1,id,$2,'turned_off' FROM "user" WHERE email=$3
        ON CONFLICT (institution_id,account_id,role) DO UPDATE SET outcome='turned_off'`, [f.institution, role, email]);
    }
    await db.end();
  }
});
