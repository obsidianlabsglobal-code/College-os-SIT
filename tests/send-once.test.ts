// covers: SA-015, FC-005, DH-032, LE-007, AD-020, ID-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { WorkflowError } from "../lib/assignments";
import { cases } from "../lib/cases";
import { createRequest, draftNotice, notices } from "../lib/connected";
import { db } from "../lib/db";
import { marksFingerprint, publishAssessment, saveMarks, startAssessment, teacherGrid, deleteAssessment, createAssessment, cellText } from "../lib/internal-marks";
import { sheetSummary } from "../lib/mark-cell";
import { savedWords } from "../lib/marks-words";
import { likelyClass, suggestedTest, type ClassStatus } from "../lib/marks-chooser";
import { sendLetter } from "../lib/letters";
import { requestBooking } from "../lib/operations";
import { decideLeave, requestLeave } from "../lib/staff-leave";
import { decideJoinRequests } from "../lib/student-admission";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), i = f.institution, tag = randomUUID().slice(0, 6), learners = [1, 2, 3].map(n => `${randomUUID()}-${n}`);
const joiners: string[] = [];
const one = (alias: string) => as.get(alias)!, twice = <T>(run: () => Promise<T>) => Promise.all([run(), run()]);
const rejects = (run: () => Promise<unknown>, pattern: RegExp) => assert.rejects(async () => run(), (e: unknown) => e instanceof WorkflowError && pattern.test(e.message));
const count = async (sql: string, values: unknown[]) => Number((await owner.query(sql, values)).rows[0].count);
/** Two teachers of the same class: the usual one and a second one added for this file. */
const [asha, vikram] = [() => one("faculty"), () => one("replacement")];

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") SELECT x,'Fictional Learner '||n,x||'@nexus.example.invalid',true FROM unnest($1::text[]) WITH ORDINALITY u(x,n)`, [learners]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) SELECT $1,unnest($2::text[]),'student'", [i, learners]);
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) SELECT $1,$2,unnest($3::text[]),'student'", [i, f.offering, learners]);
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT DO NOTHING", [i, f.offering, vikram().account]);
});
after(async () => {
  const like = `%${tag}%`, tests = "SELECT id FROM internal_assessment WHERE offering_id=$1 AND name LIKE $2";
  try {
    await owner.query(`DELETE FROM internal_mark WHERE assessment_id IN (${tests})`, [f.offering, like]);
    await owner.query("DELETE FROM internal_assessment WHERE offering_id=$1 AND name LIKE $2", [f.offering, like]);
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id IN (SELECT id FROM notice WHERE title LIKE $1 UNION SELECT id FROM service_request WHERE description LIKE $1 UNION SELECT id FROM case_record WHERE body LIKE $1))", [like]);
    for (const [table, column] of [["notice", "title"], ["service_request", "description"], ["case_record", "body"], ["staff_leave", "reason"], ["facility_booking", "purpose"], ["campus_resource", "name"]])
      await owner.query(`DELETE FROM ${table} WHERE ${column} LIKE $1`, [like]);
    await owner.query("DELETE FROM form_send");
    await owner.query("DELETE FROM signup_request WHERE usn LIKE upper($1)", [`4XX${tag}%`]);
    await owner.query("DELETE FROM roster WHERE offering_id=$1 AND account_id=$2 AND role='faculty'", [f.offering, vikram().account]);
    const people = [...learners, ...joiners];
    await owner.query("DELETE FROM person_detail WHERE account_id=ANY($1)", [people]);
    await owner.query("DELETE FROM student_admission WHERE email=ANY($1)", [people.map(p => `${p}@nexus.example.invalid`)]);
    await owner.query("DELETE FROM roster WHERE account_id=ANY($1)", [people]);
    await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [people]);
  } finally { await Promise.all([db.end(), owner.end()]); }
});

