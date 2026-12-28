// covers: ID-004, ID-014, AI-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { changeClass } from "../lib/academic-day";
import { ask } from "../lib/ask";
import { plusDays } from "../lib/ask/dates";
import { understand } from "../lib/ask/understand";
import { exams } from "../lib/exams";
import { studentFacts } from "../lib/student-facts";
import { db } from "../lib/db";
import type { Role, Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { classroom, type Classroom } from "./aura-attendance-support";

// Plain questions answered from the student's own records. ask-plain-questions.json holds 100 wordings the builder wrote before the readers and
// the word lists existed, split in half by a hash. Before: 12 and 17 of 50 opened or answered the right thing. The held-out half was run once
// after tuning on the other: 42 of 50 right, 49 with the right one among three, 2 sure and wrong. Those were then mended, so both halves only guard
// against getting worse now. The builder wrote them, not students, so real use will score lower.
type Phrase = { role: Role; words: string; accept: string[]; half: "tuning" | "held-out" };
const phrases = JSON.parse(readFileSync(new URL("ask-plain-questions.json", import.meta.url), "utf8")) as Phrase[];
const subjects = ["Control Systems", "Electrical Machines", "Signals and Systems"];
test("100 plain questions in new wordings", () => {
  assert.equal(phrases.length, 100);
  const missed: string[] = [], wrong: string[] = [];
  for (const p of phrases) { const u = understand(p.words, { role: p.role, today: "2026-12-28", subjects }), right = u.sure && p.accept.includes(u.choices[0].key); if (!right) (u.sure ? wrong : missed).push(`${p.role}: ${p.words}`); }
  assert.deepEqual([missed, wrong], [[], []]);
});

const i = f.institution, tag = randomUUID().slice(0, 6), ids = { holiday: randomUUID(), exam: randomUUID(), test: randomUUID(), fee: randomUUID(), loan: randomUUID(), book: randomUUID(), notice: randomUUID(), room: randomUUID() };
let room: Classroom, empty: Classroom, admin = "", today = "", next = "";
const q = (sql: string, params: unknown[] = []) => room.owner.query(sql, params);
const said = async (scope: Scope, words: string) => { const r = await ask(scope, words); return r.answer ? r.answer.summary : r.first ? `-> ${new URL(r.first.href, "http://x").pathname}` : `? ${r.lead}`; };
const student = (r: Classroom) => r.student;

before(async () => {
  room = await classroom([{ name: "Signals and Systems", present: 9, absent: 1, left: 5 }, { name: "Control Systems", present: 6, absent: 4, left: 5 }]);
  empty = await classroom([]);
  admin = (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  today = (await q("SELECT to_char(now() AT TIME ZONE timezone,'YYYY-MM-DD') AS d FROM institution WHERE id=$1", [i])).rows[0].d;
  // Tomorrow: one class as planned and one cancelled. A second room for the exam.
  next = await room.session(0, 1, "published", { at: 600, length: 50 });
  await room.session(1, 1, "cancelled", { at: 700, length: 50 });
  await q("INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,room_id,invigilator_id,kind,title,slot,state,source,created_by,published_at) SELECT $1,$2,$3,$4,$5,$6,'internal','IA-2',tstzrange(now()+interval '9 days',now()+interval '9 days 1 hour','[)'),'published','Fictional',$7,now()",
    [i, ids.exam, room.offerings[1], room.section, (await q("SELECT room_id FROM class_session WHERE id=$1", [next])).rows[0].room_id, room.teacher.account, admin]);
  await q("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,'IA-1',25,$4,$4,now())", [i, ids.test, room.offerings[1], room.teacher.account]);
  await q("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,absent,recorded_by) VALUES ($1,$2,$3,1,18,false,$4)", [i, ids.test, room.student.account, room.teacher.account]);
  await q("INSERT INTO fee_record (institution_id,id,student_id,code,label,amount_paise,due_on,state,recorded_by,decided_by,decided_at) VALUES ($1,$2,$3,$4,'Tuition fee',4500000,$5,'approved',$6,$7,now())",
    [i, ids.fee, room.student.account, `TF-${tag.toUpperCase()}`, plusDays(today, 4), admin, (await q("SELECT account_id FROM membership WHERE institution_id=$1 AND role='principal' LIMIT 1", [i])).rows[0].account_id]);
  await q("INSERT INTO library_item (institution_id,id,title,author,copies,created_by) VALUES ($1,$2,$3,'Fictional Author',1,$4)", [i, ids.book, `Circuits ${tag}`, admin]);
  await q("INSERT INTO custody_loan (institution_id,id,book_id,borrower_id,issued_by,due_on) VALUES ($1,$2,$3,$4,$5,$6)", [i, ids.loan, ids.book, room.student.account, admin, plusDays(today, 2)]);
  await q("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$4)", [i, room.teacher.account, room.student.account, admin]);
  await q("INSERT INTO service_request (institution_id,student_id,category,description,status) VALUES ($1,$2,'enrollment_letter','Bonafide letter','in_progress')", [i, room.student.account]).catch(() => q("INSERT INTO service_request (institution_id,student_id,category,description,status,handled_by) VALUES ($1,$2,'enrollment_letter','Bonafide letter','in_progress',$3)", [i, room.student.account, admin]));
  await q("INSERT INTO notice (institution_id,id,author_id,author_role,offering_id,title,body,published_at) VALUES ($1,$2,$3,'faculty',$4,$5,'Fictional.',now())", [i, ids.notice, room.teacher.account, room.offerings[0], `Bring a coat ${tag}`]);
});
after(async () => {
  try {
    for (const [table, id] of [["notice", ids.notice], ["custody_loan", ids.loan], ["library_item", ids.book], ["fee_record", ids.fee], ["exam_sitting", ids.exam], ["calendar_entry", ids.holiday]] as const) await q(`DELETE FROM ${table} WHERE institution_id=$1 AND id=$2`, [i, id]);
    await q("DELETE FROM internal_mark WHERE assessment_id=$1", [ids.test]); await q("DELETE FROM internal_assessment WHERE id=$1", [ids.test]);
    await q("DELETE FROM mentor_assignment WHERE student_id=$1", [room.student.account]); await q("DELETE FROM service_request WHERE student_id=$1", [room.student.account]);
    await empty.done(); await room.done();
  } finally { await db.end(); }
});

test("the twenty questions a rater types, each with the right value first or the right form", async () => {
  const me = student(room), day = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }), on = (n: number) => day.format(new Date(`${plusDays(today, n)}T12:00:00Z`));
  const sitting = (await exams(me)).find(e => e.id === ids.exam)!;
  const expected: [string, RegExp][] = [
    ["what is my next class", new RegExp(`^Signals and Systems, ${on(1)}.*AURA room`)],
    ["can i miss my next class", /Signals and Systems/],
    ["my attendance", /^15 of 20 classes across your subjects, 75\.0%\.$/],
    ["how many classes can i skip", /./],
    ["when is my bus", /not on a bus yet\. Choose your bus and stop/],
    ["where is my bus stop", /not on a bus yet\. Choose your bus and stop/],
    ["any new notices", new RegExp(`The newest is Bring a coat ${tag}`)],
    ["is tomorrow a holiday", new RegExp(`^No holiday is recorded for ${on(1)}\\. You have 1 class, the first at 10:00`, "i")],
    ["my marks", /^Latest: Control Systems, IA-1: 18 of 25\.$/],
    ["when is my next exam", /^Control Systems, /],
    ["where do i sit for the exam", new RegExp(`^Control Systems, .*: ${sitting.room}\\.$`)],
    ["i need a bonafide letter", /^-> \/requests$/],
    ["apply for leave", /^-> \/letters$/],
    ["how much fee is due", new RegExp(`^₹45,000 is not paid yet\\. Tuition fee is due ${on(4)}\\.$`)],
    ["what is due this week", new RegExp(`^Return Circuits ${tag} is first\\. Due ${on(2)}\\.$`)],
    ["who is my mentor", /^Fictional Person is your mentor\.$/],
    ["library books due", new RegExp(`Circuits ${tag} is due ${on(2)}`)],
    ["activity points", /^0 of 100 points approved\. 100 still needed\.$/],
    ["atendance", /^15 of 20 classes/],
    ["is my class cancelled today", /^No class is on your timetable today, so nothing is cancelled\.$/],
  ];
  for (const [words, right] of expected) assert.match(await said(me, words), right, words);
  const skip = await ask(me, "how many classes can i skip");
  assert.deepEqual(skip.answer!.items.map(x => x.title).sort(), ["Control Systems: 6 of 10, 60.0%", "Signals and Systems: 9 of 10, 90.0%"], "one line for each subject");
  assert.match(await said(me, "is my class cancelled tomorrow"), /^Yes\. Control Systems, .*: cancelled\.$/);
  assert.match(await said(me, "is signals class cancelled tomorrow"), /^No\. Your Signals and Systems class tomorrow is not cancelled or changed\.$/);
  assert.match(await said(me, "status of my request"), /^Bonafide or enrolment letter, sent .*: the office is working on it\.$/);
  assert.match(await said(me, "classes tomorrow"), /^1 class tomorrow\. The first is Signals and Systems, 10:00/);
  assert.match(await said(me, "marks in signals"), /^No marks are published for you in Signals and Systems yet\.$/);
});

