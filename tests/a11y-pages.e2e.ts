// covers: ID-015, AD-020
// Every role's pages, at least 60 each (all of them for the bus office and drivers, who have fewer), on a laptop and on two phones, in the dark and the light look:
// names and labels, headings, landmarks, addresses used twice, contrast of the colours that are really drawn, a focus that is seen, targets of 24 px (44 px for main
// controls on a phone) and no sideways scroll. The rules are in tests/support/page-check.ts. Fictional data only.
// The tests are cut in parts so that CI can spread them: npx playwright test a11y-pages --fully-parallel --shard=1/4
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import type { Role } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { signInAs } from "./support/core-jobs";
import { fullDay } from "./support/full-day";
import { collectPage, judgePage, unseenInHighContrast, type Fault } from "./support/page-check";
import { rolePages } from "./support/role-pages";

const people: [Role, string, number, number][] = [["student", "student", 60, 2], ["faculty", "faculty", 60, 2], ["hod", "hod", 60, 2], ["admin", "admin", 60, 2], ["principal", "principal", 60, 2], ["transport", "replacement", 60, 1], ["driver", "replacement", 60, 1]];
const enough: Partial<Record<Role, number>> = { transport: 15, driver: 8 };
const short = (path: string) => path.replace(/([?&])(institution|role)=[^&]*&?/g, "$1").replace(/[?&]+$/, "");

/** The page as it stands: letters loaded, nothing moving in, its buttons switched on. */
async function settled(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForFunction(() => !document.querySelector("main .skeleton-page, main fieldset.form-fields:disabled"), undefined, { timeout: 5_000 }).catch(() => undefined);
}
async function look(page: Page, path: string): Promise<(Fault & { width: number; theme: string })[]> {
  const found: (Fault & { width: number; theme: string })[] = [];
  for (const [width, height, theme, focus] of [[1366, 768, "dark", true], [390, 844, "light", true], [320, 640, "dark", false]] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    if (width === 1366) { const answer = await page.goto(path); if (answer?.status() !== 200) return [{ rule: "page-did-not-open", at: path, detail: String(answer?.status()), width, theme }]; await settled(page); }
    // Two frames: the new width and colours are drawn.
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    found.push(...judgePage(await page.evaluate(collectPage, { focus }), { visual: true, phone: width < 600 }).map(x => ({ ...x, width, theme })));
  }
  return found;
}
/** One line for each fault, however many pages it is on. */
function report(faults: Map<string, string[]>) {
  return [...faults].sort((a, b) => b[1].length - a[1].length).map(([line, where]) => `${line}\n      on ${where.length}: ${[...new Set(where)].slice(0, 4).join(", ")}`).join("\n");
}

test.beforeAll(async () => {
  mkdirSync("test-results/a11y", { recursive: true });
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Use a local fictional migration database.");
  const db = new Client({ connectionString: url });
  await db.connect();
  await db.query(`INSERT INTO membership(institution_id,account_id,role) SELECT $1,id,r FROM "user", unnest(ARRAY['transport','driver']) r WHERE email=$2 ON CONFLICT DO NOTHING`, [f.institution, demoEmail("replacement")]);
  await db.end();
});

for (const [role, person, want, parts] of people) for (let part = 0; part < parts; part++)
  test(`${role} pages, part ${part + 1} of ${parts}`, async ({ page }) => {
    test.setTimeout(10 * 60_000);
    await signInAs(page, person);
    const all = await rolePages(async path => { const r = await page.request.get(path); return { status: r.headers()["content-type"]?.startsWith("text/html") && !r.headers()["content-disposition"]?.startsWith("attachment") ? r.status() : 0, html: await r.text(), url: r.url() }; }, f.institution, role, want);
    expect(all.length, `pages of the ${role}`).toBeGreaterThanOrEqual(enough[role] ?? want);
    const mine = all.filter((_, n) => n % parts === part), faults = new Map<string, string[]>();
    for (const path of mine) for (const x of await look(page, path)) {
      const line = `${x.rule}: ${x.at}${x.detail ? ` (${x.detail})` : ""}`;
      faults.set(line, [...faults.get(line) ?? [], `${short(path)} at ${x.width} ${x.theme}`]);
    }
    const text = report(faults);
    writeFileSync(`test-results/a11y/${role}-${part + 1}.txt`, text);
    console.log(`A11Y ${role} ${part + 1}/${parts}: ${mine.length} pages at 1366, 390 and 320 px, ${faults.size} different faults${text ? `\n${text}` : ""}`);
    expect([...faults.keys()]).toEqual([]);
  });

