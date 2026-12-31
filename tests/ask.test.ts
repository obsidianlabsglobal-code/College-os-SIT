// covers: ID-004, ID-014, AI-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { ask } from "../lib/ask";
import { readDates } from "../lib/ask/dates";
import { kannadaLatin, kannadaScript } from "../lib/ask/kannada-words";
import { answers, forms, pages } from "../lib/ask/places";
import { fillParams, leaveKind, prefill } from "../lib/ask/prefill";
import { understand, type Choice } from "../lib/ask/understand";
import { read } from "../lib/ask/words";
import { db } from "../lib/db";
import type { Role, Scope } from "../lib/scope";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import { classroom, type Classroom } from "./aura-attendance-support";

// How well the ask box understands 400 wordings, and that it never shows or opens what a person may not have. No model is involved.
// ask-phrases.json was written in four batches. "tuning" and "held-out" were split by a hash before the reader existed; "later" (new wordings)
// and "hard" (wordings that should mostly not be answered) were written after the first held-out run. `firstRun` is what each batch scored the
// first time the reader met it: [right thing first, right thing among the three or rightly unsure, sure and wrong]. All four were written by the
// builder, not by students, so real use will score lower. "Sure and wrong" is the figure that matters: the box then opens the wrong thing.
type Phrase = { role: Role; words: string; accept: string[]; fill?: Record<string, string>; half: "tuning" | "held-out" | "later" | "hard" };
const phrases = JSON.parse(readFileSync(new URL("ask-phrases.json", import.meta.url), "utf8")) as Phrase[];
const firstRun = { tuning: "137 of 139, 138, 2", "held-out": "146 of 149, 149, 1", later: "50 of 65, 62, 0", hard: "41 of 47, 45, 3" };
const floor = { tuning: [139, 139], "held-out": [148, 149], later: [60, 65], hard: [42, 47] } as const;
const monday = "2026-12-28", subjects = ["Control Systems", "Electrical Machines", "Signals and Systems"];
const say = (words: string, role: Role = "student") => understand(words, { role, today: monday, subjects });
const details = (words: string, role: Role = "student") => say(words, role).choices[0]?.details;

for (const half of ["tuning", "held-out", "later", "hard"] as const) test(`what people type is understood or asked back: ${half}`, () => {
  const set = phrases.filter(p => p.half === half), wrong: string[] = [], missed: string[] = [];
  let first = 0, three = 0;
  for (const p of set) {
    const u = say(p.words, p.role), keys = u.choices.map(c => c.key), none = p.accept.includes("unsure"), right = p.accept.includes(keys[0]);
    if (u.sure && !right) wrong.push(`${p.role}: ${p.words} -> ${keys[0]}`);
    const isFirst = right || !u.sure && p.accept[0] === "unsure";
    if (isFirst) first++; else missed.push(`${p.role}: ${p.words} -> ${keys.join(" ")}`);
    if (isFirst || keys.some(k => p.accept.includes(k)) || !u.sure && none) three++;
    if (p.fill && right) for (const [key, value] of Object.entries(p.fill)) assert.equal(String({ ...u.choices[0].details, half: u.choices[0].details.half ? 1 : 0 }[key as "from"]), value, `${p.words}: ${key}`);
  }
  console.log(`${half}: ${first} of ${set.length} first, ${three} in the top three or rightly unsure, ${wrong.length} sure and wrong (first run ${firstRun[half]})${missed.length ? `\n${missed.join("\n")}` : ""}`);
  assert.deepEqual(wrong, [], "never sure and wrong on these");
  assert.ok(first >= floor[half][0] && three >= floor[half][1], "no batch gets worse");
});

test("every wording is kept and none is there twice", () => {
  assert.equal(phrases.length, 400);
  assert.equal(new Set(phrases.map(p => `${p.role}|${p.words}`)).size, 400);
});