test("the five facts on My academics are the ask box's own values, and an empty record says so", async () => {
  const facts = async (who: Scope) => Object.fromEntries((await studentFacts(who, "Asia/Kolkata")).map(x => [x.key, `${x.value} / ${x.detail}`]));
  const mine = await facts(student(room)), none = await facts(student(empty));
  assert.match(mine.fees, /^₹45,000 \/ Tuition fee, by /);
  assert.equal(mine.mark, "18 of 25 / Control Systems, IA-1");
  assert.match(mine.request, /^The office is working on it \/ Bonafide or enrolment letter, sent /);
  assert.deepEqual([none.bus, none.fees, none.deadline, none.mark, none.request], ["No stop chosen / Choose your bus and stop", "No fee record is kept here / Ask the college office", "Nothing to hand in / New work shows here", "None published yet / Your teachers publish these", "None sent / Ask the office for a letter or other help"]);
  assert.deepEqual([await studentFacts(room.teacher, "Asia/Kolkata"), (await facts({ ...student(room), institution: f.otherInstitution })).fees], [[], "No fee record is kept here / Ask the college office"], "not for a teacher, and nothing from another college");
});

test("a stop picked on a published route is named by the ask box and by My academics, as on the Transport page", async () => {
  const me = student(room), route = randomUUID(), stop = randomUUID();
  await q("INSERT INTO transport_route (institution_id,id,code,label,direction) VALUES ($1,$2,$3,$4,'inbound')", [i, route, `P${tag}`.toUpperCase(), `Hill line ${tag}`]);
  try {
    await q("INSERT INTO transport_route_revision (institution_id,route_id,revision,published_at) VALUES ($1,$2,1,now())", [i, route]);
    await q("INSERT INTO transport_stop (institution_id,route_id,id) VALUES ($1,$2,$3)", [i, route, stop]);
    await q("INSERT INTO transport_route_stop (institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min) VALUES ($1,$2,1,$3,1,'Fictional Square',12.3,76.6,5)", [i, route, stop]);
    await q("INSERT INTO transport_choice (institution_id,student_id,route_id,stop_id) VALUES ($1,$2,$3,$4)", [i, me.account, route, stop]);
    const bus = async () => (await studentFacts(me, "Asia/Kolkata")).find(x => x.key === "bus")!;
    assert.equal((await bus()).value, "No stop chosen", "not before the route is published");
    await q("UPDATE transport_route SET published_revision=1 WHERE id=$1", [route]);
    assert.deepEqual([(await bus()).value, (await bus()).detail], ["Fictional Square", `Hill line ${tag}`]);
    assert.match(await said(me, "where is my bus stop"), /^Your stop is Fictional Square, on Hill line /);
  } finally {
    await q("UPDATE transport_route SET published_revision=NULL WHERE id=$1", [route]);
    for (const [table, key] of [["transport_choice", "route_id"], ["transport_route_stop", "route_id"], ["transport_stop", "route_id"], ["transport_route_revision", "route_id"], ["transport_route", "id"]]) await q(`DELETE FROM ${table} WHERE ${key}=$1`, [route]);
  }
});

