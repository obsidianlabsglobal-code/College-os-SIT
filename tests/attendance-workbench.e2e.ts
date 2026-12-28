// covers: ID-004, FC-005
// The quick roll sheet at phone and laptop widths: a timed 60-student path that counts its taps, roll number entry, undo, the
// check before saving, marks kept through a refresh and a lost connection, two devices, corrections, and the plain form
// without JavaScript. Fictional data only.
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { fixtures as f, demoEmail, demoPassword } from "../scripts/fixtures";
import { signOut } from "./sign-out";
import { toStep } from "./support/size";

async function signIn(page: Page, persona: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(persona));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

/** A class of 60: the demo student (no USN) and 59 with roll numbers 1 to 59. Each class is [starts, ends] in minutes from now. */
async function classOfSixty(classes: [number, number][]) {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Use a local fictional migration database.");
  const db = new Client({ connectionString: url }), tag = randomUUID(), room = randomUUID(), sessions = classes.map(() => randomUUID());
  const ids = Array.from({ length: 59 }, (_, i) => `${tag}-${i + 1}`);
  await db.connect();
  const { rows: [faculty] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
  await db.query(`INSERT INTO "user"(id,name,email,"emailVerified") SELECT x,'Lab Student '||lpad(n::text,2,'0'),x||'@nexus.example.invalid',false
    FROM unnest($1::text[]) WITH ORDINALITY u(x,n)`, [ids]);
  await db.query("INSERT INTO membership(institution_id,account_id,role) SELECT $1,unnest($2::text[]),'student'", [f.institution, ids]);
  await db.query("INSERT INTO roster(institution_id,offering_id,account_id,role) SELECT $1,$2,unnest($3::text[]),'student'", [f.institution, f.offering, ids]);
  await db.query(`INSERT INTO person_detail(institution_id,account_id,usn) SELECT $1,x,'4QX25ZZ'||lpad(n::text,3,'0') FROM unnest($2::text[]) WITH ORDINALITY u(x,n)`, [f.institution, ids]);
  await db.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Roll room ${tag.slice(0, 6)}`]);
  for (const [i, [from, to]] of classes.entries()) {
    await db.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()+$7*interval '1 minute',now()+$8*interval '1 minute','[)'),'published',1,$5,now())`,
    [f.institution, sessions[i], f.offering, f.section, faculty.id, room, from, to]);
  }
  return { db, sessions,
    counts: async (session: string, revision = 1) => (await db.query<{ present: number; absent: number; late: number }>(`SELECT count(*) FILTER (WHERE status='present' AND NOT observed_late)::int AS present,
      count(*) FILTER (WHERE status='absent')::int AS absent,count(*) FILTER (WHERE observed_late)::int AS late FROM class_attendance_mark WHERE session_id=$1 AND revision=$2`, [session, revision])).rows[0],
    clear: async () => {
      for (const table of ["class_attendance_mark", "class_attendance_revision"]) await db.query(`DELETE FROM ${table} WHERE session_id=ANY($1::uuid[])`, [sessions]);
      await db.query("DELETE FROM audit_event WHERE entity_id::text=ANY($1::text[])", [sessions]);
      await db.query("DELETE FROM class_session WHERE id=ANY($1::uuid[])", [sessions]);
      await db.query("DELETE FROM campus_resource WHERE id=$1", [room]);
      for (const table of ["person_detail", "roster", "membership"]) await db.query(`DELETE FROM ${table} WHERE account_id=ANY($1::text[])`, [ids]);
      await db.query('DELETE FROM "user" WHERE id=ANY($1::text[])', [ids]);
      await db.end();
    } };
}
const take = (session = "") => `/attendance/take?institution=${f.institution}&role=faculty${session && `&session=${session}`}`;
const sheetOf = (page: Page) => page.getByRole("region", { name: "Take class attendance" });
const student = (sheet: Locator, n: number) => sheet.getByRole("checkbox", { name: `${n}, Lab Student ${String(n).padStart(2, "0")}, absent`, exact: true });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