test("a role is only ever offered its own pages, forms and answers, whatever it asks", () => {
  const roles: Role[] = ["student", "faculty", "hod", "admin", "principal", "transport", "driver"], places = [...pages, ...forms, ...answers];
  for (const role of roles) for (const p of phrases) for (const c of say(p.words, role).choices)
    assert.ok(places.some(x => x.key === c.key && x.path === c.path && x.roles.includes(role)) || c.key === "answer:miss" && role === "student", `${role} was offered ${c.key} for "${p.words}"`);
  // Page and form names used directly: a student never reaches the office's pages by naming them.
  for (const words of ["audit log", "college setup", "approve students", "staff approvals", "take attendance", "add notice for eee b", "budget", "who is absent today"]) assert.equal(say(words).sure, false, words);
  assert.ok(!say("fee structure").choices.some(c => c.key === "page:/fees"), "the fees preview only shows for a preview user");
  assert.equal(understand("my fees", { role: "student", today: monday, fees: true }).choices[0].key, "page:/fees");
});

test("the pages offered to each role are the pages in that role's menu", t => {
  // The menu's own code decides; when the shell is rewritten so this can't read it, the comparison is skipped and says so.
  const shell = readFileSync(new URL("../app/chrome.tsx", import.meta.url), "utf8"), from = shell.indexOf("const destinations: Destination[]"), to = shell.indexOf("const plan = current ?");
  if (from < 0 || to < from) return t.skip("the menu is built another way now: compare lib/ask/places.ts by hand");
  const menu = new Function("current", "user", "transportBuilt", "feesPreviewAvailable", `${stripTypeScriptTypes(shell.slice(from, to))};return shown`) as (c: { role: Role }, u: object, b: boolean, p: () => boolean) => string[];
  const beyond = new Set(["/eligibility", "/attendance-exceptions", "/assignments"]);  // reached from a page, not the menu; their own page guards name the same roles
  for (const role of ["student", "faculty", "hod", "admin", "principal", "transport", "driver"] as const) {
    const shown = new Set(menu({ role }, {}, true, () => false)), offered = new Set(pages.filter(p => p.roles.includes(role)).map(p => p.path.split("#")[0]));
    assert.deepEqual([...offered].filter(p => !shown.has(p) && !beyond.has(p)), [], `${role}: offered but not in the menu`);
    if (role !== "transport" && role !== "driver") assert.deepEqual([...shown].filter(p => !offered.has(p) && !["/search", "/aura/agents", "/"].includes(p)), [], `${role}: in the menu but can't be asked for`);
  }
});

test("words that undo, refuse or say no never open anything by themselves", () => {
  for (const [words, role] of [["cancel my leave", "student"], ["dont apply leave", "student"], ["delete notice", "faculty"], ["reject all students", "faculty"], ["remove ragging complaint", "student"], ["delete my account", "student"], ["delete route", "transport"],
    ["cancel the casual leave letter i want to apply", "faculty"]] as const)
    assert.equal(say(words, role).sure, false, words);
  assert.equal(say("projector not working in 217", "faculty").sure, true, "\"not working\" is a repair, not a no");
});

test("dates: coming days, ranges and lengths; anything unclear is left to the person", () => {
  const said = (words: string) => readDates(read(words), monday).said;
  const span = (words: string) => { const s = said(words); return [s.from, s.to]; };
  assert.deepEqual(span("friday"), ["2027-01-01", "2027-01-01"]);
  assert.deepEqual(span("next monday"), ["2027-01-04", "2027-01-04"], "today is Monday, so next Monday is a week away");
  assert.deepEqual(span("30 dec to 2 jan"), ["2026-12-30", "2027-01-02"]);
  assert.deepEqual(span("from 20 to 22 jan"), ["2027-01-20", "2027-01-22"]);
  assert.deepEqual(span("5th to 7th jan"), ["2027-01-05", "2027-01-07"]);
  assert.deepEqual(span("30th"), ["2026-12-30", "2026-12-30"]);
  assert.deepEqual(span("5th"), ["2027-01-05", "2027-01-05"], "the 5th of this month has gone by");
  assert.deepEqual(span("tomorrow for 3 days"), ["2026-12-29", "2026-12-31"]);
  assert.deepEqual(span("15/01"), ["2027-01-15", "2027-01-15"]);
  assert.deepEqual(span("nadiddu"), ["2026-12-30", "2026-12-30"]);
  for (const words of ["friday and monday", "31/02", "next week", "for 2 weeks", "30 feb"]) assert.deepEqual(span(words), [null, null], words);
  assert.deepEqual([said("tomorrow 2 pm").time, said("tomorrow at 10").time, said("at 2").time, said("9:30 am").time], ["14:00", "10:00", "14:00", "09:30"]);
});