test("a holiday is named, and a class on it is not promised", async () => {
  await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) VALUES ($1,$2,$3,'holiday',$4,$4,$5)", [i, ids.holiday, `Fictional Fair ${tag}`, plusDays(today, 1), admin]);
  assert.match(await said(student(room), "is tomorrow a holiday"), new RegExp(`^Yes\\. .* is a holiday: Fictional Fair ${tag}\\.$`));
  assert.match(await said(student(room), "next holiday"), new RegExp(`^Fictional Fair ${tag}, `));
  assert.match(await said(student(room), "my classes tomorrow"), /^No classes tomorrow: it is a holiday/);
  assert.match(await said(student(room), "is my class cancelled tomorrow"), /is a holiday: Fictional Fair/);
  // Nor can a class be moved onto it: students would be told of a class that their home and the calendar call a holiday.
  const office: Scope = { institution: i, account: admin, role: "admin" }, planned = await room.session(0, 2, "published", { at: 900, length: 50 }), day = plusDays(today, 1);
  await assert.rejects(changeClass(office, { operation: "move", session: planned, revision: 0, reason: "Fictional", start: `${day}T15:00`, end: `${day}T15:50` }), /holiday or after the term ends/);
  await q("DELETE FROM calendar_entry WHERE id=$1", [ids.holiday]);
});

