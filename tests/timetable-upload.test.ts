// covers: timetable upload (save, teacher send, undo, who may do what)
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { db } from "../lib/db";
import { timetable } from "../lib/academic-day";
import { periodPlan, publishSection, saveSlot, sectionGrid, type Period } from "../lib/timetable-grid";
import { dismissUpload, handOverClasses, pendingTeachers, saveUpload, sendUpload, undoUpload, uploadClasses, uploadContext, uploads, waitingDraft } from "../lib/timetable-upload";
import { readDraft, type Draft, type DraftCell } from "../lib/timetable-draft";
import { readXlsx } from "../lib/office-files";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
// Early-morning periods keep these classes clear of every other test's classes.
const periods: Period[] = [
  { label: "P1", start: "05:00", end: "05:40", kind: "class" },
  { label: "P2", start: "05:40", end: "06:20", kind: "class" },
  { label: "Break", start: "06:20", end: "06:30", kind: "break" },
  { label: "P3", start: "06:30", end: "07:10", kind: "class" },
];
const tag = randomUUID().slice(0, 6);
let addedPrincipal: string | null = null;
const A = { section: randomUUID(), offering: randomUUID(), name: `Upload A ${tag}` };
const B = { section: randomUUID(), offering: randomUUID(), name: `Upload B ${tag}` };
const C = { section: randomUUID(), offering: randomUUID(), name: `Upload C ${tag}` };
const D = { section: randomUUID(), offering: randomUUID(), name: `Upload D ${tag}` };
const code = `UP${tag.slice(0, 4).toUpperCase()}`.replace(/[^A-Z0-9]/g, "X");

const entry = (subject: string, teacher: string, extra: Partial<DraftCell["entries"][number]> = {}) =>
  ({ text: subject, subject, teacher, batch: "", room: "", skip: false, teacherHint: "", ...extra });