test("the details that were said are carried, and nothing that was not", () => {
  assert.deepEqual(details("apply casual leave friday", "faculty"), { from: "2027-01-01", to: "2027-01-01", kind: "casual" });
  assert.deepEqual(details("add notice for eee b tomorrow holiday", "faculty"), { section: "eee b", title: "Holiday", date: "2026-12-29" });
  assert.deepEqual(details("report broken fan in room 217"), { room: "217", title: "Broken fan in room 217" });
  assert.deepEqual(details("reserve seminar hall 10 jan 2pm for 120 students", "faculty"), { date: "2027-01-10", time: "14:00", people: 120 });
  assert.equal(details("who is absent today", "faculty").section, undefined);
  assert.deepEqual([say("who was absent yesterday", "faculty").choices[0].key, details("who was absent yesterday", "faculty").date], ["answer:absent_today", "2026-12-27"], "yesterday is answered with yesterday"); assert.equal(say("who was absent tomorrow", "faculty").sure, false);
  assert.deepEqual(details("sick leave tomorrow because of fever", "faculty"), { from: "2026-12-29", to: "2026-12-29" }, "an illness is never carried into an address");
});

test("spelling slips are read, but a short word is only guessed at and an ordinary word is left alone", () => {
  assert.equal(say("attendence").choices[0].key, "answer:attendance");
  assert.equal(say("tiemtable").choices[0].key, "page:/timetable");
  for (const words of ["match the following", "bust", "how to get 80% in math"]) assert.equal(say(words).choices[0]?.key === "page:/sports" && say(words).sure, false, words);
});

test("Kannada words stand in one file for a Kannada reader, and each is understood as listed", () => {
  assert.match(readFileSync(new URL("../lib/ask/kannada-words.ts", import.meta.url), "utf8"), /^\/\/ Needs a Kannada reader\./);
  for (const list of [kannadaLatin, kannadaScript]) for (const [meaning, words] of Object.entries(list)) for (const word of words.split(" ")) {
    const got = read(word.replaceAll("_", " ")).map(x => x.meaning);
    assert.ok(got.includes(meaning), `${word} should mean ${meaning}, got ${got.join()}`);
  }
});

test("a form takes only its own well-formed details from an address", () => {
  const address = (form: Parameters<typeof fillParams>[0], values: Parameters<typeof fillParams>[1]) => Object.fromEntries(fillParams(form, values));
  const good = prefill(address("leave", { from: "2027-01-01", to: "2027-01-02", half: true, kind: "casual" }), "leave");
  assert.deepEqual([good.asked, good.from, good.to, good.half, good.kind], [true, "2027-01-01", "2027-01-02", true, "casual"]);
  assert.equal(prefill(address("leave", { from: "2027-01-01" }), "book").asked, false, "another form's details are ignored");
  const bad = prefill({ fill: "book", f_from: "2027-02-31", f_date: "tomorrow", f_time: "25:99", f_people: "-4", f_minutes: "9999", f_title: "a\u202Eb\u0000\n<b>", f_purpose: "x".repeat(900) }, "book");
  assert.deepEqual([bad.from, bad.date, bad.time, bad.people, bad.minutes, bad.title, bad.purpose?.length], [undefined, undefined, undefined, undefined, undefined, "a b <b>", 200]);
  assert.equal(prefill({ fill: "leave", f_from: "2027-01-05", f_to: "2027-01-01" }, "leave").to, undefined, "a last day before the first is dropped");
  assert.equal(prefill({ fill: ["leave", "leave"], f_from: ["2027-01-05"] }, "leave").asked, false);
  assert.equal(leaveKind("casual", ["Casual leave", "On duty"]), "Casual leave");
  assert.equal(leaveKind("casual", ["Casual (full)", "Casual (half)"]), undefined, "two kinds fit, so the person chooses");
  assert.equal(leaveKind("Other", ["Other"]), undefined, "only known words choose a kind");
});

