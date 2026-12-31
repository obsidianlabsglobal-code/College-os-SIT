// Pictures and paint times of the pages people use most, on fictional data, for a person (or the rater) to look at. Not a pass or fail
// gate. The pictures are printed to the run's log as text (SHOT lines), because the log is readable where artifact downloads are not;
// scripts/read-shots.py turns a saved log back into pictures.
import "../../scripts/environment";
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../../scripts/fixtures";
import { fillForm, formOf, scriptsRun } from "../support/core-jobs";
import { db as app } from "../../lib/db";
import { fullDay, type FullDay } from "../support/full-day";
import { fullYear } from "../support/full-year";

test.describe.configure({ mode: "serial" });
const tag = randomUUID().slice(0, 8);
let session = "", day: FullDay;
test.afterAll(() => app.end());

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (path: string, role: string) => { const u = new URL(path, "http://x"); u.searchParams.set("institution", f.institution); u.searchParams.set("role", role); return u.pathname + u.search + u.hash; };

async function shot(page: Page, name: string, fullPage = false) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(500);
  const data = (await page.screenshot({ type: "jpeg", fullPage, quality: page.viewportSize()!.width < 600 ? 60 : 50 })).toString("base64");
  const size = 7000, parts = Math.ceil(data.length / size);
  for (let i = 0; i < parts; i++) console.log(`SHOT ${name} ${i + 1}/${parts} ${data.slice(i * size, (i + 1) * size)}`);
}

test.beforeAll(async () => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Use a local fictional migration database.");
  const db = new Client({ connectionString: url }), ids = Array.from({ length: 59 }, (_, i) => `${tag}-${i + 1}`), room = randomUUID();
  const first = ["Aarav", "Bhavya", "Chetan", "Divya", "Esha", "Farhan", "Gowri", "Harsha", "Isha", "Jeevan"], last = ["Fictional", "Sample", "Example", "Demo", "Test", "Trial"];
  session = randomUUID();
  await db.connect();
  const { rows: [faculty] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
  await db.query(`INSERT INTO "user"(id,name,email,"emailVerified") SELECT x.id,x.name,x.id||'@nexus.example.invalid',false FROM jsonb_to_recordset($1::jsonb) x(id text,name text)`,
    [JSON.stringify(ids.map((id, i) => ({ id, name: `${first[i % 10]} ${last[Math.floor(i / 10)]}` })))]);
  await db.query("INSERT INTO membership(institution_id,account_id,role) SELECT $1,unnest($2::text[]),'student'", [f.institution, ids]);
  await db.query("INSERT INTO roster(institution_id,offering_id,account_id,role) SELECT $1,$2,unnest($3::text[]),'student'", [f.institution, f.offering, ids]);
  await db.query("INSERT INTO person_detail(institution_id,account_id,usn) SELECT $1,x,'4QX25ZZ'||lpad(n::text,3,'0') FROM unnest($2::text[]) WITH ORDINALITY u(x,n)", [f.institution, ids]);
  await db.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Room ${tag.slice(0, 3)}`]);
  await db.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-interval '10 minutes',now()+interval '45 minutes','[)'),'published',1,$5,now())`, [f.institution, session, f.offering, f.section, faculty.id, room]);
  // An ordinary busy day, so the homes are seen with work on them: two older classes without attendance, work due tomorrow, a notice, and
  // people and requests waiting.
  const { rows: [admin] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
  const { rows: [student] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  for (const hours of [27, 51]) { const id = randomUUID(); await db.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-make_interval(hours=>$7),now()-make_interval(hours=>$7-1),'[)'),'published',1,$5,now())`, [f.institution, id, f.offering, f.section, faculty.id, room, hours]); }
  await db.query(`INSERT INTO assignment(institution_id,offering_id,title,description,deadline,max_marks,published_at,author_id)
    VALUES ($1,$2,'Loops worksheet','Fictional worksheet',now()+interval '1 day',10,now(),$3)`, [f.institution, f.offering, faculty.id]);
  await db.query("INSERT INTO notice(institution_id,author_id,author_role,title,body,published_at) VALUES ($1,$2,'admin','Library open till 8 PM this week','Fictional notice.',now())", [f.institution, admin.id]);
  await db.query(`INSERT INTO service_request(institution_id,student_id,description,category) VALUES ($1,$2,'Fictional bonafide letter for a bank','enrollment_letter')`, [f.institution, student.id]);
  for (const n of [1, 2]) {
    await db.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,$2,$1||'@nexus.example.invalid',true)`, [`${tag}-join-${n}`, `Kiran Fictional ${n}`]);
    await db.query("INSERT INTO signup_request(institution_id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,$4,1,$5,$6)", [f.institution, `${tag}-join-${n}`, `Kiran Fictional ${n}`, `4QX25ZY00${n}`, f.section, f.term]);
  }
  // The driver's own pages need a person with that role.
  await db.query(`INSERT INTO membership(institution_id,account_id,role) SELECT $1,id,'driver' FROM "user" WHERE email=$2 ON CONFLICT DO NOTHING`, [f.institution, demoEmail("replacement")]);
  await db.end();
});