for (const [width, height] of [[390, 844], [1366, 768]] as const) test(`a class of 60 with 3 absentees is recorded in a few taps at ${width}px`, async ({ page }, info) => {
  const fx = await classOfSixty([[-10, 45], [-180, -120]]);
  // One pause before every tap stands in for a person finding the next control.
  const pause = 900;
  let taps = 0;
  const tap = async (target: Locator) => {
    await target.scrollIntoViewIfNeeded();
    await page.waitForTimeout(pause);
    const box = (await target.boundingBox())!;
    expect(toStep(Math.min(box.width, box.height))).toBeGreaterThanOrEqual(44);
    await target.click();
    taps += 1;
  };
  try {
    await page.setViewportSize({ width, height });
    await signIn(page, "faculty");
    const started = Date.now();
    // The address behind "Take attendance": the class going on now opens by itself although an older one also waits.
    await page.goto(take());
    taps += 1;
    await expect(page).toHaveURL(new RegExp(`session=${fx.sessions[0]}`));
    const sheet = sheetOf(page), check = page.getByRole("dialog");
    await expect(sheet.getByText("60 present, 0 absent", { exact: true })).toBeVisible();
    for (const n of [4, 17, 23]) await tap(student(sheet, n));
    await expect(sheet.getByText("57 present, 3 absent", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`roll-sheet-${width}.png`) });
    await tap(sheet.getByRole("button", { name: "Review", exact: true }));
    await expect(check.getByRole("heading", { name: "57 present, 3 absent" })).toBeFocused();
    for (const name of ["4 Lab Student 04", "17 Lab Student 17", "23 Lab Student 23"]) await expect(check.getByRole("group", { name })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`roll-check-${width}.png`) });
    expect(await fx.counts(fx.sessions[0]), "nothing is saved before the confirm step").toEqual({ present: 0, absent: 0, late: 0 });
    await tap(check.getByRole("button", { name: "Save 57 present, 3 absent" }));
    await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
    const seconds = (Date.now() - started) / 1000;
    info.annotations.push({ type: "roll-sheet", description: `${width}px: ${taps} taps, ${seconds.toFixed(1)} s` });
    console.log(`roll sheet at ${width}px: 60 students, 3 absent, ${taps} taps, ${seconds.toFixed(1)} s`);
    expect(taps).toBe(6);
    expect(seconds).toBeLessThan(20);
    expect(await fx.counts(fx.sessions[0])).toEqual({ present: 57, absent: 3, late: 0 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath(`roll-saved-${width}.png`) });
    // One tap to the next class that waits. It is over, so it is not called the next class.
    await page.getByRole("link", { name: /^Still to take: Introduction to Programming/ }).click();
    await expect(page).toHaveURL(new RegExp(`session=${fx.sessions[1]}`));
    await expect(sheet.getByText("60 present, 0 absent", { exact: true })).toBeVisible();
    // Everyone present still needs the check: a double tap on Review does not save.
    await sheet.getByRole("button", { name: "Review", exact: true }).dblclick();
    await expect(check.getByRole("heading", { name: "Everyone is present: all 60" })).toBeVisible();
    expect(await fx.counts(fx.sessions[1])).toEqual({ present: 0, absent: 0, late: 0 });
    await check.getByRole("button", { name: "Save 60 present, 0 absent" }).click();
    await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
    expect(await fx.counts(fx.sessions[1])).toEqual({ present: 60, absent: 0, late: 0 });
  } finally { await fx.clear(); }
});

test("roll numbers can be typed, unclear ones are named, and undo takes back the last step", async ({ page }) => {
  const fx = await classOfSixty([[-10, 45]]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "faculty");
    await page.goto(take(fx.sessions[0]));
    const sheet = sheetOf(page), numbers = sheet.getByLabel("Absent roll numbers"), undo = sheet.getByRole("button", { name: /^Undo/ });
    await numbers.fill("4, 17, 23");
    await numbers.press("Enter");
    for (const n of [4, 17, 23]) await expect(student(sheet, n)).toBeChecked();
    await expect(numbers).toHaveValue("");
    await numbers.fill("30 99");
    // Review reads what is still in the box first, and stops while something in it is unclear.
    await sheet.getByRole("button", { name: "Review", exact: true }).click();
    await expect(sheet.getByRole("alert")).toContainText("No student in this class has roll number 99.");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(numbers).toHaveValue("99");
    await expect(student(sheet, 30)).toBeChecked();
    await numbers.fill("");
    await undo.click();
    await expect(student(sheet, 30)).not.toBeChecked();
    await student(sheet, 9).focus();
    await page.keyboard.press("Space");
    await expect(student(sheet, 9)).toBeChecked();
    await expect(page.getByText("9 Lab Student 09, absent. 56 present, 4 absent.")).toBeAttached();
    await undo.click();
    await expect(sheet.getByText("57 present, 3 absent", { exact: true })).toBeVisible();
    await sheet.getByText("Find a name, or mark everyone").click();
    await sheet.getByLabel("Find a student").fill("student 17");
    await expect(sheet.getByText("1 of 60 students shown")).toBeVisible();
    await sheet.getByRole("button", { name: "Mark everyone absent" }).click();
    await expect(sheet.getByText("0 present, 60 absent", { exact: true })).toBeVisible();
    await undo.click();
    await expect(sheet.getByText("57 present, 3 absent", { exact: true })).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  } finally { await fx.clear(); }
});

