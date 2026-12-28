// Layout audit (11 Dec): a report, never a pass/fail gate. For each seeded demo role it opens every page that role's menu
// offers (dock and the menu's groups), plus a few extra views, at 390x844 and 1366x768, and records layout problems:
// sideways overflow, clipped text, words broken in the middle, content hidden under the fixed dock or header, and tap
// targets under 44 px on phones. Results go to test-results/layout-audit/<role>.json with a full-page picture of every
// page at both widths. Fictional data only.
import "../scripts/environment";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { fullDay } from "./support/full-day";

const out = join("test-results", "layout-audit");
const shots = join(out, "shots");
const widths: [number, number][] = [[390, 844], [1366, 768]];

// [report name, person who signs in, role in the address]. Guardians are not part of the seed, so they are not audited.
const plan: [string, string, string][] = [
  ["student", "student", "student"],
  ["faculty", "faculty", "faculty"],
  ["hod", "hod", "hod"],
  ["principal", "principal", "principal"],
  ["admin", "admin", "admin"],
  ["transport", "replacement", "transport"],
];

type Issue = { page: string; width: number; kind: string; path: string; text: string; sizes: Record<string, number | string> };
type Visit = { page: string; width: number; status: number | null; finalUrl?: string; error?: string; issues: number };

async function signIn(page: Page, person: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

const scoped = (path: string, role: string) => {
  const url = new URL(path, "http://x");
  url.searchParams.set("institution", f.institution);
  url.searchParams.set("role", role);
  return url.pathname + url.search;
};
const slug = (path: string) => {
  const url = new URL(path, "http://x");
  url.searchParams.delete("institution");
  url.searchParams.delete("role");
  return (url.pathname + (url.search ? "_" + url.search.slice(1) : "")).replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "") || "home";
};

/** Every same-site page the role's menu links to, in menu order, scoped to the role. */
async function menuPages(page: Page, role: string) {
  await page.goto(scoped("/", role));
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => undefined);
  const hrefs = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLAnchorElement>(".nx-rail a[href], .app-sidebar a[href]"))
    .map(a => a.href));
  const seen = new Set<string>(), list: string[] = [];
  for (const href of ["/", ...hrefs]) {
    const url = new URL(href, "http://127.0.0.1:3000");
    if (url.host !== "127.0.0.1:3000" || url.pathname.startsWith("/api") || url.pathname.startsWith("/login")) continue;
    const path = scoped(url.pathname + url.search, role);
    if (!seen.has(path)) { seen.add(path); list.push(path); }
  }
  const extras = ["/timetable?view=week"];
  if (role === "student" || role === "transport") extras.push("/transport");
  if (role === "transport") extras.push("/transport/setup");
  if (role === "student") extras.push("/academics", "/exams", "/facilities");
  if (role === "admin") extras.push("/exams/seating", "/facilities", "/facilities/desk", "/transport/buses");
  if (role === "admin" || role === "hod") extras.push("/admin/semester", `/admin/semester?class=${f.section}`);
  for (const extra of extras) {
    const path = scoped(extra, role);
    if (!seen.has(path) && (extra !== "/timetable?view=week" || list.some(p => p.startsWith("/timetable")))) { seen.add(path); list.push(path); }
  }
  return list.slice(0, 70);
}

/** Runs in the page. phase "top": overflow, clipped text, mid-word breaks, content under top fixed bars, small targets.
 * phase "bottom": content under bottom fixed bars once the page cannot scroll further. */
