// covers: SA-001, FC-001, DH-001, AD-010, LE-001
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { menus } from "../lib/workspace-menu";
import type { Role } from "../lib/scope";
import { heightOf } from "./support/size";

// Every role's home is one calm screen: one main thing, a few lines that need the person. Every other page is in the
// menu's closed groups. It is measured the way a person meets it: how many things there are to press, and how many words to read.
const people: [person: string, role: Role][] = [["student", "student"], ["faculty", "faculty"], ["hod", "hod"], ["admin", "admin"], ["principal", "principal"],
  ["replacement", "transport"], ["replacement", "driver"]];

async function signIn(page: Page, person: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

for (const [index, [person, role]] of people.entries())
  test(`${role} home: what to do now fits the first screen, little to press and little to read`, async ({ page }, info) => {
    const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    const granted = role === "transport" || role === "driver" ? (await db.query(`INSERT INTO membership (institution_id,account_id,role)
      SELECT $1,id,$3 FROM "user" WHERE email=$2 ON CONFLICT DO NOTHING RETURNING id`, [f.institution, demoEmail(person), role])).rows : [];
    try {
      await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.214.${index + 10}` });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await signIn(page, person);
      for (const [width, height] of [[390, 844], [1366, 768]]) {
        await page.setViewportSize({ width, height });
        await page.goto(`/?institution=${f.institution}&role=${role}`);
        const home = page.getByRole("main"), main = home.locator("[aria-labelledby='home-main']"), needs = home.getByRole("region", { name: "What needs you" });
        await expect(home.getByRole("heading", { level: 1 })).toHaveCount(1);
        await expect(main).toBeInViewport({ ratio: 1 });
        // One strong button: the lime signal is used once on the screen.
        expect(await main.locator(".button:not(.secondary)").count()).toBeLessThanOrEqual(1);
        const lines = needs.getByRole("listitem");
        if (await needs.count()) expect(await lines.count()).toBeLessThanOrEqual(5);
        if (await lines.count()) await expect(lines.first()).toBeInViewport();
        for (const link of await lines.getByRole("link").all()) expect(await heightOf(link)).toBeGreaterThanOrEqual(44);
        const seen = await home.evaluate(el => { const shown = (e: Element) => e.checkVisibility() && !e.closest(".sr-only");
          return { press: [...el.querySelectorAll("a, button, summary, input, select, textarea")].filter(shown).map(e => e.textContent!.trim()), words: (el as HTMLElement).innerText.split(/\s+/).filter(w => /\w/.test(w)).length }; });
        console.log(`HOME ${role} ${width} press=${seen.press.length} words=${seen.words}`);
        // A student and a teacher look at it between two classes: seven things to press, 90 words (a laptop also names the classes on the line of the day).
        const small = role === "student" || role === "faculty";
        expect(seen.press.length, seen.press.join(" | ")).toBeLessThanOrEqual(small ? 7 : 12);
        expect(seen.words, `${role} words`).toBeLessThanOrEqual(!small ? 150 : width === 390 ? 90 : 110);
        if (small && await needs.count()) expect(await lines.count()).toBeLessThanOrEqual(role === "student" ? 2 : 3);
        // A student's facts: every cell is one link as tall as a finger, and on a phone in the same first screen as the list.
        const facts = home.getByRole("list", { name: "Also yours" });
        if (role === "student") for (const link of await facts.getByRole("link").all()) expect(await heightOf(link)).toBeGreaterThanOrEqual(44);
        else await expect(facts).toHaveCount(0);
        // On a laptop the card with the day on it is as wide as the page.
        const line = main.getByRole("list", { name: /^(Today|Tomorrow|\w+day)/ });
        if (width === 1366 && await line.count()) {
          expect((await main.boundingBox())!.width).toBeGreaterThan(900);
          // Every class has its name on it, whole: nothing is wider or higher than its block.
          for (const block of await line.getByRole("listitem").all()) {
            await expect(block.locator("span").first()).toBeVisible();
            expect(await block.evaluate(el => [el.scrollWidth <= el.clientWidth + 1, el.scrollHeight <= el.clientHeight + 1]), await block.innerText()).toEqual([true, true]);
          }
        }
        // A phone names the next classes, two at most; the one on the card is not said twice.
        if (width === 390 && await line.count()) expect(await line.locator("li[data-phone]").count()).toBeLessThanOrEqual(2);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${role} at ${width}`).toBe(width);
        await page.screenshot({ path: info.outputPath(`home-${role}-${width}.png`), fullPage: true });

        // Everything else: the menu's own groups, closed. Keyboard: a group opens with Enter and its pages are finger-sized links.
        if (width === 390) await page.getByRole("button", { name: "More", exact: true }).click();
        const groups = width === 390 ? page.getByRole("dialog").getByRole("navigation", { name: "More workflows" }).locator("details") : page.locator("#workspace-navigation details");
        await expect(groups).toHaveCount(menus[role].groups.length);
        const first = groups.first();
        await first.locator("summary").focus();
        await page.keyboard.press("Enter");
        const pages = first.getByRole("link");
        await expect(pages.first()).toBeVisible();
        for (const link of await pages.all()) expect(await heightOf(link)).toBeGreaterThanOrEqual(44);
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${role} with a group open at ${width}`).toBe(width);
      }
      const overview = await page.goto(`/overview?institution=${f.institution}&role=${role}`);
      expect(overview?.status()).toBe(role === "transport" || role === "driver" ? 404 : 200);
    } finally {
      await db.query("DELETE FROM membership WHERE id=ANY($1::uuid[])", [granted.map(g => g.id)]);
      await db.end();
    }
  });