test("a refresh and a lost connection keep the marks on the phone, and sign out forgets them", async ({ page, context }) => {
  const fx = await classOfSixty([[-10, 45], [-180, -120]]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "faculty");
    await page.goto(take(fx.sessions[0]));
    const sheet = sheetOf(page), check = page.getByRole("dialog");
    await student(sheet, 4).click();
    await student(sheet, 17).click();
    await page.reload();
    await expect(sheet.getByText("Not saved yet.", { exact: true })).toBeVisible();
    await expect(sheet.getByText("58 present, 2 absent", { exact: true })).toBeVisible();
    // Only this class: the other one starts clean.
    await page.goto(take(fx.sessions[1]));
    await expect(sheet.getByText("60 present, 0 absent", { exact: true })).toBeVisible();
    await page.goto(take(fx.sessions[0]));
    await expect(student(sheet, 17)).toBeChecked();
    // The connection drops before Review: checking still works, and Save says the marks are safe on this phone.
    await context.setOffline(true);
    await sheet.getByRole("button", { name: "Review", exact: true }).click();
    await check.getByRole("button", { name: "Save 58 present, 2 absent" }).click();
    await expect(check.getByRole("alert")).toContainText("Your marks are kept on this phone");
    await context.setOffline(false);
    await check.getByRole("button", { name: "Save 58 present, 2 absent" }).click();
    await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
    expect(await fx.counts(fx.sessions[0])).toEqual({ present: 58, absent: 2, late: 0 });
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.includes(":roll:") || k.includes("roll")).length)).toBe(0);
    await page.goto(take(fx.sessions[1]));
    await student(sheet, 5).click();
    await signOut(page);
    await expect(page.getByLabel("Password")).toBeVisible();
    expect(await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("nexus-draft-")).length)).toBe(0);
  } finally { await context.setOffline(false); await fx.clear(); }
});

async function second(browser: Browser, page: Page) {
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: { width: 390, height: 844 } });
  const other = await context.newPage();
  await signIn(other, "faculty");
  return { context, other };
}

test("two devices: the first record stays, the second is told and can compare, and other teachers cannot open it", async ({ page, browser }) => {
  const fx = await classOfSixty([[-10, 45], [-180, -120]]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "faculty");
    const { context, other } = await second(browser, page);
    try {
      await page.goto(take(fx.sessions[0]));
      await other.goto(take(fx.sessions[0]));
      const sheet = sheetOf(page), check = page.getByRole("dialog");
      await student(sheet, 4).click();
      await student(sheetOf(other), 8).click();
      await sheetOf(other).getByRole("button", { name: "Review", exact: true }).click();
      await other.getByRole("dialog").getByRole("button", { name: "Save 59 present, 1 absent" }).click();
      await expect(other.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
      await sheet.getByRole("button", { name: "Review", exact: true }).click();
      await check.getByRole("button", { name: "Save 59 present, 1 absent" }).click();
      await expect(check.getByRole("alert")).toContainText("already saved from another phone or by another teacher");
      await check.getByRole("link", { name: "Load the latest" }).click();
      const fix = page.getByRole("region", { name: "Correct recorded attendance" });
      await expect(fix.getByText("Attendance for this class was saved after you marked it.")).toBeVisible();
      await expect(fix.getByText(/still on this phone: 4 Lab Student 04 absent/)).toBeVisible();
      await expect(student(fix, 8)).toBeChecked();
      await expect(student(fix, 4)).not.toBeChecked();
      await fix.getByRole("button", { name: "Use my marks" }).click();
      await expect(student(fix, 4)).toBeChecked();
      await fix.getByRole("button", { name: "Review", exact: true }).click();
      await expect(check.getByText("8 Lab Student 08: absent to present")).toBeVisible();
      await check.getByRole("button", { name: "Checked the register" }).click();
      await check.getByRole("button", { name: "Save correction" }).click();
      await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
      expect(await fx.counts(fx.sessions[0], 1)).toEqual({ present: 59, absent: 1, late: 0 });
      expect(await fx.counts(fx.sessions[0], 2)).toEqual({ present: 59, absent: 1, late: 0 });

      // The office cancels the other class while its sheet is open.
      await page.goto(take(fx.sessions[1]));
      await sheet.getByRole("button", { name: "Review", exact: true }).click();
      await fx.db.query("UPDATE class_session SET state='cancelled',change_reason='Holiday',revision=revision+1 WHERE id=$1", [fx.sessions[1]]);
      await check.getByRole("button", { name: "Save 60 present, 0 absent" }).click();
      await expect(check.getByRole("alert")).toContainText("This class was cancelled while you were marking");
      await check.getByRole("link", { name: "Load the latest" }).click();
      await expect(page.getByText("This class was cancelled: Holiday. There is no attendance to take.")).toBeVisible();
      await context.clearCookies();
      await signIn(other, "replacement");
      expect((await other.goto(take(fx.sessions[0])))?.status()).toBe(404);
    } finally { await context.close(); }
  } finally { await fx.clear(); }
});