test("the subject, the test, the day and the month that were said are the ones answered", async () => {
  const me = student(room);
  const [control, signals] = [room.offerings[1], room.offerings[0]];
  assert.match(await said(me, "next signals class"), /^Signals and Systems, /);
  const soon = (await q("SELECT count(*)::int AS n FROM class_session WHERE offering_id=$1 AND state='published' AND lower(slot)>now() AND lower(slot)<now()+interval '6 days'", [control])).rows[0].n;
  assert.equal(soon, 0, `${signals} comes first, and Control Systems has no class this week`);
  for (const words of ["next control class", "when is next control systems class", "where is my control systems class"]) assert.equal(await said(me, words), "No Control Systems class is on your timetable in the next 7 days.", words);
  assert.equal(await said(me, "next lab"), "No lab class is on your timetable in the next 7 days.");
  assert.match(await said(me, "attendance in control systems"), /^Control Systems: 6 of 10 classes, 60\.0%\.$/);
  assert.match(await said(me, "marks in ia 1"), /^Latest: Control Systems, IA-1: 18 of 25\.$/);
  assert.equal(await said(me, "my ia 3 marks"), "No internal marks are published in test 3 for you yet.");
  // Tomorrow's cancelled class is no answer about yesterday or next week.
  for (const words of ["was my class cancelled yesterday", "next week classes cancelled", "what was due yesterday", "was yesterday a holiday", "classes from monday to friday"]) assert.equal((await ask(me, words)).answer, null, words);
  assert.deepEqual([(await ask(me, "my attendance yesterday")).answer!.title, (await ask(me, "my attendance yesterday")).answer!.link.label], ["Your attendance yesterday", "Open that day"], "how each class of that day is marked, not the figure of the semester");
  const month = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 9)).toISOString().slice(0, 10), at = randomUUID();
  await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) VALUES ($1,$2,$3,'holiday',$4,$4,$5)", [i, at, `Fictional Mela ${tag}`, month, admin]);
  try {
    const r = await ask(me, "holidays next month");
    assert.equal(r.answer!.title, "Holidays next month");
    assert.ok(r.answer!.items.some(x => x.title === `Fictional Mela ${tag}`));
    assert.ok(!(await ask(me, "holidays this month")).answer!.items.some(x => x.title === `Fictional Mela ${tag}`));
  } finally { await q("DELETE FROM calendar_entry WHERE id=$1", [at]); }
});