function inspect({ phase, phone }: { phase: "top" | "bottom"; phone: boolean }) {
  const issues: { kind: string; path: string; text: string; sizes: Record<string, number | string> }[] = [];
  const W = window.innerWidth, H = window.innerHeight;
  const skipZone = "svg, script, style, noscript, template, [hidden], [aria-hidden=true], dialog:not([open]), .sr-only, nextjs-portal";
  const visible = (el: Element) => {
    if (el.closest(skipZone)) return false;
    const box = el.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    return (el as HTMLElement).checkVisibility ? (el as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
  };
  const pathOf = (el: Element | null) => {
    const parts: string[] = [];
    for (let node = el, depth = 0; node && node !== document.body && depth < 4; node = node.parentElement, depth++) {
      const classes = Array.from(node.classList).slice(0, 3).map(c => "." + c).join("");
      parts.unshift(node.tagName.toLowerCase() + (node.id ? "#" + node.id : "") + classes);
    }
    return parts.join(" > ");
  };
  const textOf = (el: Element) => ((el as HTMLElement).innerText || el.textContent || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const round = (n: number) => Math.round(n * 10) / 10;

  if (phase === "top") {
    // (a) sideways overflow, with the widest elements that stick out past the right edge.
    const scrollWidth = document.documentElement.scrollWidth;
    if (scrollWidth > W) {
      const culprits = Array.from(document.body.querySelectorAll("*")).filter(el => {
        if (!visible(el)) return false;
        const box = el.getBoundingClientRect();
        if (box.right <= W + 1) return false;
        // Only the outermost element that sticks out, and not one inside a sideways scroller.
        for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
          const s = getComputedStyle(p);
          if (["auto", "scroll", "hidden", "clip"].includes(s.overflowX)) return false;
          if (p.getBoundingClientRect().right > W + 1) return false;
        }
        return true;
      }).slice(0, 8);
      issues.push({ kind: "overflow-x", path: "html", text: culprits.map(c => pathOf(c)).join(" | ").slice(0, 400), sizes: { scrollWidth, innerWidth: W } });
      for (const c of culprits) issues.push({ kind: "overflow-x-element", path: pathOf(c), text: textOf(c), sizes: { right: round(c.getBoundingClientRect().right), innerWidth: W } });
    }

    // (b) clipped text: a box that hides overflow while its own text runs past its edges.
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      if (el.matches("input, textarea, select, svg, [role=img], img, video, canvas, iframe") || !visible(el)) continue;
      const s = getComputedStyle(el);
      const hidesX = ["hidden", "clip"].includes(s.overflowX), hidesY = ["hidden", "clip"].includes(s.overflowY);
      if (!hidesX && !hidesY) continue;
      const overX = hidesX && el.scrollWidth > el.clientWidth + 1, overY = hidesY && el.scrollHeight > el.clientHeight + 1;
      if (!overX && !overY) continue;
      if (el.clientWidth <= 2 || el.clientHeight <= 2 || !textOf(el)) continue;
      const truncated = s.textOverflow === "ellipsis" || (s.webkitLineClamp && s.webkitLineClamp !== "none");
      if (truncated && [el, el.parentElement, el.parentElement?.parentElement].some(n => n?.getAttribute("title") || n?.getAttribute("aria-label"))) continue;
      // Only when text itself crosses the clipping edge, not a decoration or a scrolled child.
      const box = el.getBoundingClientRect();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let cut = 0, sample = "";
      for (let n = walker.nextNode(), count = 0; n && count < 300; n = walker.nextNode(), count++) {
        if (!n.textContent?.trim() || !n.parentElement || n.parentElement.closest(skipZone)) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        for (const r of Array.from(range.getClientRects())) {
          if (r.width < 1) continue;
          const beyond = Math.max(hidesX ? r.right - box.right : 0, hidesX ? box.left - r.left : 0, hidesY ? r.bottom - box.bottom : 0, hidesY ? box.top - r.top : 0);
          if (beyond > cut + 1) { cut = beyond; sample = n.textContent.trim().slice(0, 60); }
        }
      }
      if (cut > 1) issues.push({ kind: "clipped-text", path: pathOf(el), text: sample || textOf(el), sizes: {
        clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight,
        cutPx: round(cut), ellipsis: truncated ? "yes, no full text" : "no" } });
    }

    // (c) one word drawn on two lines.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const reported = new Set<string>();
    let words = 0;
    for (let n = walker.nextNode(); n && words < 40000; n = walker.nextNode()) {
      const parent = n.parentElement, text = n.textContent ?? "";
      if (!parent || !text.trim() || parent.closest(skipZone) || !visible(parent)) continue;
      const re = /\S+/g;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        words++;
        const word = m[0];
        if (word.length < 2 || /[-‐‑–—/]/.test(word)) continue;
        const range = document.createRange();
        range.setStart(n, m.index); range.setEnd(n, m.index + word.length);
        const tops = new Set(Array.from(range.getClientRects()).filter(r => r.width > 0.5).map(r => Math.round(r.top / 3)));
        if (tops.size < 2) continue;
        const key = pathOf(parent) + "|" + word;
        if (reported.has(key)) continue;
        reported.add(key);
        issues.push({ kind: "mid-word-break", path: pathOf(parent), text: word.slice(0, 60),
          sizes: { lines: tops.size, parentWidth: round(parent.getBoundingClientRect().width), context: textOf(parent).slice(0, 60) } });
      }
    }

    // (e) tap targets under 44 px on phones (same rules as tests/touch-targets.e2e.ts).
    if (phone) {
      const selector = "button, .button, [role=button], summary, select, textarea, input:not([type=hidden]):not([type=checkbox]):not([type=radio]), a[href]";
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
        if (el.closest("[hidden], [aria-hidden=true], dialog:not([open]), .sr-only, .skip")) continue;
        const box = el.getBoundingClientRect(), style = getComputedStyle(el);
        if (box.width === 0 || box.height === 0 || style.visibility === "hidden" || style.display === "none") continue;
        if (el.tagName === "A" && style.display === "inline" && el.parentElement && getComputedStyle(el.parentElement).display !== "flex"
          && getComputedStyle(el.parentElement).display !== "grid") continue;
        const label = el.closest("label");
        if (label && label.getBoundingClientRect().height >= 43.5) continue;
        if (box.height < 43.5) issues.push({ kind: "small-target", path: pathOf(el), text: textOf(el) || el.getAttribute("name") || "",
          sizes: { height: round(box.height), width: round(box.width) } });
      }
    }
  }

  // (d) content under fixed bars: top bars at the top of the page, bottom bars once the page cannot scroll further.
  const atEnd = window.scrollY + H >= document.documentElement.scrollHeight - 2;
  if (phase === "bottom" && !atEnd) issues.push({ kind: "scroll-end-not-reached", path: "html", text: "", sizes: { scrollY: window.scrollY } });
  const bars = Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter(el => {
    if (getComputedStyle(el).position !== "fixed" || !visible(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.height > H * 0.6 && r.width > W * 0.6) return false; // a full-screen sheet or backdrop, not a bar
    return phase === "top" ? r.top <= 40 : r.bottom >= H - 40;
  }).filter((el, _, all) => !all.some(other => other !== el && other.contains(el)));
  if (bars.length) {
    const seen = new Set<string>();
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      if (bars.some(bar => bar.contains(el) || el.contains(bar)) || !visible(el)) continue;
      const own = Array.from(el.childNodes).some(c => c.nodeType === Node.TEXT_NODE && c.textContent?.trim());
      if (!own && !el.matches("button, a[href], input, select, textarea, img, [role=img], svg")) continue;
      const r = el.getBoundingClientRect();
      for (const bar of bars) {
        const b = bar.getBoundingClientRect();
        const ox = Math.min(r.right, b.right) - Math.max(r.left, b.left), oy = Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top);
        if (ox < 4 || oy < 4) continue;
        const key = pathOf(el) + "|" + pathOf(bar);
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push({ kind: phase === "top" ? "under-top-bar" : "under-bottom-bar", path: pathOf(el), text: textOf(el),
          sizes: { overlapX: round(ox), overlapY: round(oy), bar: pathOf(bar), barTop: round(b.top), elementBottom: round(r.bottom) } });
      }
    }
  }
  return issues.slice(0, 400);
}