// The pages with the most on them: six classes in a day with long names, a college with a long name, a class of 62, and the menu with its big button as the current page.
const busy = ["/", "/timetable", "/timetable?view=week", "/academics", "/exams", "/finance", "/notices"];
const inCollege = (path: string, institution: string, role: string) => { const u = new URL(path, "http://x"); u.searchParams.set("institution", institution); u.searchParams.set("role", role); return u.pathname + u.search; };

test("a full day, the roll sheet and the menu on it", async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const day = await fullDay(), faults: string[] = [];
  for (const [person, role, paths] of [[day.student, "student", busy], [day.teacher, "faculty", ["/", "/timetable", `/attendance/take?session=${day.session}`]]] as const) {
    await signInAs(page, person);
    for (const path of paths) {
      faults.push(...(await look(page, inCollege(path, day.institution, role))).map(x => `${role} ${short(path)} at ${x.width} ${x.theme}, ${x.rule}: ${x.at} ${x.detail ?? ""}`));
      // Someone who asked for less motion gets a page that stands still. (What follows the scrolling is not a movement of its own.)
      faults.push(...await page.evaluate(() => document.getAnimations().filter(a => a instanceof CSSAnimation && a.timeline instanceof DocumentTimeline && a.playState === "running").map(a => `moves although less motion is asked for: ${(a as CSSAnimation).animationName}`)));
    }
  }
  expect(faults).toEqual([]);
});

test("high contrast shows what is chosen, ticked and marked", async ({ page }) => {
  test.setTimeout(5 * 60_000);
  const day = await fullDay(), faults: string[] = [];
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce", forcedColors: "active" });
  for (const [person, role, paths] of [[day.student, "student", busy], [day.teacher, "faculty", ["/", "/timetable", "/timetable?view=week", `/attendance/take?session=${day.session}`]]] as const) {
    await signInAs(page, person);
    for (const path of paths) for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(inCollege(path, day.institution, role));
      await settled(page);
      faults.push(...(await page.evaluate(unseenInHighContrast)).map(what => `${role} ${short(path)} at ${width}: ${what}`));
      // The timetable is the page this was missed on: it always has a chosen day and a chosen view.
      if (path.startsWith("/timetable")) expect(await page.locator("main nav [aria-current], main ol [aria-current]").count()).toBeGreaterThan(1);
    }
  }
  expect(faults).toEqual([]);
});

test("letters twice as large lose nothing", async ({ page, context }) => {
  test.setTimeout(5 * 60_000);
  const day = await fullDay(), faults: string[] = [], browser = await context.newCDPSession(page);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  for (const [person, role, paths] of [[day.student, "student", busy], [day.teacher, "faculty", ["/", `/attendance/take?session=${day.session}`]]] as const) {
    await signInAs(page, person);
    for (const path of paths) for (const [width, height] of [[1366, 768], [780, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(inCollege(path, day.institution, role));
      // The browser's own setting for the size of letters, twice the usual 16 px, as a person sets it.
      await browser.send("Page.setFontSizes", { fontSizes: { standard: 32, fixed: 26 } });
      await settled(page);
      const seen = await page.evaluate(() => {
        const cut = [...document.querySelectorAll<HTMLElement>("main *, .app-top *, #workspace-navigation *")].filter(el => {
          const s = getComputedStyle(el), words = el.innerText?.trim();
          if (!words || !el.checkVisibility() || el.closest("[aria-hidden=true], .sr-only") || s.clipPath !== "none" || el.clientWidth <= 2 || el.closest("[title]")) return false;
          return ["hidden", "clip"].includes(s.overflowX) && el.scrollWidth > el.clientWidth + 1 || ["hidden", "clip"].includes(s.overflowY) && el.scrollHeight > el.clientHeight + 1;
        }).map(el => `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${el.innerText.trim().slice(0, 40)}"`);
        return { size: parseFloat(getComputedStyle(document.documentElement).fontSize), wide: document.documentElement.scrollWidth, cut };
      });
      expect(seen.size, "the letters are twice as large").toBe(32);
      if (seen.wide > width) faults.push(`${role} ${short(path)} at ${width}: ${seen.wide} px wide`);
      faults.push(...seen.cut.map(what => `${role} ${short(path)} at ${width}: cut off, ${what}`));
    }
  }
  expect(faults).toEqual([]);
});

test("signed-out pages", async ({ page }) => {
  const faults: string[] = [];
  for (const path of ["/login", "/login/code", "/driver/get-app", "/get-app", "/verify", "/help/accessibility", "/help/software"]) faults.push(...(await look(page, path)).map(x => `${path} at ${x.width} ${x.theme}, ${x.rule}: ${x.at} ${x.detail ?? ""}`));
  expect(faults).toEqual([]);
});