const start = (name: string, entries: { student: string; value: string; was?: string }[] = [], who = asha(), key?: string) =>
  startAssessment(who, { offering: f.offering, name: `${name} ${tag}`, max_marks: "30", entries }, key);
/** What a page opened now shows: every box with its mark. */
async function page(assessment: string, who = asha()) {
  const grid = (await teacherGrid(who, f.offering))!;
  return Object.fromEntries(learners.map(s => [s, cellText(grid.students.find(x => x.id === s)!.entries[assessment])])) as Record<string, string>;
}
const send = (seen: Record<string, string>, typed: Record<string, string>) => learners.map(s => ({ student: s, value: typed[s] ?? seen[s], was: seen[s] }));
const texts = async (assessment: string) => Object.values(await page(assessment));

test("marks: an old page saves only what was typed on it and wipes nothing", async () => {
  const { assessment } = await start("Old page"), [a, b, c] = learners, old = await page(assessment);
  // The newer page saves two marks. The older page, opened before, still shows three empty boxes.
  assert.deepEqual(await saveMarks(vikram(), { assessment, entries: send(old, { [b]: "20", [c]: "AB" }) }), { saved: 2, same: 0, kept: 0, conflicts: [] });
  const late = await saveMarks(asha(), { assessment, entries: send(old, { [a]: "12" }) });
  assert.deepEqual(late, { saved: 1, same: 0, kept: 0, conflicts: [] }, "one mark was typed, so one is saved and one is counted");
  assert.equal(savedWords(late), "Saved 1 mark.");
  assert.deepEqual(await texts(assessment), ["12", "20", "AB"]);
  // A page from before this version sends every box and no earlier values: its empty boxes are not wishes to delete.
  await saveMarks(asha(), { assessment, entries: learners.map(student => ({ student, value: "" })) });
  assert.deepEqual(await texts(assessment), ["12", "20", "AB"]);
});

test("marks: a mark somebody else changed first is refused with both values, and the rest is saved", async () => {
  const [a, b, c] = learners, { assessment } = await start("Two people", [{ student: a, value: "10", was: "" }]), seen = await page(assessment);
  const [first, second] = await Promise.all([saveMarks(asha(), { assessment, entries: send(seen, { [a]: "11", [b]: "15" }) }), saveMarks(vikram(), { assessment, entries: send(seen, { [a]: "14", [c]: "9" }) })]);
  const lost = first.conflicts.length ? first : second, [mine, theirs] = lost === first ? ["11", "14"] : ["14", "11"];
  assert.deepEqual([first.conflicts.length + second.conflicts.length, first.saved + second.saved], [1, 3], "one of the two is asked, nothing is lost");
  assert.deepEqual([lost.conflicts[0].mine, lost.conflicts[0].theirs, lost.conflicts[0].name], [mine, theirs, "Fictional Learner 1"]);
  assert.ok(lost.conflicts[0].by);
  assert.match(savedWords(lost), /^Saved 1 mark\. 1 mark not saved, because somebody changed it after you opened this page\. Choose which to keep\.$/);
  const now = await texts(assessment);
  assert.deepEqual([now[0], now[1], now[2]], [theirs, "15", "9"]);
  // "Use my mark": the person has now seen the other one.
  assert.equal((await saveMarks(asha(), { assessment, entries: [{ student: a, value: mine, was: theirs }] })).saved, 1);
  assert.equal((await texts(assessment))[0], mine);
});