async function auditPage(page: Page, path: string, width: number, height: number, name: string, issues: Issue[], visits: Visit[]) {
  const visit: Visit = { page: path, width, status: null, issues: 0 };
  try {
    const response = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 45000 });
    visit.status = response?.status() ?? null;
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => undefined);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.waitForTimeout(250);
    const final = new URL(page.url());
    if (final.pathname !== new URL(path, "http://x").pathname) visit.finalUrl = final.pathname + final.search;
    const top = await page.evaluate(inspect, { phase: "top" as const, phone: width < 600 });
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(400);
    const bottom = await page.evaluate(inspect, { phase: "bottom" as const, phone: width < 600 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const found = [...top, ...bottom].map(issue => ({ page: path, width, ...issue }));
    issues.push(...found);
    visit.issues = found.length;
    const file = join(shots, `${name}__${slug(path)}__${width}`);
    const png = await page.screenshot({ fullPage: true, timeout: 30000 });
    if (png.length > 1_500_000) writeFileSync(file + ".jpg", await page.screenshot({ fullPage: true, type: "jpeg", quality: 60, timeout: 30000 }));
    else writeFileSync(file + ".png", png);
  } catch (error) {
    visit.error = String(error).slice(0, 300);
  }
  visits.push(visit);
}

function writeReport(name: string, extra: Record<string, unknown>, visits: Visit[], issues: Issue[]) {
  const counts: Record<string, number> = {};
  for (const issue of issues) counts[`${issue.kind}@${issue.width}`] = (counts[`${issue.kind}@${issue.width}`] ?? 0) + 1;
  writeFileSync(join(out, `${name}.json`), JSON.stringify({ role: name, ...extra, counts, visits, issues }, null, 1));
}

