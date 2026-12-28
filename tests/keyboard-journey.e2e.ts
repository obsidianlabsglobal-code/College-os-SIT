// covers: ID-015, AD-020
// The main job of the ten core pages done with the keyboard alone: skip link, Tab, Space, arrows and Enter. Every stop on the way must be a real control in
// plain sight with a visible focus. The result is read from the database. Fictional data only.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { at, coreRecords, formOf, scriptsRun, signInAs, type CoreRecords } from "./support/core-jobs";

let fx: CoreRecords;
test.beforeAll(async () => { fx = await coreRecords(); });
test.afterAll(async () => { await fx?.clear(); });
test.use({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" } as Parameters<typeof test.use>[0]);

async function open(page: Page, person: string, path: string, role = person) {
  await signInAs(page, person);
  await page.goto(at(path, role));
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible();
  await scriptsRun(page);
  // Past the menu in one step.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
}

/** Presses Tab until this control has the focus, and looks at every stop. */
async function tabTo(page: Page, target: Locator, most = 60) {
  // Tab goes past a box that is still switched off: a form is, until its own scripts run.
  await expect(target).toBeEnabled();
  const passed: string[] = [];
  for (let n = 0; n < most; n++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el), up = el.parentElement ? getComputedStyle(el.parentElement) : s, r = el.getBoundingClientRect();
      const ring = (x: CSSStyleDeclaration) => x.outlineStyle !== "none" && parseFloat(x.outlineWidth) > 0 || x.boxShadow !== "none";
      return { name: `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.innerText ?? "").trim().slice(0, 40)}"`, ring: ring(s) || ring(up), seen: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight };
    });
    expect(stop, `the focus left the page after: ${passed.join(", ")}`).not.toBeNull();
    passed.push(stop!.name);
    expect(stop, stop!.name).toMatchObject({ ring: true, seen: true });
    if (await target.evaluate(el => el === document.activeElement)) return;
  }
  throw new Error(`Not reached with ${most} presses of Tab: ${target}. Passed: ${passed.join(", ")}`);
}
const send = (form: Locator) => form.locator("button:not([type=button])").last();

test("home: the main button opens its page", async ({ page }) => {
  await open(page, "student", "/");
  const main = page.locator("#main a[href]").first(), href = new URL((await main.getAttribute("href"))!, "http://x").pathname;
  await tabTo(page, main);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(url => url.pathname === href);
});

test("timetable: from one day to the whole week", async ({ page }) => {
  await open(page, "student", "/timetable");
  await tabTo(page, page.locator('#main a[href*="view=week"]').first());
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/view=week/);
  await expect(page.locator('#main a[href*="view=week"]').first()).toBeVisible();
});

test("attendance: one absent, checked and saved", async ({ page }) => {
  await open(page, "faculty", `/attendance/take?session=${fx.session}`);
  await tabTo(page, page.locator("#main input[type=checkbox]").first());
  await page.keyboard.press("Space");
  await expect(page.locator("#main input[type=checkbox]").first()).toBeChecked();
  await tabTo(page, page.locator("#main").getByRole("button", { name: "Review", exact: true }), 120);
  await page.keyboard.press("Enter");
  const save = page.getByRole("dialog").getByRole("button", { name: /^Save/ });
  await expect(save).toBeEnabled();
  await tabTo(page, save);
  await page.keyboard.press("Enter");
  await expect.poll(() => fx.count("class_attendance_mark WHERE institution_id=$1 AND session_id=$2 AND status='absent'", [fx.session])).toBe(1);
});

test("marks: a new test with one student's mark", async ({ page }) => {
  await open(page, "faculty", "/marks");
  const form = await formOf(page, "input[name=operation][value=marks-start]"), name = form.locator("input[name=name]"), mark = form.locator('input[inputmode="decimal"], input[aria-label^="Marks for"], input[name^="same:"], input[name^="mark:"]').first();
  await tabTo(page, name);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(`Test ${fx.tag}`);
  await tabTo(page, form.locator("input[name=max_marks]"));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("25");
  await tabTo(page, mark);
  await page.keyboard.type("18");
  await tabTo(page, send(form));
  await page.keyboard.press("Enter");
  await expect.poll(() => fx.count("internal_assessment WHERE institution_id=$1 AND name=$2", [`Test ${fx.tag}`])).toBe(1);
});

