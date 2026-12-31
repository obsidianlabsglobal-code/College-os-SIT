// covers: FC-020, DH-011 — students' feedback on a course: anonymous for real, off until a head opens a round, shown only after it closes and from 8 answers
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { notifications } from "../lib/automation";
import { answerFeedback, cancelRound, courseFeedbackYear, feedbackForm, feedbackOverview, feedbackResult, feedbackRounds, MIN_ANSWERS, myFeedback, openRound, PRIVACY_LINE, questions, replyToClass, roundChoices, takeBackFeedback } from "../lib/course-feedback";
import { teachingYear } from "../lib/teaching-year";
import { copyPage, dataCopy } from "../lib/data-copy";
import { db } from "../lib/db";
import { routeDatabase } from "../lib/db";
import type { Scope } from "../lib/scope";
import { keptRecords } from "../lib/your-data";
import { fixtures as f } from "../scripts/fixtures";
import { tablesWith } from "./support/person-left";

const i = f.institution, tag = randomUUID().slice(0, 8), owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const q = async <R = Record<string, unknown>>(text: string, values: unknown[] = []) => (await owner.query(text, values)).rows as R[];
const n = async (text: string, values: unknown[] = []) => Number((await q<{ n: string }>(text, values))[0].n);
const person = (name: string, role: Scope["role"], institution: string = i): Scope => ({ institution, account: `fb-${name}-${tag}`, role });
const students = Array.from({ length: 10 }, (_, k) => person(`student${k}`, "student")), [asha] = students;
const teacher = person("teacher", "faculty"), other = person("other", "faculty"), late = person("late", "faculty"), hod = person("hod", "hod"), hod2 = person("hod2", "hod"), admin = person("admin", "admin"), principal = person("principal", "principal"),
  outside = person("outside", "student"), rival = person("rival", "hod", f.otherInstitution), rivalStudent = person("rivals", "student", f.otherInstitution);
const everyone = [...students, teacher, other, late, hod, hod2, admin, principal, outside, rival, rivalStudent];
const section = randomUUID(), circuits = randomUUID(), maths = randomUUID(), physics = randomUUID(), course = { circuits: randomUUID(), maths: randomUUID(), physics: randomUUID() };
const good = [1, 3, 2, 2, 1], poor = [5, 4, 1, 5, 4];
let today = "";
const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
const open = (offerings: string[], who = hod, opens = day(0), closes = day(4)) => openRound(who, { courses: offerings, opens, closes });
/** The course of the newest round of an offering. */
const running = async (offering: string) => (await q<{ id: string; round_id: string }>("SELECT id,round_id FROM course_feedback_course WHERE offering_id=$1 AND answers IS NULL AND NOT cancelled", [offering]))[0];
const give = (who: Scope, id: string, answers = good, words = "") => answerFeedback(who, { course: id, answers, words });
/** The last day passes. */
const pass = (round: string, days = 5) => q("UPDATE course_feedback_round SET opens_on=opens_on-$2::int,closes_on=closes_on-$2::int WHERE id=$1", [round, days]);