const pages: [person: string, role: string, name: string, path: string][] = [
  ["student", "student", "home", "/"], ["student", "student", "academics", "/academics"], ["student", "student", "record", "/mentoring/record/me"], ["student", "student", "timetable", "/timetable"], ["student", "student", "notices", "/notices"],
  ["student", "student", "bus", "/transport"], ["student", "student", "request", "/requests"],
  ["faculty", "faculty", "home", "/"], ["faculty", "faculty", "marks", "/marks"], ["faculty", "faculty", "leave", "/leave"], ["faculty", "faculty", "overview", "/overview"],
  ["faculty", "faculty", "teacher-profile", "/teacher-profile"], ["hod", "hod", "teacher-profiles", "/teacher-profile"],
  ["principal", "principal", "appraisal", "/appraisal"],
  ["hod", "hod", "home", "/"], ["hod", "hod", "semester", "/admin/semester"], ["principal", "principal", "home", "/"],
  ["admin", "admin", "home", "/"], ["admin", "admin", "approvals", "/approvals/students"], ["admin", "admin", "setup", "/admin"], ["admin", "admin", "automation", "/automation"],
];
// One page of every part of the college, on a phone in dark and in light, so its colours are seen side by side in both.
const areas: typeof pages = [
  ["student", "student", "help", "/help"], ["student", "student", "exams", "/exams"], ["student", "student", "fees", "/finance"], ["student", "student", "results", "/results"],
  ["student", "student", "feedback", "/feedback"], ["hod", "hod", "feedback", "/feedback"],
  ["hod", "hod", "short", "/eligibility?view=short"],
  ["student", "student", "clubs", "/clubverse"], ["student", "student", "settings", "/settings"],
  ["hod", "hod", "class", `/subjects?section=${f.section}`], ["admin", "admin", "people", "/admin?view=people"],
  ["replacement", "driver", "home", "/"], ["replacement", "driver", "bus", "/driver"],
];
for (const scheme of ["dark", "light"] as const) for (const [width, height] of [[390, 844], [1366, 768]] as const)
  test(`pictures ${scheme} ${width}`, async ({ page }) => {
    test.setTimeout(10 * 60_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width, height });
    let who = "";
    if (width === 390) { await page.goto("/login", { waitUntil: "load" }); await shot(page, `sign-in-390-${scheme}`); }
    for (const [person, role, name, path] of [...pages.filter(([, , name]) => scheme === "dark" || name === "home"), ...width === 390 ? areas : []]) {
      if (who !== person) { await signIn(page, person); who = person; }
      try {
        await page.goto(at(path, role), { waitUntil: "load" });
        await shot(page, `${role}-${name}-${width}-${scheme}`);
        if (person === "student" && name === "home") {
          // The person's own menu: it slides in once, then stands still for the picture. Escape gives the page back for the next one.
          await page.getByRole("button", { name: "Your account" }).click();
          await shot(page, `${role}-account-${width}-${scheme}`);
          await page.keyboard.press("Escape");
        }
        if (name === "home" && scheme === "dark") console.log(`HOME ${role} ${width} ${JSON.stringify(await page.getByRole("main").evaluate((el: HTMLElement) => ({
          press: [...el.querySelectorAll("a, button, summary, input, select, textarea")].filter(e => e.checkVisibility()).length, words: el.innerText.split(/\s+/).filter(w => /\w/.test(w)).length })))}`);
      } catch (error) { console.log(`SHOT-FAILED ${role}-${name}-${width} ${String(error).slice(0, 200)}`); }
    }
    if (scheme === "light") return;
    await signIn(page, "faculty");
    await page.goto(at(`/attendance/take?session=${session}`, "faculty"), { waitUntil: "load" });
    for (const n of ["4", "17"]) await page.getByRole("checkbox", { name: new RegExp(`^${n},`) }).click();
    await page.evaluate(() => scrollTo(0, 0));
    await shot(page, `faculty-roll-${width}-dark`);
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: /^Save/ })).toBeEnabled();  // it stays off for a moment against double taps
    await shot(page, `faculty-roll-check-${width}-dark`);
    await signIn(page, "student");
    await page.goto(at("/", "student"));
    if (width === 390) {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await shot(page, "student-menu-390-dark");
      await page.keyboard.press("Escape");
    }
    await page.getByRole("link", { name: "Ask or search", exact: true }).click();
    await page.getByLabel("Ask or search in your own words").fill("i need bonafide certificate");
    await page.waitForTimeout(1500);
    await shot(page, `student-ask-${width}-dark`);
  });