test("notices: written and posted", async ({ page }) => {
  await open(page, "faculty", "/notices");
  const form = await formOf(page, "input[name=operation][value=draft-notice]"), who = form.locator("select[name=audience]");
  await tabTo(page, who);
  if (!await who.inputValue()) await page.keyboard.press("ArrowDown");
  await expect(who).not.toHaveValue("");
  await tabTo(page, form.locator("input[name=title]"));
  await page.keyboard.type(`Lab moved ${fx.tag}`);
  await tabTo(page, form.locator("textarea[name=body]"));
  await page.keyboard.type("Fictional notice.");
  await tabTo(page, send(form));
  await page.keyboard.press("Enter");
  await expect.poll(() => fx.count("notice WHERE institution_id=$1 AND title=$2", [`Lab moved ${fx.tag}`])).toBe(1);
});

test("requests: a letter asked for", async ({ page }) => {
  await open(page, "student", "/requests");
  const form = await formOf(page, "input[name=operation][value=create-request]");
  await tabTo(page, form.locator("textarea[name=description]"));
  await page.keyboard.type(`Fictional letter ${fx.tag}`);
  await tabTo(page, send(form));
  await page.keyboard.press("Enter");
  await expect.poll(() => fx.count("service_request WHERE institution_id=$1 AND description LIKE $2", [`%Fictional letter ${fx.tag}%`])).toBe(1);
});

test("leave: a day asked for", async ({ page }) => {
  await open(page, "faculty", "/leave");
  const form = await formOf(page, "input[name=operation][value=request]"), day = form.locator("input[name=from]");
  await tabTo(page, day);
  // Month, day, year, as the box asks for them in the test browser's language. A day far ahead meets no other leave.
  await page.keyboard.type("08172028");
  await expect(day).toHaveValue("2028-08-17");
  await tabTo(page, form.locator("textarea[name=reason]"));
  await page.keyboard.type(`Fictional reason ${fx.tag}`);
  await tabTo(page, send(form));
  await page.keyboard.press("Enter");
  await expect.poll(() => fx.count("staff_leave WHERE institution_id=$1 AND reason=$2", [`Fictional reason ${fx.tag}`])).toBe(1);
});

test("approvals: a waiting student let in", async ({ page }) => {
  await open(page, "admin", "/approvals/students");
  await tabTo(page, page.getByRole("button", { name: `Approve Kiran Fictional ${fx.tag}`, exact: true }));
  await page.keyboard.press("Enter");
  await expect.poll(() => fx.count("signup_request WHERE institution_id=$1 AND account_id=$2 AND state='approved'", [fx.joiner])).toBe(1);
});

test("bus: another stop chosen", async ({ page }) => {
  await open(page, "student", "/transport");
  const form = page.locator("#main form").filter({ has: page.locator("input[name=operation][value=change-my-bus]") }), group = page.locator("#main details").filter({ has: page.locator("input[name=operation][value=change-my-bus]") }).first(), stop = form.locator("select[name=choice]");
  // The page's frame stands before its bus list has come.
  await expect(form).toBeAttached();
  if (await group.count() && !await group.evaluate((el: HTMLDetailsElement) => el.open)) {
    await tabTo(page, group.locator("summary").first());
    await page.keyboard.press("Enter");
  }
  await tabTo(page, stop);
  for (let n = 0; n < 60 && !(await stop.inputValue()).startsWith(fx.bus); n++) await page.keyboard.press("ArrowDown");
  expect((await stop.inputValue()).startsWith(fx.bus)).toBe(true);
  await tabTo(page, send(form));
  await page.keyboard.press("Enter");
  await expect.poll(() => fx.count("transport_bus_rider WHERE institution_id=$1 AND account_id=$2 AND bus_id=$3 AND active", [fx.student, fx.bus])).toBe(1);
});

test("ask: opened with a key, asked and answered", async ({ page }) => {
  await open(page, "student", "/");
  await page.keyboard.press("/");
  const box = page.getByRole("dialog").getByRole("textbox");
  await expect(box).toBeFocused();
  await page.keyboard.type("timetable");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/timetable/);
  // The window gives the focus back when it is closed without a choice.
  await page.goto(at("/", "student"));
  const button = page.getByRole("link", { name: "Ask or search", exact: true });
  await scriptsRun(page);
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(box).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
});