const draft = (cells: DraftCell[], extra: Partial<Draft> = {}): Draft => ({ version: 1, fileName: "week.xlsx", tables: ["Week"], table: 0, periods,
  filePeriods: null, useFilePeriods: false, cells, subjects: [], batches: [], room: "", notes: [], ...extra });

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["faculty", "hod", "replacement", "admin", "student", "outsider", "principal"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  await owner.query("DELETE FROM timetable_period_plan WHERE institution_id=$1", [f.institution]);
  await owner.query("INSERT INTO timetable_period_plan (institution_id,periods,updated_by) VALUES ($1,$2,$3)", [f.institution, JSON.stringify(periods), id.get("admin")]);
  for (const x of [A, B, C, D]) {
    await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [f.institution, x.section, x.name]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, x.offering, f.course, x.section, f.term]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, x.offering, id.get("student")]);
  }
  // Riya Rao teaches A and B; Rohan Roy teaches only B.
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty'),($1,$4,$3,'faculty'),($1,$4,$5,'faculty')",
    [f.institution, A.offering, id.get("faculty"), B.offering, id.get("replacement")]);
  if (!(await owner.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL", [f.institution, id.get("principal")])).rowCount) {
    addedPrincipal = (await owner.query<{ id: string }>("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'principal') RETURNING id", [f.institution, id.get("principal")])).rows[0].id;
  }
});
after(async () => {
  try {
    const sections = [A.section, B.section, C.section, D.section];
    const mine = `SELECT id FROM class_session WHERE institution_id=$1 AND section_id=ANY($2::uuid[]) UNION SELECT unnest($2::uuid[])
      UNION SELECT id FROM timetable_upload WHERE institution_id=$1 AND section_id=ANY($2::uuid[])`;
    await owner.query(`DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id IN (${mine}))`, [f.institution, sections]);
    await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (${mine})`, [f.institution, sections]);
    await owner.query("DELETE FROM timetable_upload WHERE institution_id=$1 AND section_id=ANY($2::uuid[])", [f.institution, sections]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND section_id=ANY($2::uuid[])", [f.institution, sections]);
    await owner.query("DELETE FROM lab_batch WHERE institution_id=$1 AND section_id=ANY($2::uuid[])", [f.institution, sections]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND (name LIKE $2 OR name=$3)", [f.institution, `Upload _ ${tag}%`, `Room ${tag}`]);
    const offerings = (await owner.query<{ id: string }>("SELECT id FROM offering WHERE institution_id=$1 AND section_id=ANY($2::uuid[])", [f.institution, sections])).rows.map(r => r.id);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", [f.institution, offerings]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, offerings]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (SELECT id FROM course WHERE institution_id=$1 AND code=$2)", [f.institution, code]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (SELECT id FROM course WHERE institution_id=$1 AND name LIKE $2)", [f.institution, `% ${tag}`]);
    await owner.query("DELETE FROM course WHERE institution_id=$1 AND (code=$2 OR name LIKE $3)", [f.institution, code, `% ${tag}`]);
    await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, sections]);
    await owner.query("DELETE FROM timetable_period_plan WHERE institution_id=$1", [f.institution]);
    if (addedPrincipal) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND id=$2", [f.institution, addedPrincipal]);
  } finally {
    await Promise.all([db.end(), owner.end()]);
  }
});

test("who may upload: staff of the class, never students or another college; a teacher only for a class they teach", async () => {
  for (const [alias, role] of [["hod", "hod"], ["admin", "admin"], ["principal", "principal"], ["faculty", "faculty"]] as const)
    assert.ok((await uploadClasses(as(alias, role))).some(c => c.id === A.section), `${role} sees class A`);
  assert.equal((await uploadClasses(as("replacement", "faculty"))).some(c => c.id === A.section), false, "Rohan Roy doesn't teach A");
  assert.deepEqual(await uploadClasses(as("student", "student")), []);
  assert.equal(await uploadContext(as("student", "student"), A.section), null);
  assert.equal(await uploadContext(as("admin", "admin", f.otherInstitution), A.section), null);
  const ctx = (await uploadContext(as("faculty", "faculty"), A.section))!;
  assert.equal(ctx.sectionName, A.name);
  assert.ok(ctx.subjects.some(s => s.id === A.offering && s.teachers.some(t => t.id === id.get("faculty"))));
  assert.ok(ctx.staff.some(t => t.id === id.get("replacement")), "any teacher of the college can be picked");
});

test("save: the uploaded week replaces the class's coming week, adds new subjects and batches, and undo puts it all back", async () => {
  const hod = as("hod", "hod"), riya = id.get("faculty")!, rohan = id.get("replacement")!;
  // The week before the upload: Monday P1, entered by hand and published.
  await saveSlot(hod, { section: A.section, day: 1, period: 0, span: 1, offering: A.offering, faculty: riya });
  await publishSection(hod, { section: A.section });
  // A draft added after publishing: it is replaced too, and comes back on undo.
  await saveSlot(hod, { section: A.section, day: 4, period: 0, span: 1, offering: A.offering, faculty: riya });
  const before_ = (await sectionGrid(hod, A.section))!;
  assert.deepEqual(before_.slots.map(s => [s.weekday, s.state]), [[1, "published"], [4, "draft"]]);

  // Faculty can't save, and nothing can be saved while a class still needs a choice.
  const week = draft([
    { day: 2, slot: 0, span: 1, entries: [entry(A.offering, riya)] },
    { day: 3, slot: 0, span: 2, entries: [entry(`new:code:${code.toLowerCase()}`, riya)] },
    { day: 5, slot: 2, span: 1, entries: [entry(A.offering, riya, { batch: "new:b1" }), entry(`new:code:${code.toLowerCase()}`, rohan, { batch: "new:b2" })] },
  ], { subjects: [{ key: `code:${code.toLowerCase()}`, code, name: `Upload lab ${tag}`, teachers: [], add: true }],
    batches: [{ key: "b1", name: "B1", add: true }, { key: "b2", name: "B2", add: true }], room: `Room ${tag}` });
  await assert.rejects(saveUpload(as("faculty", "faculty"), { section: A.section, draft: week }), /unavailable/);
  await assert.rejects(saveUpload(hod, { section: A.section, draft: { ...week, cells: [{ day: 2, slot: 0, span: 1, entries: [entry("", riya)] }] } }), /Tuesday, period 1: Pick the subject/);
  await assert.rejects(saveUpload(hod, { section: A.section, draft: draft([{ day: 2, slot: 1, span: 2, entries: [entry(A.offering, riya)] }]) }), /Tuesday P2 \(Introduction to Programming\) runs across a break/);
  await assert.rejects(saveUpload(as("admin", "admin", f.otherInstitution), { section: A.section, draft: week }), /unavailable/);

  const saved = (await saveUpload(hod, { section: A.section, draft: week }))!;
  assert.deepEqual([saved.classes, saved.subjectsAdded, saved.periodsChanged, saved.cancelled], [4, 1, false, 16]);
  const grid = (await sectionGrid(hod, A.section))!;
  assert.deepEqual(grid.slots.map(s => [s.weekday, s.starts, s.ends, s.state, s.batch_name, s.room]).sort(), [
    [2, "05:00", "05:40", "published", null, `Room ${tag}`],
    [3, "05:00", "06:20", "published", null, `Room ${tag}`],
    [5, "06:30", "07:10", "published", "B1", null],
    [5, "06:30", "07:10", "published", "B2", null],
  ].sort(), "a lab batch class keeps its own room, not the classroom");
  // The new subject joined the class with its students, and Rohan Roy now teaches it.
  const subjects = (await uploadContext(hod, A.section))!.subjects;
  const added = subjects.find(s => s.code === code)!;
  assert.ok(added.teachers.some(t => t.id === rohan));
  assert.equal((await owner.query("SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'", [f.institution, added.id, id.get("student")])).rowCount, 1);
  // The student's timetable shows the new week, and not the replaced Monday class as "cancelled".
  const monday = before_.slots.find(s => s.weekday === 1)!;
  const seen = await timetable(as("student", "student"), monday.from, 7);
  assert.equal(seen.some(s => s.series_id === monday.series), false, "the replaced class is hidden");
  assert.ok(seen.some(s => s.course === "Introduction to Programming" && s.state === "published"));
  // Replacing a week sends no cancellation alert per class.
  assert.equal((await owner.query(`SELECT 1 FROM audit_event WHERE institution_id=$1 AND action='class.cancelled' AND entity_id IN
    (SELECT id FROM class_session WHERE institution_id=$1 AND series_id=$2)`, [f.institution, monday.series])).rowCount, 0);

  // A teacher's upload waits; the HOD opens it, and saving it replaces this week in turn.
  const sent = await sendUpload(as("faculty", "faculty"), { section: A.section, draft: draft([{ day: 1, slot: 2, span: 1, entries: [entry(A.offering, riya)] }]) });
  await assert.rejects(sendUpload(as("student", "student"), { section: A.section, draft: week }), /unavailable/);
  await assert.rejects(sendUpload(as("faculty", "faculty"), { section: randomUUID(), draft: week }), /unavailable/);
  assert.equal(await waitingDraft(as("faculty", "faculty"), sent.upload), null, "a teacher can't open uploads to save them");
  const opened = (await waitingDraft(hod, sent.upload))!;
  assert.equal(opened.uploader, "Riya Rao");
  const listed = await uploads(hod);
  assert.ok(listed.some(u => u.id === sent.upload && u.state === "waiting"));
  assert.ok(listed.some(u => u.id === saved.upload && u.state === "saved" && u.undoable));
  const second = (await saveUpload(as("principal", "principal"), { section: A.section, draft: opened.draft, upload: sent.upload }))!;
  assert.equal(second.upload, sent.upload);
  await assert.rejects(saveUpload(hod, { section: A.section, draft: opened.draft, upload: sent.upload }), /already saved or dismissed/);
  assert.deepEqual((await sectionGrid(hod, A.section))!.slots.map(s => [s.weekday, s.starts]), [[1, "06:30"]]);

  // Undo goes newest first.
  await assert.rejects(undoUpload(hod, { upload: saved.upload }), /newer upload/);
  await assert.rejects(undoUpload(as("faculty", "faculty"), { upload: sent.upload }), /unavailable/);
  assert.deepEqual(await undoUpload(hod, { upload: sent.upload }), { removed: 16, restored: 64 });
  assert.equal((await sectionGrid(hod, A.section))!.slots.length, 4, "the first upload's week is back");
  await undoUpload(as("admin", "admin"), { upload: saved.upload });
  const restored = (await sectionGrid(hod, A.section))!;
  assert.deepEqual(restored.slots.map(s => [s.weekday, s.state, s.series === monday.series || s.weekday === 4]), [[1, "published", true], [4, "draft", true]]);
  assert.ok((await timetable(as("student", "student"), monday.from, 7)).some(s => s.series_id === monday.series && s.state === "published"));
  await assert.rejects(undoUpload(hod, { upload: saved.upload }), /already undone/);

  // Dismissing a waiting upload changes nothing.
  const third = await sendUpload(as("faculty", "faculty"), { section: A.section, draft: week });
  await dismissUpload(hod, { upload: third.upload });
  await assert.rejects(dismissUpload(hod, { upload: third.upload }), /already saved or dismissed/);
  assert.equal((await sectionGrid(hod, A.section))!.slots.length, 2);
});

test("save: a clash with another class names the day, period and subject, and saves nothing", async () => {
  const hod = as("hod", "hod"), riya = id.get("faculty")!;
  await saveSlot(hod, { section: B.section, day: 6, period: 3, span: 1, offering: B.offering, faculty: riya });
  await publishSection(hod, { section: B.section });
  const before_ = (await sectionGrid(hod, A.section))!.slots.length;
  await assert.rejects(saveUpload(hod, { section: A.section, draft: draft([{ day: 2, slot: 1, span: 1, entries: [entry(A.offering, riya)] },
    { day: 6, slot: 2, span: 1, entries: [entry(A.offering, riya)] }]) }),
  new RegExp(`Saturday P3 \\(Introduction to Programming\\): riya rao already teaches ${B.name} in P3 on Saturday`, "i"));
  assert.equal((await sectionGrid(hod, A.section))!.slots.length, before_, "nothing changed");
});

test("save: switching the college to the file's period times, and undo switching back", async () => {
  const hod = as("hod", "hod"), riya = id.get("faculty")!;
  const filePeriods: Period[] = [{ label: "P1", start: "04:00", end: "04:45", kind: "class" }, { label: "P2", start: "04:45", end: "05:30", kind: "class" }];
  const saved = (await saveUpload(hod, { section: A.section, draft: draft([{ day: 2, slot: 1, span: 1, entries: [entry(A.offering, riya)] }], { filePeriods, useFilePeriods: true }) }))!;
  assert.equal(saved.periodsChanged, true);
  assert.deepEqual((await periodPlan(hod)).periods, filePeriods);
  assert.ok((await sectionGrid(hod, A.section))!.slots.some(s => s.weekday === 2 && s.starts === "04:45"));
  await undoUpload(hod, { upload: saved.upload });
  assert.deepEqual((await periodPlan(hod)).periods, periods);
});

test("the official 5th sem sheet, read from Excel, saves once its subjects and teachers are chosen", async () => {
  const admin = as("admin", "admin"), riya = id.get("faculty")!;
  const ctx = (await uploadContext(admin, A.section))!;
  const read = readDraft(readXlsx(readFileSync("tests/fixtures/timetable/sit-eee-sem5.xlsx")), ctx, "sit-eee-sem5.xlsx");
  assert.ok(!("error" in read));
  const sheet = read as Draft;
  // The sheet's teachers have no accounts here, so every class needs a choice: give each the test teacher, labs to batches.
  const cells = sheet.cells.filter(c => c.day === 1).map(c => ({ ...c, entries: c.entries.map(e => ({ ...e, subject: e.subject || A.offering, teacher: riya })) }));
  const saved = (await saveUpload(admin, { section: A.section, draft: { ...sheet, cells, subjects: sheet.subjects.map(s => ({ ...s, code: s.code ? `${s.code.slice(0, 10)}${tag.slice(0, 2)}` : null, name: `${s.name} ${tag}` })) } }))!;
  assert.equal(saved.classes, cells.length);
  assert.equal(saved.periodsChanged, true, "the sheet's own times");
  const plan = (await periodPlan(admin)).periods;
  assert.deepEqual(plan.filter(p => p.kind === "break").map(p => `${p.start}-${p.end}`), ["10:50-11:10", "13:00-13:45"]);
  await undoUpload(admin, { upload: saved.upload });
  assert.deepEqual((await periodPlan(admin)).periods, periods);
});

test("a teacher who hasn't joined yet: the class shows their name in every class at once, and hands over in one step when they join", async () => {
  const admin = as("admin", "admin"), rohan = id.get("replacement")!;
  const lokesh = "pending:Dr. Lokesh M", ambika = "pending:Prof. Ambika N R";
  // The same not-yet-joined teacher at the same hour in two classes, like one sheet put on EEE A to D.
  for (const x of [C, D]) {
    const saved = await saveUpload(admin, { section: x.section, draft: draft([
      { day: 3, slot: 0, span: 1, entries: [entry(x.offering, lokesh)] },
      { day: 3, slot: 1, span: 1, entries: [entry(x.offering, ambika)] },
    ], { room: `Room ${tag} ${x.name}` }) });
    assert.equal(saved?.classes, 2);
  }
  await assert.rejects(saveUpload(admin, { section: C.section, draft: draft([{ day: 4, slot: 0, span: 1, entries: [entry(C.offering, "pending:")] }]) }), /Pick the teacher/);
  const grid = (await sectionGrid(admin, C.section))!;
  assert.deepEqual(grid.slots.map(s => [s.weekday, s.teacher, s.pending]).sort(), [[3, "Dr. Lokesh M (not joined yet)", "Dr. Lokesh M"], [3, "Prof. Ambika N R (not joined yet)", "Prof. Ambika N R"]].sort());
  // Students see the sheet's teacher; the person who saved it doesn't get these classes on their own timetable.
  const wednesday = grid.slots[0].from;
  const seen = await timetable(as("student", "student"), wednesday, 7);
  assert.ok(seen.some(s => s.teacher === "Dr. Lokesh M"));
  assert.equal((await timetable(as("admin", "faculty"), wednesday, 7)).some(s => s.teacher === "Dr. Lokesh M"), false);

  const list = await pendingTeachers(admin);
  const row = list.list.find(t => t.name === "Dr. Lokesh M")!;
  assert.equal(row.classes, 32, "16 weeks in each of two classes");
  assert.deepEqual(row.sections, [C.name, D.name].sort());
  assert.deepEqual(await pendingTeachers(as("faculty", "faculty")), { list: [], staff: [] });
  await assert.rejects(handOverClasses(as("faculty", "faculty"), { name: "Dr. Lokesh M", teacher: rohan }), /unavailable/);
  await assert.rejects(handOverClasses(admin, { name: "Dr. Lokesh M", teacher: id.get("student")! }), /Choose a teacher who has joined/);
  // Lokesh teaches C and D at the same hour on the sheet, so one person can't take both: nothing moves.
  await assert.rejects(handOverClasses(admin, { name: "Dr. Lokesh M", teacher: rohan }), /already has another class at one of these times/);
  assert.equal((await pendingTeachers(admin)).list.find(t => t.name === "Dr. Lokesh M")!.classes, 32);
  // Ambika, set at P2 in C only after D's is changed to someone else, hands over cleanly.
  const dAmbika = (await sectionGrid(admin, D.section))!.slots.find(s => s.pending === "Prof. Ambika N R")!;
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [f.institution, D.offering, id.get("faculty")]);
  await saveSlot(admin, { section: D.section, day: 3, period: 1, span: 1, offering: D.offering, faculty: id.get("faculty")!, series: dAmbika.series });
  const moved = await handOverClasses(admin, { name: "Prof. Ambika N R", teacher: rohan });
  assert.equal(moved.classes, 16);
  const after_ = (await sectionGrid(admin, C.section))!.slots.find(s => s.weekday === 3 && s.starts === "05:40")!;
  assert.equal(after_.pending, null);
  assert.equal(after_.teacher, "Rohan Roy");
  assert.ok((await timetable(as("replacement", "faculty"), wednesday, 7)).some(s => s.series_id === after_.series), "now on Rohan Roy's own timetable");
  assert.equal((await owner.query("SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty' AND ended_at IS NULL", [f.institution, C.offering, rohan])).rowCount, 1);
  await assert.rejects(handOverClasses(admin, { name: "Prof. Ambika N R", teacher: rohan }), /already handed over/);
});