// A full day: six classes, long names, a class of 62, an exam, fees and notices, in a college with a long name. Then the same pages as people see them who ask
// their device for high contrast. (Every picture here is taken with less motion asked for.)
test("pictures of a full day", async ({ page }) => {
  test.setTimeout(10 * 60_000);
  day = await fullDay();
  const there = (path: string, role: string) => at(path, role).replace(f.institution, day.institution), roll = `/attendance/take?session=${day.session}`;
  const student: [string, string][] = [["home", "/"], ["timetable", "/timetable"], ["week", "/timetable?view=week"], ["academics", "/academics"], ["exams", "/exams"], ["fees", "/finance"], ["notices", "/notices"]], teacher: [string, string][] = [["home", "/"], ["roll", roll]];
  for (const [person, role, list] of [[day.student, "student", student], [day.teacher, "faculty", teacher]] as const) {
    await signIn(page, person);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      for (const [name, path] of list) for (const contrast of width === 390 && ["home", "timetable", "academics", "roll"].includes(name) ? ["none", "active"] as const : ["none"] as const) {
        await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce", forcedColors: contrast });
        await page.goto(there(path, role), { waitUntil: "load" });
        await shot(page, `full-${role}-${name}-${width}-${contrast === "none" ? "dark" : "contrast"}`);
      }
    }
  }
});

// The same college with a year of work in it: every page of a teacher's year and of a student's record as it looks when it is used, from top to bottom.
test("pictures of a full year", async ({ page }) => {
  test.setTimeout(12 * 60_000);
  const year = await fullYear(day), there = (path: string, role: string) => at(path, role).replace(f.institution, day.institution), mentee = encodeURIComponent(day.student), teacher = encodeURIComponent(day.teacher);
  const last = year.year - 1;
  const lists: [person: string, role: string, list: [string, string][]][] = [
    [day.student, "student", [["record", "/mentoring/record/me"], ["results", "/results"], ["results-review", `/results?subject=${year.failed}`], ["feedback", "/feedback"], ["feedback-form", `/feedback/${year.form}`]]],
    [day.teacher, "faculty", [["record", `/mentoring/record/${mentee}`], ["records", "/mentoring/record"], ["profile", "/teacher-profile"], ["appraisal", "/appraisal"], ["appraisal-closed", `/appraisal?year=${last}`], ["feedback", "/feedback"], ["feedback-result", `/feedback/${year.result}`]]],
    [year.head, "hod", [["home", "/"], ["record", `/mentoring/record/${mentee}`], ["profiles", "/teacher-profile"], ["profile", `/teacher-profile?teacher=${teacher}`], ["appraisal", "/appraisal"], ["appraisal-open", `/appraisal?open=${year.appraisal}`], ["feedback", "/feedback"], ["short", "/eligibility?view=short"]]],
    [year.principal, "principal", [["home", "/"], ["appraisal", "/appraisal"], ["record", `/mentoring/record/${mentee}`]]],
  ];
  for (const [person, role, list] of lists) {
    await signIn(page, person);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      for (const scheme of ["dark", "light"] as const) {
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
        for (const [name, path] of list) try {
          await page.goto(there(path, role), { waitUntil: "load" });
          await shot(page, `year-${role}-${name}-${width}-${scheme}`, true);
        } catch (error) { console.log(`SHOT-FAILED year-${role}-${name}-${width} ${String(error).slice(0, 200)}`); }
      }
    }
  }
});

