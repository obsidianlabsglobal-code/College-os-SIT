// covers: ID-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// Founder rule (ID-015): 44 px touch targets on phones and a visible keyboard focus on laptops. Each role's main pages are
// measured at 390 px: every visible button, form control, summary and stand-alone link must be at least 44 px tall
// (inline links inside running text are exempt, as in WCAG 2.5.8). At 1366x768 the first focus stops reached with Tab
// must each draw an outline or a focus ring. Fictional data only.
const plan: [string, string, string[]][] = [
  ["student", "student", ["/", "/timetable", "/transport", "/notices", "/cases", "/settings", "/settings/data", "/learning"]],
  ["faculty", "faculty", ["/", "/timetable", "/grading", "/approvals/students", "/facilities", "/attendance/take"]],
  ["hod", "hod", ["/", "/cases", "/attendance-exceptions"]],
  ["admin", "admin", ["/", "/admin/pilot-health", "/admin/privacy", "/admin/software", "/settings", "/admin/students", "/cases"]],
];

async function signIn(page: Page, person: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

const pageUrl = (path: string, role: string) => `${path}?institution=${f.institution}&role=${role}`;

for (const [person, role, paths] of plan) test(`${person} touch targets are at least 44 px at 390 and focus is visible at 1366`, async ({ page }) => {
  test.setTimeout(180000);
  await signIn(page, person);
  const small: string[] = [], unseen: string[] = [];
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of paths) {
    const response = await page.goto(pageUrl(path, role));
    expect(response?.status(), path).toBe(200);
    await page.waitForLoadState("networkidle");
    const found = await page.evaluate(() => {
      const out: string[] = [];
      const selector = "button, .button, [role=button], summary, select, textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), a[href]";
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
        if (el.closest("[hidden], [aria-hidden=true], dialog:not([open]), .sr-only, .skip")) continue;
        const box = el.getBoundingClientRect(), style = getComputedStyle(el);
        if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") continue;
        // Inline links inside running text are exempt; a link that is its own block, flex or grid item is a target.
        if (el.tagName === "A" && style.display === "inline" && el.parentElement && getComputedStyle(el.parentElement).display !== "flex"
          && getComputedStyle(el.parentElement).display !== "grid") continue;
        // A control wrapped by a label that is itself tall enough is reached through the label.
        const label = el.closest("label");
        if (label && label.getBoundingClientRect().height >= 43.5) continue;
        if (box.height < 43.5) out.push(`${el.tagName.toLowerCase()}${el.className ? "." + String(el.className).split(" ").filter(Boolean).join(".") : ""} "${(el.innerText || el.getAttribute("aria-label") || el.getAttribute("name") || "").trim().slice(0, 40)}" ${Math.round(box.height)}px`);
      }
      return out;
    });
    small.push(...found.map(item => `${path}: ${item}`));
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  for (const path of paths.slice(0, 3)) {
    await page.goto(pageUrl(path, role));
    await page.waitForLoadState("networkidle");
    await page.locator("body").click({ position: { x: 1, y: 1 } });
    for (let stop = 0; stop < 12; stop++) {
      await page.keyboard.press("Tab");
      const state = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const ring = (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) || (style.boxShadow !== "none" && style.boxShadow !== "");
        return { ring, name: `${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 40)}"` };
      });
      if (state && !state.ring) unseen.push(`${path}: ${state.name}`);
    }
  }
  expect(small, `targets under 44 px at 390:\n${small.join("\n")}`).toEqual([]);
  expect(unseen, `focus without a visible ring at 1366:\n${unseen.join("\n")}`).toEqual([]);
});