test.beforeAll(() => mkdirSync(shots, { recursive: true }));

for (const [name, person, role] of plan) test(`layout audit: ${name}`, async ({ page }) => {
  test.setTimeout(45 * 60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const issues: Issue[] = [], visits: Visit[] = [];
  let pages: string[] = [], error: string | undefined;
  try {
    if (role === "transport") {
      // Transport office access for the "replacement" persona, as tests/transport-fixture.ts grants it (fictional database only).
      const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
      try {
        await owner.query(`INSERT INTO membership(institution_id,account_id,role) SELECT $1,id,'transport' FROM "user" WHERE email=$2
          ON CONFLICT DO NOTHING`, [f.institution, demoEmail(person)]);
      } finally { await owner.end(); }
    }
    await signIn(page, person);
    pages = await menuPages(page, role);
    for (const [width, height] of widths) {
      await page.setViewportSize({ width, height });
      for (const path of pages) {
        await auditPage(page, path, width, height, name, issues, visits);
        writeReport(name, { person, pages, partial: true }, visits, issues); // kept if the run is cut short
      }
    }
  } catch (caught) {
    error = String(caught).slice(0, 500);
  }
  writeReport(name, { person, pages, error }, visits, issues);
});

test("layout audit: a full day with long names", async ({ page }) => {
  test.setTimeout(10 * 60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const day = await fullDay(), issues: Issue[] = [], visits: Visit[] = [], pages: string[] = [];
  for (const [person, role, paths] of [[day.student, "student", ["/", "/timetable", "/timetable?view=week", "/academics", "/exams", "/finance", "/notices"]], [day.teacher, "faculty", ["/", "/timetable", `/attendance/take?session=${day.session}`]]] as const) {
    await page.context().clearCookies();
    await signIn(page, person);
    for (const [width, height] of widths) {
      await page.setViewportSize({ width, height });
      for (const path of paths) { const at = scoped(path, role).replace(f.institution, day.institution); pages.push(at); await auditPage(page, at, width, height, `full-day-${role}`, issues, visits); }
    }
  }
  writeReport("full-day", { pages }, visits, issues);
});

test("layout audit: signed out (login and driver phone)", async ({ page }) => {
  test.setTimeout(10 * 60_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const issues: Issue[] = [], visits: Visit[] = [];
  const pages = ["/login", "/driver", "/driver/get-app"];
  for (const [width, height] of widths) {
    await page.setViewportSize({ width, height });
    for (const path of pages) await auditPage(page, path, width, height, "signed-out", issues, visits);
  }
  writeReport("signed-out", { pages }, visits, issues);
});
