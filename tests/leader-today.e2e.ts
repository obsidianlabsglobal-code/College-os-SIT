// Ease-of-use pass for leaders (7 Dec 2026): the HOD's and the office's Today opens with "Needs you today", the day's counts each
// with one button; attendance sits right under the focus slab; nothing overflows at 390, 1366 or 1920 px.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { openOverview } from "./workspace-navigation";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// The department has a published timetable: until then the overview asks for one instead of counting missed attendance.
const lesson = randomUUID();
const withDb = async (run: (db: Client) => Promise<unknown>) => { const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL }); await db.connect(); try { await run(db); } finally { await db.end(); } };
test.beforeAll(() => withDb(async db => {
  await db.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, lesson, `Room ${lesson.slice(0, 6)}`]);
  await db.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
    SELECT $1,$2,$2,$3,$4,id,$2,tstzrange(now()+interval '40 days',now()+interval '40 days 1 hour','[)'),'published',1,id,now() FROM "user" WHERE email=$5`, [f.institution, lesson, f.offering, f.section, demoEmail("faculty")]);
}));
test.afterAll(() => withDb(async db => {
  await db.query("DELETE FROM class_session WHERE id=$1", [lesson]);
  await db.query("DELETE FROM campus_resource WHERE id=$1", [lesson]);
}));

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out" }).isVisible()) await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}

async function noOverflow(page: Page, name: string, testInfo: import("@playwright/test").TestInfo) {
  for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: testInfo.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("HOD overview starts with what needs them and keeps attendance under the focus slab", async ({ page }, testInfo) => {
  await signIn(page, "hod");
  await openOverview(page);
  const needs = page.getByRole("region", { name: "Needs you today" });
  await expect(needs.getByRole("link", { name: /Review students|Student approvals/ })).toBeVisible();
  await expect(needs.getByRole("link", { name: "See attendance" })).toBeVisible();
  await expect(needs.getByRole("link", { name: "Open timetable" })).toHaveAttribute("href", /\/timetable\/grid\?/);
  await expect(needs.getByRole("link", { name: "Set up subjects" })).toHaveAttribute("href", /\/subjects\?/);
  await expect(needs.getByRole("link", { name: "See marks" })).toHaveAttribute("href", /\/marks\?/);
  const order = await page.evaluate(() => ["needs-you-title", "hod-focus", "hod-attendance-title", "activity-title"]
    .map(id => document.getElementById(id)!.getBoundingClientRect().top));
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  await expect(page.getByRole("link", { name: "Ask for a department briefing" })).toBeVisible();
  // Keyboard: the first tile's button takes focus with a visible outline.
  // Focus by keyboard, so the browser shows the keyboard focus outline.
  await needs.getByRole("link").first().focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(needs.getByRole("link").first()).toBeFocused();
  expect(await needs.getByRole("link").first().evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe("none");
  expect((await needs.getByRole("link").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await noOverflow(page, "hod-today", testInfo);
});

test("office overview counts students and staff waiting and links pilot health", async ({ page }, testInfo) => {
  await signIn(page, "admin");
  await openOverview(page);
  const needs = page.getByRole("region", { name: "Needs you today" });
  await expect(needs.getByRole("link", { name: /Review staff|Staff approvals/ })).toHaveAttribute("href", /\/approvals\/staff\?/);
  await expect(needs.getByRole("link", { name: "Check pilot health" })).toHaveAttribute("href", /\/admin\/pilot-health\?/);
  // The queue button on the slab keeps its own colours (it used to inherit the slab's link colour and vanish).
  const queue = page.getByRole("link", { name: /Open my queue|Assign waiting requests/ });
  expect(await queue.evaluate(el => getComputedStyle(el).color)).not.toBe(await queue.evaluate(el => getComputedStyle(el).backgroundColor));
  await noOverflow(page, "admin-today", testInfo);
});

test("principal overview shows attendance across departments right after the focus slab", async ({ page }, testInfo) => {
  await signIn(page, "principal");
  await openOverview(page);
  const [focus, attendance, compare] = await page.evaluate(() => ["principal-focus", "principal-attendance-title", "compare-title"]
    .map(id => document.getElementById(id)?.getBoundingClientRect().top ?? -1));
  expect(attendance).toBeGreaterThan(focus);
  expect(compare).toBeGreaterThan(attendance);
  await noOverflow(page, "principal-today", testInfo);
});

test("laptop menu reaches every item above the account card, and approvals carry a waiting count", async ({ page }) => {
  for (const person of ["hod", "admin"]) {
    await signIn(page, person);
    // The link's name stays the page name; a waiting count, when there is one, is its description ("3 waiting").
    const approvals = page.getByRole("navigation", { name: "Campus workflows" }).getByRole("link", { name: "Student approvals", exact: true });
    await expect(approvals).toBeVisible();
    const described = await approvals.getAttribute("aria-describedby");
    if (described) await expect(page.locator(`[id="${described}"]`)).toHaveText(/^\d+ waiting$/);
    for (const [width, height] of [[1280, 720], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      const items = page.locator("#workspace-navigation a:visible, #workspace-navigation button:visible");
      for (let i = 0; i < await items.count(); i++) {
        const item = items.nth(i);
        await item.focus();
        expect(await item.evaluate(el => {
          const r = el.getBoundingClientRect(), card = document.querySelector(".nx-account")!.getBoundingClientRect();
          return r.top >= -1 && r.bottom <= innerHeight + 1 && (r.bottom <= card.top + 1 || r.top >= card.bottom - 1);  // 1px for sub-pixel layout
        }), `${person} item ${i} visible when focused at ${width}`).toBe(true);
      }
    }
  }
});