test("a teacher who was signed out keeps the marks and saves them after signing in again", async ({ page }) => {
  const fx = await classOfSixty([[-10, 45]]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "faculty");
    await page.goto(take(fx.sessions[0]));
    const sheet = sheetOf(page), check = page.getByRole("dialog");
    await student(sheet, 12).click();
    await sheet.getByRole("button", { name: "Review", exact: true }).click();
    await page.context().clearCookies();
    await check.getByRole("button", { name: "Save 59 present, 1 absent" }).click();
    await expect(check.getByRole("alert")).toContainText("You were signed out, so nothing was saved.");
    await expect(check.getByRole("link", { name: "Sign in again" })).toBeVisible();
    await signIn(page, "faculty");
    await page.goto(take(fx.sessions[0]));
    await expect(student(sheet, 12)).toBeChecked();
    await expect(sheet.getByText("59 present, 1 absent", { exact: true })).toBeVisible();
  } finally { await fx.clear(); }
});

test("without JavaScript the sheet is a plain form with the same check", async ({ browser, page }) => {
  const fx = await classOfSixty([[-10, 45]]);
  try {
    await signIn(page, "faculty");
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin, javaScriptEnabled: false, viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() });
    try {
      const plain = await context.newPage();
      await plain.goto(take(fx.sessions[0]));
      const sheet = sheetOf(plain);
      await student(sheet, 4).check();
      await sheet.getByLabel("Absent roll numbers").fill("17 23");
      await sheet.getByRole("button", { name: "Review", exact: true }).click();
      await expect(plain.getByRole("heading", { name: "57 present, 3 absent" })).toBeVisible();
      expect(await fx.counts(fx.sessions[0])).toEqual({ present: 0, absent: 0, late: 0 });
      // A change on the check step asks for one more look before it saves.
      await plain.getByRole("group", { name: "23 Lab Student 23" }).getByRole("radio", { name: "Arrived late" }).check();
      await plain.getByRole("button", { name: "Save 57 present, 3 absent" }).click();
      await expect(plain.getByRole("alert").filter({ hasText: "The numbers changed" })).toBeVisible();
      await plain.getByRole("button", { name: "Save 57 present, 2 absent, 1 late" }).click();
      await expect(plain.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
      expect(await fx.counts(fx.sessions[0])).toEqual({ present: 57, absent: 2, late: 1 });
    } finally { await context.close(); }
  } finally { await fx.clear(); }
});

test("from Today and the timetable: the same sheet, the class message and the saved totals", async ({ page }, info) => {
  const fx = await classOfSixty([[-26 * 60, -25 * 60]]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signIn(page, "faculty");
    // The class details on the timetable hold the same sheet.
    await page.goto(`/timetable?institution=${f.institution}&role=faculty&session=${fx.sessions[0]}#class-details`);
    const sheet = sheetOf(page);
    await expect(page.getByRole("button", { name: "Copy WhatsApp update" })).toHaveCount(0);
    await student(sheet, 12).click();
    await sheet.getByRole("button", { name: "Review", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Save 59 present, 1 absent" }).click();
    await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
    await page.screenshot({ path: info.outputPath("attendance-workbench-phone.png") });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy WhatsApp update" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Nothing has been sent" })).toBeVisible();
    const draft = await page.evaluate(() => navigator.clipboard.readText());
    expect(draft).toContain("Class: Introduction to Programming · Section A");
    expect(draft).toMatch(/Date: .+\nTime: .+Asia\/Kolkata/);
    expect(draft).toContain("Faculty: Riya Rao");
    expect(draft).toContain("Roster: 60 · Present: 59 · Absent: 1");
    expect(draft).not.toContain("Lab Student 12");
    await page.goto(take(fx.sessions[0]));
    await expect(page.getByRole("region", { name: "Correct recorded attendance" })).toBeVisible();
    await page.goto(`${take()}&view=all`);
    await expect(page.getByRole("heading", { name: "Take attendance", level: 1 })).toBeVisible();
    await expect(page.locator(`main a[href*="${fx.sessions[0]}"]`)).toHaveCount(0);
  } finally { await fx.clear(); }
});