test("paint times on a slow phone", async ({ page, context }) => {
  test.setTimeout(10 * 60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  // Once for the whole test: added inside the loop, every earlier copy would count the same shift and the same long task again.
  await page.addInitScript(() => {
    const w = window as unknown as { nx: { lcp: number; cls: number; tbt: number; moved: string[] } }; w.nx = { lcp: 0, cls: 0, tbt: 0, moved: [] };
    new PerformanceObserver(l => { for (const e of l.getEntries()) w.nx.lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver(l => { for (const e of l.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean; sources?: { node: Node | null; previousRect: DOMRect; currentRect: DOMRect }[] })[]) if (!e.hadRecentInput) {
      w.nx.cls += e.value;
      for (const s of e.sources ?? []) w.nx.moved.push(`${s.node?.nodeName}.${(s.node as Element | null)?.className ?? ""} "${s.node?.textContent?.slice(0, 30) ?? ""}" ${Math.round(s.previousRect.y)}+${Math.round(s.previousRect.height)} to ${Math.round(s.currentRect.y)}+${Math.round(s.currentRect.height)}`);
    } }).observe({ type: "layout-shift", buffered: true });
    new PerformanceObserver(l => { for (const e of l.getEntries()) w.nx.tbt += Math.max(0, e.duration - 50); }).observe({ type: "longtask", buffered: true });
  });
  const client = await context.newCDPSession(page);
  const slow = async (on: boolean) => {
    await client.send("Network.enable");
    await client.send("Network.emulateNetworkConditions", on ? { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 } : { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await client.send("Emulation.setCPUThrottlingRate", { rate: on ? 4 : 1 });
  };
  const core: [string, string, string][] = [["student", "home", "/"], ["student", "attendance", "/academics"], ["student", "bus", "/transport"], ["student", "timetable", "/timetable"], ["student", "notices", "/notices"], ["student", "request", "/requests"],
    ["faculty", "home", "/"], ["faculty", "roll", `/attendance/take?session=${session}`], ["faculty", "marks", "/marks"], ["faculty", "leave", "/leave"], ["admin", "approvals", "/approvals/students"]];
  let who = "";
  for (const [role, name, path] of core) {
    if (who !== role) { await slow(false); await signIn(page, role); who = role; await slow(true); }
    const runs: { lcp: number; cls: number; tbt: number; kb: number }[] = [];
    let moved: string[] = [];
    for (let i = 0; i < 3; i++) {
      await client.send("Network.clearBrowserCache");
      await page.goto("about:blank");
      await page.goto(at(path, role), { waitUntil: "load" });
      await page.waitForTimeout(3000);
      runs.push(await page.evaluate(() => ({ ...(window as unknown as { nx: { lcp: number; cls: number; tbt: number } }).nx,
        kb: (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).reduce((n, r) => n + r.transferSize, (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming).transferSize) / 1024 })));
    }
    moved = await page.evaluate(() => (window as unknown as { nx: { moved: string[] } }).nx.moved);
    const middle = (key: keyof (typeof runs)[number]) => runs.map(r => r[key]).sort((a, b) => a - b)[1];
    console.log(`VITALS ${role} ${name} lcp=${Math.round(middle("lcp"))}ms cls=${middle("cls").toFixed(3)} tbt=${Math.round(middle("tbt"))}ms first-visit=${Math.round(middle("kb"))}KB`);
    if (middle("cls") > 0.03) console.log(`MOVED ${role} ${name} ${JSON.stringify(moved.slice(0, 6))}`);
  }
});

// From a press to the first picture that answers it, the figure behaviour is judged by (Interaction to Next Paint), with the browser's own event
// timing and real presses. The processor is slowed four times, as above; the line is not, because no answer to a press may wait for it. Good is 200 ms
// or less for three presses of four, and that is the limit here; 500 ms, where "poor" begins, is the limit for the slowest one.
test("a press is answered within 200 ms on a slow phone", async ({ page, context }) => {
  test.setTimeout(5 * 60_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    type Timed = PerformanceEntry & { interactionId?: number };
    const seen: { at: number; ms: number }[] = [], take = (list: PerformanceEntry[]) => { for (const e of list as Timed[]) if (e.interactionId) seen.push({ at: e.startTime, ms: e.duration }); };
    const watch = new PerformanceObserver(list => take(list.getEntries()));
    watch.observe({ type: "event", buffered: true, durationThreshold: 16 } as PerformanceObserverInit);
    (window as unknown as { nxPresses: (from: number) => number }).nxPresses = from => { take(watch.takeRecords()); return Math.max(0, ...seen.filter(e => e.at >= from).map(e => e.ms)); };
  });
  const client = await context.newCDPSession(page), slow = (rate: number) => client.send("Emulation.setCPUThrottlingRate", { rate });
  const times: { what: string; ms: number }[] = [];
  let where = "";
  /** One press. The browser reports nothing for an answer under 16 ms, so that counts as 16. */
  const press = async (what: string, act: () => Promise<unknown>) => {
    const from = await page.evaluate(() => performance.now());
    await act();
    // Two pictures later the browser has said how long the first one took.
    const ms = await page.evaluate(async from => {
      const w = window as unknown as { nxPresses: (from: number) => number };
      for (let i = 0; i < 2; i++) await new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)));
      for (let i = 0; i < 10 && !w.nxPresses(from); i++) await new Promise(done => setTimeout(done, 30));
      return w.nxPresses(from);
    }, from);
    times.push({ what: `${where} ${what}`, ms: Math.max(16, ms) });
    console.log(`PRESS ${where} ${what} ${ms ? `${Math.round(ms)}ms` : "under 16ms"}`);
  };
  const sheet = page.getByRole("dialog", { name: / menu$/ }), ask = page.getByRole("dialog").getByRole("textbox");
  const more: Record<string, () => Promise<void>> = {
    async "student timetable"() {
      for (const way of ["Next day", "Next day", "Previous day"]) {
        const now = page.url();
        await press("switch day", () => page.getByRole("link", { name: way, exact: true }).click());
        await expect(page).not.toHaveURL(now);
        await scriptsRun(page);
      }
    },
    async "student request"() {
      const form = await formOf(page, "input[name=operation][value=create-request]");
      await fillForm(form, `Fictional press ${tag}`);
      await press("send a form", () => form.locator("button:not([type=button])").last().click());
    },
    async "faculty roll"() {
      for (const n of [3, 9, 12]) await press("tick a student", () => page.getByRole("checkbox", { name: new RegExp(`^${n},`) }).click());
      await press("review the roll", () => page.getByRole("button", { name: "Review", exact: true }).click());
      await page.keyboard.press("Escape");
    },
  };
  const core: [string, string, string][] = [["student", "home", "/"], ["student", "attendance", "/academics"], ["student", "timetable", "/timetable"], ["student", "bus", "/transport"], ["student", "notices", "/notices"], ["student", "request", "/requests"],
    ["faculty", "home", "/"], ["faculty", "roll", `/attendance/take?session=${session}`], ["faculty", "marks", "/marks"], ["faculty", "leave", "/leave"], ["admin", "approvals", "/approvals/students"]];
  let who = "";
  for (const [role, name, path] of core) {
    if (who !== role) { await slow(1); await signIn(page, role); who = role; await slow(4); }
    where = `${role} ${name}`;
    await page.goto(at(path, role), { waitUntil: "load" });
    await scriptsRun(page);
    // An open roll sheet has the phone's bottom bar for itself.
    if (name !== "roll") {
      await press("open the menu", () => page.getByRole("button", { name: "More", exact: true }).click());
      await expect(sheet).toBeVisible();
      await press("close the menu", () => sheet.getByRole("button", { name: "Close", exact: true }).click());
      await expect(sheet).toBeHidden();
    }
    await press("open ask", () => page.getByRole("link", { name: "Ask or search", exact: true }).click());
    await expect(ask).toBeFocused();
    await press("type in ask", () => page.keyboard.press("b"));
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await more[where]?.();
  }
  await slow(1);
  const sorted = times.map(t => t.ms).sort((a, b) => a - b), p75 = sorted[Math.ceil(sorted.length * .75) - 1], slowest = times.reduce((a, b) => b.ms > a.ms ? b : a);
  console.log(`VITALS presses=${times.length} inp-p75=${Math.round(p75)}ms worst=${Math.round(slowest.ms)}ms (${slowest.what})`);
  expect(sorted.at(-1), "the browser did time the presses").toBeGreaterThan(16);
  expect(p75, "three presses of four").toBeLessThanOrEqual(200);
  expect(slowest.ms, slowest.what).toBeLessThanOrEqual(500);
});

// Last, because it changes the day: the class is saved.
test("picture after saving attendance", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "faculty");
  await page.goto(at(`/attendance/take?session=${session}`, "faculty"), { waitUntil: "load" });
  await page.getByRole("checkbox", { name: /^4,/ }).click();
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^Save/ }).click();
  await expect(page.getByRole("heading", { name: "Attendance saved" })).toBeVisible();
  await shot(page, "faculty-roll-saved-390-dark");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await shot(page, "faculty-roll-saved-390-light");
});