// ---- With the database ----

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), as = new Map<string, Scope>(), i = f.institution;
const tag = randomUUID().slice(0, 6), rooms = { one: randomUUID(), twin: randomUUID(), other: randomUUID() }, section = randomUUID(), offering = randomUUID(), book = randomUUID(), notice = randomUUID();
let room: Classroom;
before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  room = await classroom([{ name: "Signals and Systems", present: 8, absent: 2, left: 5 }, { name: "Control Systems", present: 5, absent: 5, left: 5 }]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,'Room 7717','room','Fictional block',60),($1,$3,'Lab 7717','room','Fictional block',60),($1,$4,'Room 7718','room','Fictional block',60)", [i, rooms.one, rooms.twin, rooms.other]);
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,'FIC EEE F')", [i, section]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, f.course, section, f.term]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, offering, as.get("faculty")!.account]);
  await owner.query("INSERT INTO notice (institution_id,id,author_id,author_role,offering_id,title,body,published_at) VALUES ($1,$2,$3,'faculty',$4,$5,'Fictional.',now())", [i, notice, as.get("faculty")!.account, f.offering, `Zebra visit ${tag}`]);
  await owner.query("INSERT INTO library_item (institution_id,id,title,author,copies,created_by) VALUES ($1,$2,$3,'Fictional Author',2,$4)", [i, book, `Fictional Circuits ${tag}`, as.get("admin")!.account]);
  await owner.query("INSERT INTO custody_loan (institution_id,id,book_id,borrower_id,issued_by,due_on) VALUES ($1,gen_random_uuid(),$2,$3,$4,(now() AT TIME ZONE 'Asia/Kolkata')::date+3)", [i, book, as.get("student")!.account, as.get("admin")!.account]);
});
after(async () => {
  try {
    await owner.query("DELETE FROM custody_loan WHERE institution_id=$1 AND book_id=$2", [i, book]);
    await owner.query("DELETE FROM library_item WHERE institution_id=$1 AND id=$2", [i, book]);
    await owner.query("DELETE FROM notice WHERE institution_id=$1 AND id=$2", [i, notice]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, offering]);
    await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [i, section]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, Object.values(rooms)]);
    await room?.done();
  } finally { await Promise.all([db.end(), owner.end()]); }
});

test("an ask opens the right form with its details, in this person's own workspace", async () => {
  const leave = await ask(as.get("student")!, "apply leave friday"), url = new URL(leave.first!.href, "http://x");
  assert.equal(leave.sure, true);
  assert.equal(url.pathname, "/letters");
  assert.deepEqual([url.searchParams.get("institution"), url.searchParams.get("role")], [i, "student"]);
  const filled = prefill(Object.fromEntries(url.searchParams), "letter");
  assert.equal(new Date(`${filled.from}T00:00:00Z`).getUTCDay(), 5);
  assert.equal(filled.from, filled.to);

  const target = new URL((await ask(as.get("faculty")!, "add notice for eee f tomorrow holiday")).first!.href, "http://x");
  assert.equal(target.pathname, "/notices");
  assert.equal(target.searchParams.get("f_audience"), `offering:${offering}`, "the one class of theirs with that name");
  assert.match(target.searchParams.get("f_title")!, /^Holiday on /);
  const unknown = await ask(as.get("faculty")!, "add notice for eee c");
  assert.equal(new URL(unknown.first!.href, "http://x").searchParams.get("f_audience"), null, "a class they don't teach is never chosen for them");
  assert.ok(unknown.first!.known.some(k => /choose it on the form/.test(k)));

  const booking = new URL((await ask(as.get("faculty")!, "book room 7718 tomorrow 10 am")).first!.href, "http://x");
  assert.deepEqual([booking.searchParams.get("room"), booking.searchParams.get("f_time")], [rooms.other, "10:00"]);
  assert.equal(new URL((await ask(as.get("faculty")!, "book 7717 lab tomorrow")).first?.href ?? "http://x/", "http://x").searchParams.get("room"), null, "two rooms fit, so neither is chosen");
});

test("what a person writes about a grievance, safety or ragging, and why they want leave, stays out of the address", async () => {
  for (const words of ["complaint against teacher harassment", "someone got hurt in lab bleeding", "seniors are ragging me hostel", "sick leave tomorrow because of fever"]) {
    const result = await ask(as.get("student")!, words);
    for (const item of [...result.do, ...result.pages]) assert.doesNotMatch(item.href, /harass|bleed|hurt|hostel|fever|sick|medical/i, `${words}: ${item.href}`);
  }
});