test("marks: the same send at the same moment, a removed mark, and wrong boxes", async () => {
  const [a, b] = learners, key = randomUUID();
  const both = await twice(() => start("Double", [{ student: a, value: "18", was: "" }], asha(), key));
  assert.equal(both[0].assessment, both[1].assessment, "one new test, though it was sent twice");
  assert.deepEqual(both.map(r => r.saved).sort(), [0, 1]);
  const { assessment } = both[0], seen = await page(assessment);
  const again = await twice(() => saveMarks(asha(), { assessment, entries: send(seen, { [b]: "7" }) }));
  assert.deepEqual(again.map(r => [r.saved, r.same]).sort(), [[0, 1], [1, 0]]);
  assert.equal(savedWords(again.find(r => r.same)!), "Your 1 mark was already saved.");
  // An emptied box leaves the mark; removing it is said on purpose, and not over a colleague's newer mark.
  assert.deepEqual(await saveMarks(asha(), { assessment, entries: [{ student: a, value: "", was: "18" }] }), { saved: 0, same: 0, kept: 1, conflicts: [] });
  await saveMarks(vikram(), { assessment, entries: [{ student: a, value: "19", was: "18" }] });
  assert.equal((await saveMarks(asha(), { assessment, entries: [{ student: a, value: "", was: "18", remove: true }] })).conflicts[0].theirs, "19");
  assert.equal((await saveMarks(asha(), { assessment, entries: [{ student: a, value: "", was: "19", remove: true }] })).saved, 1);
  assert.deepEqual(await texts(assessment), ["", "7", ""]);
  // One wrong box: nothing is saved, and the problem is named for its box.
  await assert.rejects(saveMarks(asha(), { assessment, entries: [{ student: a, value: "31", was: "" }, { student: b, value: "8", was: "7" }] }), (e: WorkflowError) =>
    /^Nothing was saved/.test(e.message) && /0 to 30/.test(e.fields![`m:${a}`]) && !e.fields![`m:${b}`]);
  assert.deepEqual(await texts(assessment), ["", "7", ""]);
  for (const who of ["student", "hod", "tenant"]) await rejects(() => saveMarks(one(who), { assessment, entries: [] }), /Only a teacher|out of date/);
});

test("marks: publishing and deleting wait for the marks the teacher has seen, and a second press changes nothing", async () => {
  const [a, b] = learners, { assessment } = await start("Publish", [{ student: a, value: "18", was: "" }]);
  const seen = marksFingerprint(Object.entries(await page(assessment)).map(([student, text]) => ({ student, text })));
  await saveMarks(vikram(), { assessment, entries: [{ student: b, value: "3", was: "" }] });
  await rejects(() => publishAssessment(asha(), { assessment, confirm: "yes", seen }), /changed these marks after you opened/);
  await rejects(() => deleteAssessment(asha(), { assessment, seen }), /Not deleted/);
  const fresh = marksFingerprint(Object.entries(await page(assessment)).map(([student, text]) => ({ student, text })));
  await twice(() => publishAssessment(asha(), { assessment, confirm: "yes", seen: fresh }));
  assert.equal(await count("SELECT count(*) FROM audit_event WHERE entity_id=$1 AND action='internal_marks.published'", [assessment]), 1);
  await rejects(() => publishAssessment(vikram(), { assessment, confirm: "yes" }), /already published/);
  // After publishing an old page still wipes nothing, and a change says why.
  assert.equal((await saveMarks(asha(), { assessment, entries: [{ student: a, value: "", was: "18" }] })).kept, 1);
  await assert.rejects(saveMarks(asha(), { assessment, entries: [{ student: a, value: "20", was: "18" }] }), (e: WorkflowError) => !!e.fields?.reason);
  await owner.query("DELETE FROM internal_mark WHERE assessment_id=$1", [assessment]);
  await owner.query("DELETE FROM internal_assessment WHERE id=$1", [assessment]);
});