const clean = async () => {
  for (const table of ["answer", "tally", "line", "teacher"]) await q(`DELETE FROM course_feedback_${table} WHERE course_id IN (SELECT id FROM course_feedback_course WHERE offering_id=ANY($1))`, [[circuits, maths, physics]]);
  const rounds = (await q<{ id: string }>("DELETE FROM course_feedback_course WHERE offering_id=ANY($1) RETURNING round_id AS id", [[circuits, maths, physics]])).map(r => r.id);
  await q("DELETE FROM notification WHERE entity_id=ANY($1)", [rounds]);
  await q("DELETE FROM course_feedback_round WHERE id=ANY($1)", [rounds]);
};
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  today = (await q<{ d: string }>("SELECT to_char((clock_timestamp() AT TIME ZONE timezone)::date,'YYYY-MM-DD') AS d FROM institution WHERE id=$1", [i]))[0].d;
  await q(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT a,initcap(split_part(a,'-',2))||' Fictional',a||'@nexus.example.invalid',true FROM unnest($1::text[]) a`, [everyone.map(p => p.account)]);
  for (const p of everyone) await q("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)", [p.institution, p.account, p.role, p.role !== "hod" ? null : p === hod2 ? f.otherDepartment : f.department]);
  await q("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `Feedback A ${tag}`]);
  for (const [key, offering] of [["circuits", circuits], ["maths", maths], ["physics", physics]] as const) {
    await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, course[key], key === "physics" ? f.otherDepartment : f.department, `Made-up ${key} ${tag}`]);
    await q("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, course[key], section, f.term]);
    await q("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,a,'student' FROM unnest($3::text[]) a", [i, offering, students.map(s => s.account)]);
    await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, offering, key === "maths" ? other.account : teacher.account]);
  }
  await q("INSERT INTO person_detail (institution_id,account_id,usn) VALUES ($1,$2,$3)", [i, asha.account, `4ZZ26EE${tag.slice(0, 3).toUpperCase()}`]);
});
after(async () => {
  const people = everyone.map(p => p.account);
  try {
    await clean();
    for (const table of ["account_preference", "roster", "person_detail", "membership"]) await q(`DELETE FROM ${table} WHERE account_id=ANY($1)`, [people]);
    await q("DELETE FROM notification WHERE recipient_id=ANY($1)", [people]);
    await q("DELETE FROM audit_event WHERE actor_id=ANY($1) OR subject_id=ANY($1)", [people]);
    await q("DELETE FROM offering WHERE id=ANY($1)", [[circuits, maths, physics]]); await q("DELETE FROM course WHERE id=ANY($1)", [Object.values(course)]); await q("DELETE FROM section WHERE id=$1", [section]);
    await q('DELETE FROM "user" WHERE id=ANY($1)', [people]);
  } finally { await Promise.all([db.end(), owner.end(), worker.end()]); }
});

test("nothing is asked and nothing is shown until a head of the department opens a round", async () => {
  assert.deepEqual(await myFeedback(asha), { courses: [], changes: [] });
  assert.deepEqual(await feedbackOverview(teacher), { open: [], closed: [] });
  for (const who of [asha, teacher, admin, principal]) await assert.rejects(() => open([circuits], who), /Only a department head/, who.role);
  for (const [who, offering] of [[hod2, circuits], [hod, physics], [rival, circuits], [{ ...hod, account: teacher.account }, circuits], [{ ...hod, institution: f.otherInstitution }, circuits]] as const) await assert.rejects(() => open([offering], who), /out of date/);
  await assert.rejects(() => open([circuits, physics]), /out of date/, "one of another department stops them all");
  assert.equal(await n("SELECT count(*) AS n FROM course_feedback_course WHERE offering_id=ANY($1)", [[circuits, maths, physics]]), 0);
  assert.deepEqual((await roundChoices(hod)).choices.filter(c => c.section.endsWith(tag)).map(c => [c.id, c.students, c.busy, c.last]), [[circuits, 10, false, null], [maths, 10, false, null]]);
  assert.deepEqual((await roundChoices(teacher)).choices, []);
});

test("the days, the size of the class and one round at a time are checked", async () => {
  await assert.rejects(() => open([circuits], hod, day(-1), day(4)), /first day is over/);
  await assert.rejects(() => open([circuits], hod, day(61), day(70)), /within the next 60 days/);
  await assert.rejects(() => open([circuits], hod, day(0), day(1)), /at least three days/);
  await assert.rejects(() => open([circuits], hod, day(0), day(31)), /within 30 days/);
  await assert.rejects(async () => open([], hod), /Choose at least one course/);
  await assert.rejects(() => openRound(hod2, { courses: [], classes: [section], opens: day(0), closes: day(1) }), /at least three days/, "a class stands for its courses of the head's own department only");
  await assert.rejects(() => openRound(rival, { courses: [], classes: [section], opens: day(0), closes: day(4) }), /Choose at least one course/);
  await q("UPDATE roster SET ended_at=now() WHERE offering_id=$1 AND account_id=ANY($2)", [circuits, students.slice(7).map(s => s.account)]);
  await assert.rejects(() => open([circuits]), /has 7 students\. With fewer than 8/);
  await q("UPDATE roster SET ended_at=NULL WHERE offering_id=$1 AND role='student'", [circuits]);
  await q("UPDATE roster SET ended_at=now() WHERE offering_id=$1 AND role='faculty'", [circuits]);
  await assert.rejects(() => open([circuits]), /has no teacher yet/);
  await q("UPDATE roster SET ended_at=NULL WHERE offering_id=$1 AND role='faculty'", [circuits]);
  // A double press: one opens it, the other is told so.
  const two = await Promise.allSettled([open([circuits]), open([circuits])]);
  assert.deepEqual(two.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((two.find(r => r.status === "rejected") as PromiseRejectedResult).reason), /already has a round/);
  await assert.rejects(() => open([maths, circuits], hod, day(20), day(25)), /already has a round/, "also for later days");
  assert.equal(await n("SELECT count(*) AS n FROM course_feedback_course WHERE offering_id=ANY($1)", [[circuits, maths]]), 1);
  const { round_id } = await running(circuits);
  assert.deepEqual((await q("SELECT actor_id,action,subject_id,ref FROM audit_event WHERE entity_id=$1 ORDER BY id", [round_id])), [{ actor_id: hod.account, action: "course_feedback.opened", subject_id: null, ref: null }, { actor_id: hod.account, action: "course_feedback.announced", subject_id: null, ref: "system" }]);
  const told = await q<{ recipient_id: string; title: string }>("SELECT recipient_id,title FROM notification WHERE entity_id=$1", [round_id]);
  assert.deepEqual(told.map(t => t.recipient_id).sort(), students.map(s => s.account).sort());
  assert.match(told[0].title, /^How are your courses going\? Answer without your name by /);
  assert.ok((await notifications(asha)).some(x => x.kind === "feedback" && x.entity_id === round_id));
});

test("only a student of the class answers, only while it is open, and only with the five choices", async () => {
  const { id, round_id } = await running(circuits);
  for (const who of [outside, rivalStudent, { ...asha, institution: f.otherInstitution }, { ...asha, account: teacher.account }]) await assert.rejects(() => give(who, id), /out of date/);
  for (const who of [teacher, hod, admin, principal]) await assert.rejects(() => give(who, id), /Only a student/);
  for (const answers of [[1, 2, 3, 4], [1, 2, 3, 4, 6], [0, 2, 3, 4, 5], [1, 2, 3, 4, undefined], [1.5, 2, 3, 4, 5], [1, 2, 3, 4, 5, 1]]) await assert.rejects(() => answerFeedback(asha, { course: id, answers }), /Choose one answer/, String(answers));
  await assert.rejects(() => give(asha, id, good, "x".repeat(201)), /at most 200/);
  await assert.rejects(() => give(asha, randomUUID()), /out of date/);
  assert.equal(await feedbackForm(outside, id), null); assert.equal(await feedbackForm(teacher, id), null); assert.equal(await feedbackForm(rivalStudent, id), null); assert.equal(await feedbackForm(asha, "x"), null);
  // Before the first day and after the last.
  await pass(round_id, -1); await assert.rejects(() => give(asha, id), /This round is closed/); assert.equal(await feedbackForm(asha, id), null);
  await pass(round_id, 6); await assert.rejects(() => give(asha, id), /This round is closed/); await pass(round_id, -5);
  // Past the check in lib too, the database itself refuses.
  await q("UPDATE course_feedback_round SET opens_on=opens_on+1,closes_on=closes_on+1 WHERE id=$1", [round_id]);
  assert.equal((await db.query("SELECT public.course_feedback_save($1,$2,$3,$4,$5) AS ok", [i, id, "a".repeat(64), good, null])).rows[0].ok, false);
  await pass(round_id, 1);
  assert.equal(await n("SELECT count(*) AS n FROM course_feedback_answer WHERE course_id=$1", [id]), 0);
});

test("one student counts once, can change the answer and take it back, and sees only their own", async () => {
  const { id } = await running(circuits), count = () => n("SELECT count(*) AS n FROM course_feedback_answer WHERE course_id=$1", [id]);
  await Promise.all([give(asha, id, good, "Keep  the\nexamples"), give(asha, id, good, "Keep the examples"), give(students[1], id, poor)]);
  assert.equal(await count(), 2);
  assert.deepEqual([(await feedbackForm(asha, id))!.answers, (await feedbackForm(asha, id))!.words], [good, "Keep the examples"]);
  await give(asha, id, poor, "");
  assert.deepEqual([await count(), (await feedbackForm(asha, id))!.answers, (await feedbackForm(asha, id))!.words], [2, poor, ""]);
  assert.deepEqual([(await feedbackForm(students[2], id))!.answers, (await myFeedback(students[2])).courses.map(c => c.answered)], [null, [false]]);
  await takeBackFeedback(asha, id);
  assert.deepEqual([await count(), (await myFeedback(asha)).courses.map(c => c.answered)], [1, [false]]);
  assert.deepEqual(await give(asha, id, good, `I am 4zz26ee${tag.slice(0, 3)}`), { lineLeftOut: true }, "a line with the student's own USN is left out");
  assert.equal((await feedbackForm(asha, id))!.words, "");
  // With another secret key the codes would differ and a student could answer twice, so the round takes no more answers.
  const secret = process.env.BETTER_AUTH_SECRET;
  try {
    process.env.BETTER_AUTH_SECRET = "another-made-up-secret-key-of-the-server-0001"; await assert.rejects(() => give(asha, id), /cannot take answers any more/);
    process.env.BETTER_AUTH_SECRET = ""; await assert.rejects(() => give(asha, id), /nothing was saved/);
  } finally { process.env.BETTER_AUTH_SECRET = secret; }
  assert.equal(await count(), 2);
});

test("an answer leaves a mark in one table only, which names nobody, holds no time and gives no order", async () => {
  const { id } = await running(circuits), line = `Keep the lab hours ${tag}`;
  const tables = (await q<{ name: string }>("SELECT relname AS name FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace ORDER BY 1")).map(t => t.name);
  // The rows themselves and the numbers the database keeps beside them (who locked or wrote a row): a lock on the student's own row would tell.
  const picture = async () => Object.fromEntries(await Promise.all(tables.map(async t => [t, (await q<{ h: string }>(`SELECT md5(coalesce(string_agg(x.xmin::text||x.xmax::text||x.ctid::text||x::text,'|' ORDER BY x.ctid),'')) AS h FROM "${t}" x`))[0].h] as const)));
  const before = await picture();
  await give(students[3], id, good, line);
  await give(students[3], id, poor, line);
  const after = await picture();
  // The course's own row is only locked, so that two saves wait for each other; it says nothing about who.
  assert.deepEqual(tables.filter(t => before[t] !== after[t]), ["course_feedback_answer", "course_feedback_course"]);
  for (const s of students.slice(4, 8)) await give(s, id, good, line);
  const rows = await q<Record<string, unknown>>("SELECT x.xmin::text AS step,x.* FROM course_feedback_answer x WHERE course_id=$1 ORDER BY ctid", [id]);
  assert.equal(new Set(rows.map(r => r.step)).size, 1, "all rows were written by the last save, so no row number tells who came when");
  const people = await q<{ id: string; name: string; email: string }>('SELECT id,name,email FROM "user" WHERE id=ANY($1)', [students.map(s => s.account)]);
  for (const p of people) for (const word of [p.id, p.name, p.email]) assert.ok(!JSON.stringify(rows).toLowerCase().includes(word.toLowerCase()), word);
  // The order of the rows is new each time: 12 saves of the same answer, more than one order.
  const orders = new Set<string>();
  for (let k = 0; k < 12; k++) { await give(asha, id, good); orders.add((await q<{ o: string }>("SELECT string_agg(left(code,8),',' ORDER BY ctid) AS o FROM course_feedback_answer WHERE course_id=$1", [id]))[0].o); }
  assert.ok(orders.size > 3, `${orders.size} orders`);
  const columns = await q<{ t: string; c: string; y: string }>(`SELECT table_name AS t,column_name AS c,data_type AS y FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('course_feedback_answer','course_feedback_tally','course_feedback_line')`);
  assert.deepEqual(columns.filter(c => /time|date|serial/.test(c.y) || /account|student|person|_by$|_at$|_on$/.test(c.c)), []);
  // Nobody can work a code out from the account alone, and the app's and the worker's logins cannot read the table.
  const codes = rows.map(r => String(r.code)), guesses = await q<{ g: string }>(`SELECT encode(sha256(convert_to(v,'UTF8')),'hex') AS g FROM unnest($1::text[]) a, LATERAL (VALUES (a),($2||a),(a||$2),('answer.'||$3||'.'||$2||'.'||a)) x(v)`, [students.map(s => s.account), id, i]);
  assert.ok(!guesses.some(g => codes.includes(g.g)));
  for (const pool of [db, worker]) for (const sql of ["SELECT * FROM course_feedback_answer", "SELECT count(*) FROM course_feedback_answer", "DELETE FROM course_feedback_answer"]) await assert.rejects(pool.query(sql), (e: { code?: string }) => e.code === "42501", sql);
  // Nor in the audit log, an alert, the student's own copy, or anywhere else.
  assert.deepEqual(await tablesWith(owner, line), ["course_feedback_answer"]);
  for (const c of codes) assert.deepEqual(await tablesWith(owner, c), ["course_feedback_answer"]);
  assert.equal(await n("SELECT count(*) AS n FROM audit_event WHERE actor_id=ANY($1) OR subject_id=ANY($1)", [students.map(s => s.account)]), 0);
  const copy = copyPage(await dataCopy(students[3]), "Student");
  assert.ok(!copy.includes(line) && !copy.includes(id) && /course feedback \(it is kept without your name\)/.test(copy));
  assert.ok(keptRecords.some(k => /course feedback/.test(k.what)));
  // The file that saves it uses none of the helpers that would write the account down, and the action logs nothing.
  const source = readFileSync("lib/course-feedback.ts", "utf8"), store = source.slice(source.indexOf("async function store("), source.indexOf("// ---- Heads of department ----"));
  assert.ok(store.length > 500); assert.doesNotMatch(store.replace(/\/\/.*/g, ""), /audit\(|once\(|console\.|FOR (UPDATE|SHARE)/);
  const action = readFileSync("app/actions/course-feedback.ts", "utf8"); assert.doesNotMatch(action.slice(0, action.indexOf("export async function feedbackAction")), /console\./);
  assert.match(PRIVACY_LINE, /only someone who runs the server and holds both its database and its secret key could work it out, until the round closes/);
});

test("while it is open nobody reads an answer: the head sees how many, the teacher and the principal only that it is open, the office nothing", async () => {
  const { id } = await running(circuits), mine = async (who: Scope) => { const { open: list, closed } = await feedbackOverview(who); return [list.filter(o => o.id === id).map(o => o.answered), closed.filter(c => c.id === id).length]; };
  assert.deepEqual(await mine(hod), [[7], 0]);
  assert.deepEqual(await mine(teacher), [[null], 0]); assert.deepEqual(await mine(principal), [[null], 0]);
  for (const who of [other, hod2, admin, asha, rival, { ...teacher, institution: f.otherInstitution }]) assert.deepEqual(await mine(who), [[], 0], who.account);
  for (const who of everyone) assert.equal(await feedbackResult(who, id), null, who.account);
  await assert.rejects(() => replyToClass(teacher, { course: id, words: "More examples" }), /out of date/);
  await db.query("SELECT public.course_feedback_close()");
  assert.equal(await n("SELECT count(*) AS n FROM course_feedback_answer WHERE course_id=$1", [id]), 7, "closing early does nothing");
});

test("the reminder goes once, the day before the last, to those who have not answered", async () => {
  const { round_id } = await running(circuits), told = async () => (await q<{ who: string; title: string }>("SELECT x.recipient_id AS who,x.title FROM notification x JOIN audit_event e ON e.id=x.event_id WHERE x.entity_id=$1 AND e.action='course_feedback.reminded' ORDER BY 1", [round_id]));
  await feedbackRounds(worker); assert.deepEqual(await told(), [], "not days ahead");
  await pass(round_id, 3);
  // Seven of ten have answered. Of the other three, one switched these alerts off.
  await q("INSERT INTO account_preference (institution_id,account_id,muted_kinds) VALUES ($1,$2,'{feedback}')", [i, students[9].account]);
  await Promise.all([feedbackRounds(worker), feedbackRounds(worker)]); await feedbackRounds(worker);
  const got = await told();
  assert.deepEqual(got.map(g => g.who), [students[2], students[8]].map(s => s.account));
  assert.equal(got[0].title, "Course feedback closes tomorrow. A course still waits for your answer");
  assert.equal(await n("SELECT count(*) AS n FROM audit_event WHERE entity_id=$1 AND action='course_feedback.announced'", [round_id]), 1, "the first alert is not sent again");
  // The schedule itself runs it, as the worker's own login.
  await routeDatabase(worker, async () => assert.equal(typeof await (await import("../lib/schedules")).scheduleHandlers["course-feedback"](worker, Infinity), "number"));
});

test("after the last day: totals and shuffled lines for the teacher of that time, the head and the principal; the answers and codes are gone", async () => {
  const { id, round_id } = await running(circuits);
  await give(students[2], id, poor, "Change the pace");
  // One who answered leaves the class: the answer cannot be found again, so it counts.
  await q("UPDATE roster SET ended_at=now() WHERE offering_id=$1 AND account_id=$2", [circuits, students[1].account]);
  await assert.rejects(() => give(students[1], id), /out of date/);
  await pass(round_id, 2);
  // A new teacher takes over after the round; the old one's part ends.
  await q("UPDATE roster SET ended_at=now() WHERE offering_id=$1 AND account_id=$2", [circuits, teacher.account]);
  await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, circuits, late.account]);
  const [a, b] = await Promise.all([feedbackResult(teacher, id), feedbackResult(teacher, id)]), result = (a ?? b)!;
  assert.deepEqual([result.answers, result.asked, result.shown, result.before, result.mayReply], [8, 10, true, null, true]);
  assert.deepEqual(result.questions.map(x => x.key), questions.map(x => x.key));
  // Good: asha and four others; poor: two others and the late one.
  assert.deepEqual(result.questions[0].choices.map(c => c.percent), [63, 0, 0, 0, 38]); assert.equal(result.questions[0].good, 63); assert.equal(result.questions[1].choices[2].percent, 63);
  assert.deepEqual([...result.lines].sort(), ["Change the pace", ...Array(5).fill(`Keep the lab hours ${tag}`)]);
  assert.equal(await n("SELECT count(*) AS n FROM course_feedback_answer WHERE course_id=$1", [id]), 0, "no answer and no code is left");
  assert.deepEqual(Object.keys((await q("SELECT * FROM course_feedback_line WHERE course_id=$1 LIMIT 1", [id]))[0]).sort(), ["course_id", "id", "institution_id", "words"]);
  for (const who of [hod, principal]) { const seen = (await feedbackResult(who, id))!; assert.deepEqual([seen.questions, seen.lines, seen.mayReply], [result.questions, result.lines, false], who.role); }
  for (const who of [late, other, hod2, admin, asha, outside, rival, rivalStudent, { ...teacher, institution: f.otherInstitution }, { ...asha, role: "principal" as const }]) assert.equal(await feedbackResult(who, id), null, who.account);
  // No mark for the person and no order by result.
  assert.doesNotMatch(JSON.stringify(result), /average|rank|score/i);
  await assert.rejects(() => give(asha, id), /This round is closed/);
  assert.equal(await n("SELECT count(*) AS n FROM audit_event WHERE entity_id=$1 AND action LIKE 'course_feedback.%'", [id]), 0);
});

test("the teacher's one line reaches the class, and nobody else can write it", async () => {
  const id = (await feedbackOverview(teacher)).closed[0].id, words = "Two old exam questions after each unit";
  for (const who of [other, late, { ...teacher, institution: f.otherInstitution }]) await assert.rejects(() => replyToClass(who, { course: id, words }), /out of date/);
  for (const who of [hod, admin, principal, asha]) await assert.rejects(async () => replyToClass(who, { course: id, words }), /Only a teacher/);
  await assert.rejects(async () => replyToClass(teacher, { course: id, words: "  " }), /Write what you will change/);
  await replyToClass(teacher, { course: id, words }); await replyToClass(teacher, { course: id, words });
  assert.deepEqual((await myFeedback(asha)).changes.map(c => [c.teacher, c.words]), [["Teacher Fictional", words]]);
  assert.deepEqual((await myFeedback(outside)).changes, []);
  const events = await q("SELECT actor_id,action,ref,subject_id FROM audit_event WHERE entity_id=$1", [id]);
  assert.deepEqual(events, [{ actor_id: teacher.account, action: "course_feedback.replied", ref: null, subject_id: null }], "once, and without the words");
});

test("fewer than 8 answers are deleted unread, and only the number stays", async () => {
  // The whole class: the circuits course had its round and can be asked again, so both.
  assert.equal(await openRound(hod, { courses: [], classes: [section], opens: day(0), closes: day(4) }), 2);
  const extra = await running(circuits); await q("DELETE FROM course_feedback_teacher WHERE course_id=$1", [extra.id]); await q("DELETE FROM course_feedback_course WHERE id=$1", [extra.id]);
  const { id, round_id } = await running(maths);
  for (const s of students.slice(0, MIN_ANSWERS - 1)) await give(s, id, good, "Only a few of us");
  await pass(round_id);
  const result = (await feedbackResult(other, id))!;
  assert.deepEqual([result.answers, result.shown, result.questions, result.lines, result.mayReply], [7, false, [], [], false]);
  assert.deepEqual(await tablesWith(owner, "Only a few of us"), []);
  assert.equal(await n("SELECT count(*) AS n FROM course_feedback_tally WHERE course_id=$1", [id]), 0);
  await assert.rejects(() => replyToClass(other, { course: id, words: "x" }), /Too few students/);
  assert.equal(await courseFeedbackYear(other, other.account, yearOf(today)), null);
});

test("a round can be stopped by its own head: the answers are deleted and nobody is told or shown anything", async () => {
  await open([maths], hod, day(0), day(3));
  const { id, round_id } = await running(maths);
  for (const s of students) await give(s, id, good, "Stopped line");
  for (const who of [hod2, rival]) await assert.rejects(() => cancelRound(who, round_id), /out of date/);
  for (const who of [teacher, admin, principal, asha]) await assert.rejects(async () => cancelRound(who, round_id), /Only a department head/);
  await cancelRound(hod, round_id);
  await assert.rejects(() => cancelRound(hod, round_id), /already over or stopped/);
  await assert.rejects(() => give(asha, id), /This round is closed/);
  assert.deepEqual(await tablesWith(owner, "Stopped line"), []);
  assert.ok(!(await notifications(asha)).some(x => x.entity_id === round_id), "the alert goes with it");
  await pass(round_id); await db.query("SELECT public.course_feedback_close()");
  for (const who of [other, hod, principal]) assert.equal(await feedbackResult(who, id), null);
  assert.equal(await open([maths], hod, day(3), day(9)), 1, "and it can be asked again");
  const later = await running(maths);
  assert.equal(await n("SELECT count(*) AS n FROM notification WHERE entity_id=$1", [later.round_id]), 0, "nobody is told before the first day");
  await feedbackRounds(worker); await pass(later.round_id, 3); await feedbackRounds(worker); await feedbackRounds(worker);
  assert.equal(await n("SELECT count(*) AS n FROM notification WHERE entity_id=$1", [later.round_id]), 9, "everyone in the class then, but the one who switched it off");
  await cancelRound(hod, later.round_id);
});

const yearOf = (iso: string) => Number(iso.slice(0, 4)) - (iso.slice(5, 7) < "06" ? 1 : 0);
test("the next round shows the one before it, and the year adds up what may be shown", async () => {
  await q("UPDATE roster SET ended_at=NULL WHERE offering_id=$1", [circuits]);
  await open([circuits], hod, day(0), day(2));
  const { id, round_id } = await running(circuits);
  for (const s of students) await give(s, id, good);
  await pass(round_id, 3);
  // The first round closed earlier.
  const first = (await feedbackOverview(teacher)).closed.map(c => c.id).filter(x => x !== id);
  await q("UPDATE course_feedback_round r SET opens_on=opens_on-20,closes_on=closes_on-20 FROM course_feedback_course k WHERE k.round_id=r.id AND k.id=ANY($1)", [first]);
  const result = (await feedbackResult(teacher, id))!;
  assert.deepEqual([result.before!.answers, result.questions[0].good, result.questions[0].before], [8, 100, 63]);
  assert.equal((await feedbackResult(late, id))!.before, null, "the new teacher does not see the round before their time");
  const year = yearOf(day(-3)), sum = await courseFeedbackYear(teacher, teacher.account, year), closedFirst = (await q<{ d: string }>("SELECT to_char(closes_on,'YYYY-MM-DD') AS d FROM course_feedback_round r JOIN course_feedback_course k ON k.round_id=r.id WHERE k.id=ANY($1)", [first]))[0].d;
  // Both rounds, unless 1 June lies between them: 10 answers all well, and 5 of 8 all well with one good answer from each of the other three.
  assert.deepEqual(sum, yearOf(closedFirst) === year ? { courses: 2, answers: 18, favourable: Math.round(100 * (50 + 28) / 90) } : { courses: 1, answers: 10, favourable: 100 });
  assert.deepEqual(await courseFeedbackYear(hod, teacher.account, year), sum); assert.deepEqual(await courseFeedbackYear(principal, teacher.account, year), sum);
  for (const who of [other, late, hod2, admin, asha, rival]) assert.equal(await courseFeedbackYear(who, teacher.account, year), null, who.account);
  assert.equal(await courseFeedbackYear(teacher, teacher.account, year - 5), null);
  // The teacher's year (profile and appraisal) reads the same sum, with the same people let in.
  const fact = (await teachingYear(teacher, teacher.account, year))!.facts.find(x => x.key === "feedback")!;
  assert.equal(fact.count, sum!.favourable); assert.match(fact.value!, /% say it goes well$/); assert.match(fact.basis, new RegExp(`^${sum!.answers} answers without names`));
});

test("a deleted account: nothing in the answers, totals or lines names a person, so there is nothing of theirs to find", async () => {
  const rules = await q<{ table_name: string; how: string }>("SELECT table_name,how FROM erasure_rule WHERE table_name LIKE 'course_feedback_%' ORDER BY 1");
  assert.deepEqual(rules.filter(r => r.how === "none").map(r => r.table_name), ["course_feedback_answer", "course_feedback_line", "course_feedback_tally"]);
  assert.ok(rules.filter(r => r.how !== "none").every(r => r.how === "staff"));
  // Every column of these tables that points at a person belongs to staff.
  const columns = await q<{ c: string }>(`SELECT k.relname||'.'||a.attname AS c FROM pg_constraint x JOIN pg_class k ON k.oid=x.conrelid JOIN pg_attribute a ON a.attrelid=k.oid AND a.attnum=ANY(x.conkey) WHERE x.contype='f' AND x.confrelid='"user"'::regclass AND k.relname LIKE 'course_feedback_%' ORDER BY 1`);
  assert.deepEqual(columns.map(c => c.c), ["course_feedback_course.change_by", "course_feedback_round.cancelled_by", "course_feedback_round.opened_by", "course_feedback_teacher.teacher_id"]);
  // The answer of somebody whose access ended while the round was open still counts, under its code.
  await open([maths], hod, day(0), day(2));
  const { id, round_id } = await running(maths);
  for (const s of students.slice(0, 8)) await give(s, id, good);
  await q("UPDATE membership SET ended_at=now() WHERE account_id=$1", [students[7].account]);
  await assert.rejects(() => give(students[7], id), /out of date/);
  assert.deepEqual((await myFeedback(students[7])), { courses: [], changes: [] });
  await pass(round_id);
  assert.equal((await feedbackResult(other, id))!.answers, 8);
  await q("UPDATE membership SET ended_at=NULL WHERE account_id=$1", [students[7].account]);
});