test("answers come from the same records as the page they link to", async () => {
  const mine = await ask(room.student, "how much attendance do i have");
  assert.equal(mine.answer!.summary, "13 of 20 classes across your subjects, 65.0%.");
  assert.deepEqual(mine.answer!.items.map(x => x.title), ["Control Systems", "Signals and Systems"], "lowest first");
  assert.equal((await ask(room.student, "attendance in control")).answer!.summary, "Control Systems: 5 of 10 classes, 50.0%.");
  const miss = await ask(room.student, "can i miss 2 control classes");
  assert.match(miss.answer!.summary, /5 of 12/);
  assert.match((await ask(room.student, "i am out of station for ten days. can i miss control class")).answer!.summary, /not sure which classes you mean/);
  const breakfast = await ask(room.student, "can i skip breakfast in hostel");
  assert.equal(breakfast.answer, null, "missing something that is not a subject is not an attendance question");
  const due = await ask(as.get("student")!, "library book due");
  assert.match(due.answer!.summary, new RegExp(`Fictional Circuits ${tag} is due`));
  assert.match((await ask(as.get("student")!, "where is my bus")).answer!.summary, /not on a bus yet/);
});

test("a teacher sees who was absent in the classes they marked today, and only those", async () => {
  const at = Math.max(0, new Date(Date.now() + 330 * 60_000).getUTCHours() * 60 - 60);
  await room.session(0, 0, "conducted", { at, mark: "absent" });
  const mine = await ask(room.teacher, "who is absent today");
  assert.match(mine.answer!.summary, /^1 absence in 1 class today\.$/);
  assert.match(mine.answer!.items[0].detail, /Fictional Person/);
  const other = await ask(as.get("faculty")!, "who is absent today");
  assert.doesNotMatch(JSON.stringify(other), new RegExp(room.tag), "another teacher's class is not shown");
  assert.match((await ask(room.teacher, "show absent students in eee a today")).answer!.summary, /No attendance is recorded in a class you teach in EEE A/);
  assert.equal((await ask(room.student, "who is absent today")).answer, null);
});

test("records are found by name, and only the ones this person could open", async () => {
  const mine = await ask(as.get("student")!, `show zebra visit ${tag}`);
  assert.deepEqual(mine.records.map(r => [r.kind, r.title]), [["Notice", `Zebra visit ${tag}`]]);
  assert.match(mine.records[0].href, /^\/notices\?institution=.*#notice-/);
  assert.deepEqual((await ask(as.get("outsider")!, `zebra visit ${tag}`)).records, [], "another class");
  assert.deepEqual((await ask(as.get("tenant")!, `zebra visit ${tag}`)).records, [], "another college");
});

test("wrong role, wrong college, or no longer a member: nothing at all", async () => {
  const empty = (r: Awaited<ReturnType<typeof ask>>) => assert.deepEqual([r.answer, r.first, r.do, r.pages, r.records, r.lead], [null, null, [], [], [], ""]);
  empty(await ask({ ...as.get("student")!, role: "admin" }, "audit log"));
  empty(await ask({ ...as.get("student")!, institution: f.otherInstitution }, "my attendance"));
  empty(await ask({ ...as.get("tenant")!, institution: i }, "my attendance"));
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, room.student.account]);
  try { empty(await ask(room.student, "how much attendance do i have")); }
  finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [i, room.student.account]); }
  await assert.rejects(() => ask(as.get("student")!, "x"), { name: "ZodError" });
  await assert.rejects(() => ask(as.get("student")!, "x".repeat(201)), { name: "ZodError" });
});

test("an ask stores nothing and changes nothing", async () => {
  const count = async () => (await owner.query(`SELECT (SELECT count(*) FROM audit_event WHERE institution_id=$1)||'/'||(SELECT count(*) FROM search_recent WHERE institution_id=$1)||'/'||(SELECT count(*) FROM aura_request WHERE institution_id=$1)||'/'||
    (SELECT count(*) FROM staff_leave WHERE institution_id=$1)||'/'||(SELECT count(*) FROM notice WHERE institution_id=$1)||'/'||(SELECT count(*) FROM case_record WHERE institution_id=$1) AS n`, [i])).rows[0].n;
  const before = await count();
  for (const words of ["apply casual leave friday", "add notice for eee f tomorrow holiday", "report broken fan in room 217", "book room 7718 tomorrow"]) await ask(as.get("faculty")!, words);
  await ask(as.get("student")!, "my attendance");
  assert.equal(await count(), before);
});
export type { Choice };