test("an empty record is said to be empty, never guessed", async () => {
  const me = student(empty);
  for (const [words, honest] of [["my marks", /No marks are published for you yet/], ["how much fee is due", /No fee record is kept here for you/], ["who is my mentor", /No mentor is recorded for you here/], ["where do i sit for the exam", /No exam is published for you yet/],
    ["what is due this week", /^Nothing is due in the next 7 days\.$/], ["what is my next class", /No class is published for you yet/], ["library books due", /nothing from the library/], ["my attendance", /no attendance to show/], ["status of my request", /have not sent the office a request/],
    ["is my class cancelled today", /^No class is on your timetable today/]] as const) assert.match(await said(me, words), honest, words);
});

test("a teacher: tomorrow's classes, marks not entered, and the roll sheet of the class that was named", async () => {
  const me = room.teacher;
  assert.match(await said(me, "my classes tomorrow"), /^1 class tomorrow\. The first is Signals and Systems, AURA \w+, 10:00/);
  await q("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by) VALUES ($1,gen_random_uuid(),$2,'IA-9',25,$3)", [i, room.offerings[0], me.account]);
  assert.match(await said(me, "marks not entered"), /^1 test with marks to enter\. IA-9, Signals and Systems, AURA \w+: 1 of 1 student not entered\.$/);
  await q("DELETE FROM internal_assessment WHERE offering_id=$1 AND name='IA-9'", [room.offerings[0]]);

  await q("UPDATE section SET name=$2 WHERE id=$1", [room.section, `${tag} EEE A`]);
  const take = async (words: string) => { const r = await ask(me, words); return { href: new URL(r.first!.href, "http://x"), item: r.first! }; };
  assert.equal((await take("take attendance eee a")).href.pathname, "/attendance", "nothing waits yet");
  const now = new Date(), waiting = await room.session(0, 0, "published", { start: new Date(now.getTime() - 20 * 60_000), length: 50 });
  const one = await take("take attendance eee a");
  assert.deepEqual([one.href.pathname, one.href.searchParams.get("session"), one.href.searchParams.get("institution"), one.href.searchParams.get("role")], ["/attendance/take", waiting, i, "faculty"]);
  assert.match(one.item.known[0], /^Signals and Systems, \w+ EEE A$/);
  assert.equal((await take("mark attendance for section a")).href.searchParams.get("session"), waiting);
  const other = await take("take attendance eee b");
  assert.deepEqual([other.href.pathname, other.item.detail], ["/attendance", "No class of EEE B is waiting for attendance. See all your classes"], "another class is never opened instead");
  // Two finished classes of the same section: the teacher chooses.
  await q("UPDATE class_session SET slot=tstzrange(now()-interval '3 hours',now()-interval '130 minutes','[)') WHERE id=$1", [waiting]);
  await room.session(1, 0, "published", { start: new Date(now.getTime() - 120 * 60_000), length: 50 });
  const both = await take("take attendance eee a");
  assert.deepEqual([both.href.pathname, both.href.searchParams.get("session"), both.item.known], ["/attendance/take", null, ["2 classes wait. Choose one"]]);
});

test("the office: who waits to join and which requests wait; nobody else is told", async () => {
  const office: Scope = { institution: i, account: admin, role: "admin" };
  const waiting = (await q("SELECT (SELECT count(*) FROM signup_request WHERE institution_id=$1 AND state='pending')::int AS students,(SELECT count(*) FROM service_request WHERE institution_id=$1 AND status IN ('submitted','in_progress'))::int AS requests", [i])).rows[0];
  const join = await said(office, "who is waiting to join");
  assert.match(join, waiting.students ? new RegExp(`${waiting.students} student`) : /Nobody is waiting|staff/);
  assert.match(await said(office, "requests waiting"), new RegExp(`^${waiting.requests} requests? waiting\\.`));
  for (const words of ["requests waiting", "who is waiting to join"]) assert.equal((await ask(student(room), words)).answer?.title === "Requests waiting", false);
  assert.equal(await said({ ...office, institution: f.otherInstitution }, "requests waiting"), "? ", "another college");
});