test("save and publish is one step: all of it or none, once, and never a colleague's change unseen", async () => {
  const [a, b] = learners, publish = { confirm: "yes" }, state = async (id: string) => (await owner.query(`SELECT published_at IS NOT NULL AS published,
    (SELECT count(*)::int FROM internal_mark WHERE assessment_id=$1) AS marks FROM internal_assessment WHERE id=$1`, [id])).rows[0];
  const add = (name: string, entries: object[], more: object, key?: string) => startAssessment(asha(), { offering: f.offering, name: `${name} ${tag}`, max_marks: "30", entries, ...more }, key);
  const seenNow = async (id: string) => marksFingerprint(Object.entries(await page(id)).map(([student, text]) => ({ student, text })));
  const made: string[] = [];
  // A new test with its marks goes out in one step, and the same send twice makes one test, published once.
  const key = randomUUID(), sent = () => add("One step", [{ student: a, value: "18", was: "" }, { student: b, value: "AB", was: "" }], { publish }, key);
  const [first, second] = await Promise.all([sent(), sent()]);
  made.push(first.assessment);
  assert.equal(first.assessment, second.assessment);
  assert.ok(first.published && second.published);
  assert.deepEqual(await state(first.assessment), { published: true, marks: 2 });
  assert.equal(await count("SELECT count(*) FROM audit_event WHERE entity_id=$1 AND action='internal_marks.published'", [first.assessment]), 1);
  // Nothing typed, or a wrong box: no test is left behind. Without the confirmation nothing is sent.
  await rejects(() => add("Nobody", [], { publish }), /at least one student's marks/);
  await rejects(() => add("Wrong box", [{ student: a, value: "31", was: "" }], { publish }), /Nothing was saved/);
  await assert.rejects(async () => add("No yes", [{ student: a, value: "3", was: "" }], { publish: { confirm: "no" } }));
  assert.equal(await count("SELECT count(*) FROM internal_assessment WHERE name=ANY($1)", [["Nobody", "Wrong box", "No yes"].map(n => `${n} ${tag}`)]), 0);
  // A colleague changes another student's mark after the page was opened: this teacher's marks are saved, but nothing goes out.
  const { assessment } = await add("Two teachers", [{ student: a, value: "10", was: "" }], {}), old = await seenNow(assessment);
  made.push(assessment);
  await saveMarks(vikram(), { assessment, entries: [{ student: b, value: "3", was: "" }] });
  const held = await saveMarks(asha(), { assessment, entries: [{ student: a, value: "12", was: "10" }], publish: { confirm: "yes", seen: old } });
  assert.deepEqual([held.saved, held.published], [1, false]);
  assert.deepEqual(await state(assessment), { published: false, marks: 2 });
  assert.match(savedWords(held), /^Saved 1 mark\. Not published yet: somebody changed other marks/);
  // Both changed the same mark: also held.
  const clash = await saveMarks(asha(), { assessment, entries: [{ student: b, value: "4", was: "" }], publish: { confirm: "yes", seen: await seenNow(assessment) } });
  assert.deepEqual([clash.conflicts.length, clash.published], [1, false]);
  // Looked at and sent again: published. A second press of the same person is fine; the other teacher is told.
  const go = async (who: () => ReturnType<typeof asha>) => saveMarks(who(), { assessment, entries: [{ student: a, value: "13", was: "12" }], publish: { confirm: "yes", seen: await seenNow(assessment) } });
  assert.equal((await go(asha)).published, true);
  assert.equal((await saveMarks(asha(), { assessment, entries: [{ student: a, value: "13", was: "12" }], publish: { confirm: "yes", seen: old } })).published, true);
  await rejects(() => saveMarks(vikram(), { assessment, entries: [], publish: { confirm: "yes" } }), /already published/);
  // Asha published it first and Vikram's older page asks to publish too: what he adds is seen at once, so it is not called unpublished.
  const live = await saveMarks(vikram(), { assessment, entries: [{ student: a, value: "9", was: "12" }], publish: { confirm: "yes", seen: old } });
  assert.deepEqual([live.saved, live.conflicts.length, live.published], [0, 1, undefined]);
  assert.doesNotMatch(savedWords(live), /Not published/);
  await owner.query("DELETE FROM internal_mark WHERE assessment_id=ANY($1)", [made]);
  await owner.query("DELETE FROM internal_assessment WHERE id=ANY($1)", [made]);
});

test("the summary before publishing counts marks, absent and empty boxes and names the highest and lowest", () => {
  const rows = [["Asha", "18.5"], ["Neel", "ab"], ["Ravi", ""], ["Uma", "4"], ["Zoya", "31"]].map(([name, value]) => ({ name, value }));
  assert.deepEqual(sheetSummary(rows, 30), { students: 5, marked: 2, absent: 1, empty: 1, wrong: 1, highest: { name: "Asha", marks: 18.5 }, lowest: { name: "Uma", marks: 4 } });
  assert.deepEqual(sheetSummary([{ name: "Neel", value: "AB" }], 30), { students: 1, marked: 0, absent: 1, empty: 0, wrong: 0, highest: null, lowest: null });
});

test("the marks page opens on the likely class and names the next test", async () => {
  const status = (id: string, assessments: [string, boolean, number, number][], updated: string | null, own = true): [string, ClassStatus] => [id, { offering_id: id, code: null, own, students: 60, plan: [],
    assessments: assessments.map(([name, published, entered, max_marks]) => ({ name, published, entered, max_marks })), updated: updated ? new Date(updated) : null }];
  const course = (offering_id: string) => ({ offering_id, course: "C", section: offering_id, term: "T", phase: "current" as const });
  const courses = ["A", "B", "C"].map(course);
  const half = new Map([status("A", [["IA-1", true, 60, 30]], "2026-12-05"), status("B", [["IA-1", false, 20, 30]], "2026-12-01"), status("C", [], null)]);
  assert.equal(likelyClass(courses, half)?.offering_id, "B", "the test still being marked comes first");
  const next = new Map([status("A", [["IA-1", true, 60, 30]], "2026-12-05"), status("B", [["IA-1", true, 60, 30]], "2026-12-06"), status("C", [], null)]);
  assert.equal(likelyClass(courses, next)?.offering_id, "C", "then the class that has not had the test the others had");
  assert.deepEqual(suggestedTest("C", courses, next), { name: "IA-1", max: 30, from: "as in your other class" });
  assert.deepEqual(suggestedTest("A", courses.slice(0, 2), next), { name: "IA-2", max: 30, from: "as in IA-1" });
  assert.deepEqual(suggestedTest("C", [course("C")], next), { name: "IA-1", max: 30, from: "as in IA-1, your last test" }, "a class of its own remembers the teacher's last maximum");
  const planned = new Map([...next, status("C", [], null)]);
  planned.get("C")!.plan = [{ name: "IA 1", max_marks: 50 }, { name: "IA 2", max_marks: 50 }];
  assert.deepEqual(suggestedTest("C", [course("C")], planned), { name: "IA 1", max: 50, from: "as in the approved plan" });
  assert.deepEqual(suggestedTest("C", courses, planned), { name: "IA-1", max: 50, from: "as in the approved plan" }, "this class's plan goes before another subject's test");
  assert.deepEqual(suggestedTest("C", courses, new Map([...next, status("C", [["Quiz", true, 60, 20]], "2026-12-01")])), { name: "IA-1", max: 20, from: "as in Quiz" }, "and so does its own last test");
  assert.deepEqual(suggestedTest("C", [course("C")], new Map([status("C", [], null)])), { name: "IA-1", max: undefined }, "no guess at the maximum when there is nothing to go by");
  assert.equal(likelyClass(courses, new Map([status("A", [], null, false), status("B", [], null, true)]))?.offering_id, "B");
});

test("a notice, a request, a letter, leave and a booking sent twice at once are stored once; an honest second one is stored", async () => {
  const posted = () => draftNotice(one("faculty"), `Once ${tag}`, "Bring a calculator.", f.offering, {}, { key: noticeKey, publish: true }), noticeKey = randomUUID();
  const [n1, n2] = await twice(posted);
  assert.equal(n1, n2);
  assert.equal(await posted(), n1, "a lost answer sent again finds the first notice");
  assert.equal(await count("SELECT count(*) FROM notice WHERE title=$1", [`Once ${tag}`]), 1);
  assert.equal(await count("SELECT count(*) FROM audit_event WHERE entity_id=$1 AND action='notice.published'", [n1]), 1, "people are told once");
  assert.ok((await notices(one("student"), "published")).some(n => n.id === n1), "drafting and posting are one step");
  await rejects(() => draftNotice(one("faculty"), `Once ${tag}`, "Other words.", f.offering, {}, { key: noticeKey, publish: true }), /already sent, with different words/);
  await draftNotice(one("faculty"), `Once ${tag}`, "Bring a calculator.", f.offering, {}, { key: randomUUID(), publish: true });
  assert.equal(await count("SELECT count(*) FROM notice WHERE title=$1", [`Once ${tag}`]), 2);

  const requestKey = randomUUID(), asked = (key = requestKey) => createRequest(one("student"), `Bonafide ${tag}`, "enrollment_letter", key);
  const [r1, r2] = await twice(asked);
  assert.equal(r1, r2);
  assert.notEqual(await asked(randomUUID()), r1);
  assert.equal(await count("SELECT count(*) FROM service_request WHERE description=$1", [`Bonafide ${tag}`]), 2);

  const letterKey = randomUUID(), sender = { person: "Asha Sen", affiliation: "Student", institution: "Fictional College" };
  const letter = (key = letterKey, change = {}) => sendLetter(one("student"), { type: "leave", recipient: `Principal ${tag}`, from: "2026-12-29", through: "2026-12-30", reason: "a family function", ...change }, sender, key);
  const [l1, l2] = await twice(letter);
  assert.equal(l1, l2);
  const mine = (await cases(one("student"), "letter")).filter(k => k.body.includes(`Principal ${tag}`));
  assert.deepEqual([mine.length, mine[0].title], [1, "Leave request · 2026-12-29 to 2026-12-30"]);
  await assert.rejects(async () => letter(randomUUID(), { through: "2026-12-28" }), (e: Error) => /last day cannot be before/.test(e.message));
  assert.notEqual(await letter(randomUUID()), l1);

  const leaveKey = randomUUID(), leave = (key?: string) => requestLeave(one("faculty"), { kind: "Casual leave", from: "2099-03-02", to: "2099-03-02", halfDay: false, reason: `Family ${tag}` }, key);
  const [v1, v2] = await twice(() => leave(leaveKey));
  assert.equal(v1, v2);
  const nokey = await Promise.allSettled([0, 1].map(() => requestLeave(one("faculty"), { kind: "Casual leave", from: "2099-03-09", to: "2099-03-09", halfDay: false, reason: `Family ${tag}` })));
  assert.deepEqual(nokey.map(r => r.status).sort(), ["fulfilled", "rejected"], "even without a key the same days are not asked for twice");
  assert.equal(await count("SELECT count(*) FROM staff_leave WHERE reason=$1", [`Family ${tag}`]), 2);
  await assert.rejects(leave(randomUUID()), (e: WorkflowError) => /already have leave/.test(e.message) && !!e.fields?.from);
  // The head's double press, and another head's late answer from an old page.
  assert.deepEqual(await twice(() => decideLeave(one("hod"), { leave: v1, decision: "approve" })), ["approved", "approved"]);
  assert.equal(await count("SELECT count(*) FROM audit_event WHERE entity_id=$1 AND action='leave.approved'", [v1]), 1);
  await rejects(() => decideLeave(one("hod"), { leave: v1, decision: "decline", note: "Changed my mind" }), /already decided/);

  const room = randomUUID(), bookKey = randomUUID();
  await owner.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block')", [i, room, `Once room ${tag}`]);
  const book = () => requestBooking(one("faculty"), { room, purpose: `Demo ${tag}`, start: "2099-03-02T10:00", minutes: 60 }, bookKey);
  const [b1, b2] = await twice(book);
  assert.equal(b1, b2);
  assert.equal(await count("SELECT count(*) FROM facility_booking WHERE purpose=$1", [`Demo ${tag}`]), 1);
});

test("the same key belongs to one person and one kind of form, and a refused send can be corrected and sent again", async () => {
  const key = randomUUID();
  const mine = await createRequest(one("student"), `Shared key ${tag}`, "other", key), theirs = await createRequest(one("outsider"), `Shared key ${tag}`, "other", key);
  assert.notEqual(mine, theirs);
  const name = `Refused ${tag}`, input = { offering: f.offering, name, max_marks: "20" };
  await createAssessment(asha(), input);
  const retry = randomUUID();
  await assert.rejects(createAssessment(asha(), input, retry), (e: WorkflowError) => !!e.fields?.name);
  assert.ok(await createAssessment(asha(), { ...input, name: `${name} B` }, retry), "nothing was stored under the refused key");
  assert.equal(await count("SELECT count(*) FROM form_send WHERE fingerprint !~ '^[0-9a-f]{64}$'", []), 0, "only a fingerprint is kept");
});

test("approving a joiner: two approvers and a double press approve once; a rejection from an old page is refused", async () => {
  const person = `${randomUUID()}-j`, request = randomUUID();
  joiners.push(person);
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,'Joiner One',$2,true)`, [person, `${person}@nexus.example.invalid`]);
  await owner.query("INSERT INTO signup_request(institution_id,id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,'Joiner One',$4,3,$5,$6)",
    [i, request, person, `4XX${tag}77`.toUpperCase(), f.section, f.term]);
  const approve = (who: string) => decideJoinRequests(one(who), { requests: [request], decision: "approved" });
  const all = await Promise.all([approve("faculty"), approve("faculty"), approve("admin")]);
  assert.deepEqual([all.reduce((n, r) => n + r.done, 0), all.reduce((n, r) => n + r.already, 0)], [1, 2]);
  assert.equal(await count("SELECT count(*) FROM student_admission WHERE email=$1", [`${person}@nexus.example.invalid`]), 1);
  assert.equal(await count("SELECT count(*) FROM audit_event WHERE entity_id=$1 AND action='signup.approved'", [request]), 1);
  await rejects(() => decideJoinRequests(one("admin"), { requests: [request], decision: "rejected", reason: "Not ours" }), /already approved by somebody else/);
  await rejects(() => decideJoinRequests(one("tenant"), { requests: [request], decision: "approved" }), /Only|out of date|You can decide/);
});

test("two people approving students of the same two classes, listed the other way round, both finish", async () => {
  const other = { id: randomUUID() };
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, other.id, `Crossed ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4)", [i, f.course, other.id, f.term]);
  for (let round = 0; round < 5; round++) {
    // Answered in the order of their ids: one person meets the first class and then the second, the other the second and then the first.
    const ids = [0, 1, 2, 3].map(n => `${n}${randomUUID().slice(1)}`);
    for (const [n, id] of ids.entries()) {
      const person = `${randomUUID()}-c`;
      joiners.push(person);
      await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES ($1,'Crossed Joiner',$2,true)`, [person, `${person}@nexus.example.invalid`]);
      await owner.query("INSERT INTO signup_request(institution_id,id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,'Crossed Joiner',$4,3,$5,$6)",
        [i, id, person, `4XX${tag}${round}${n}`.toUpperCase(), n === 0 || n === 3 ? other.id : f.section, f.term]);
    }
    assert.deepEqual(await Promise.all([decideJoinRequests(one("admin"), { requests: [ids[0], ids[2]], decision: "approved" }), decideJoinRequests(one("hod"), { requests: [ids[1], ids[3]], decision: "approved" })]),
      [{ done: 2, already: 0 }, { done: 2, already: 0 }]);
  }
});
