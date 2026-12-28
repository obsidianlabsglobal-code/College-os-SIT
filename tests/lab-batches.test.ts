// covers: SA-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { attendanceSummary, changeClass, sessionDetail, timetable } from "../lib/academic-day";
import { changeBatch, sectionBatches } from "../lib/lab-batches";
import { calendar } from "../lib/calendar";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const accounts = new Map<string, string>();
const actor = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ account: accounts.get(alias)!, role, institution });
const tag = randomUUID().slice(0, 8);
const rooms = [randomUUID(), randomUUID()];
const peer = `lab-peer-${tag}`, foreignSection = randomUUID();
let addedRoster = false;
const wall = (instant: Date) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(instant).replace(" ", "T");
const day = (offset: number) => wall(new Date(Date.now() + offset * 86400000)).slice(0, 10);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["admin", "faculty", "student", "outsider", "tenant", "replacement", "hod"]) {
    const { rows: [user] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    accounts.set(alias, user.id);
  }
  accounts.set("peer", peer);
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [peer, `Batch Peer ${tag}`, `${peer}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.institution, peer]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [f.institution, f.offering, peer]);
  addedRoster = !!(await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT DO NOTHING",
    [f.institution, f.offering, accounts.get("replacement")])).rowCount;
  for (const room of rooms) await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional lab')", [f.institution, room, `Lab ${room}`]);
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [f.otherInstitution, foreignSection, `Other college ${tag}`]);
});

after(async () => {
  try {
    const sessions = (await owner.query("SELECT id FROM class_session WHERE institution_id=$1 AND room_id=ANY($2)", [f.institution, rooms])).rows.map(r => r.id);
    await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, sessions]);
    await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, sessions]);
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2)", [f.institution, sessions]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2)", [f.institution, sessions]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [f.institution, sessions]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [f.institution, rooms]);
    await owner.query("DELETE FROM lab_batch_member WHERE institution_id=$1 AND section_id=$2", [f.institution, f.section]);
    await owner.query("DELETE FROM lab_batch WHERE institution_id=$1 AND section_id=$2 AND name LIKE $3", [f.institution, f.section, `% ${tag}`]);
    await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [f.otherInstitution, foreignSection]);
    if (addedRoster) await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'", [f.institution, f.offering, accounts.get("replacement")]);
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE subject_id=$1)", [peer]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND subject_id=$2", [f.institution, peer]);
    await owner.query("DELETE FROM roster WHERE account_id=$1", [peer]);
    await owner.query("DELETE FROM membership WHERE account_id=$1", [peer]);
    await owner.query('DELETE FROM "user" WHERE id=$1', [peer]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

test("lab batches run in parallel, each seen and marked only by its own students", async () => {
  const admin = actor("admin", "admin"), faculty = actor("faculty", "faculty"), other = actor("replacement", "faculty");
  const student = actor("student", "student"), mate = actor("peer", "student");
  const create = (number: number) => ({ operation: "create", section: f.section, number, name: `Batch ${number} ${tag}` });
  for (const [alias, role] of [["faculty", "faculty"], ["hod", "hod"], ["student", "student"]] as const) await rejects(() => changeBatch(actor(alias, role), create(1)));
  await rejects(() => changeBatch(admin, { ...create(1), section: foreignSection }), /unavailable|out of date|can do this/);
  const b1 = await changeBatch(admin, create(1)), b2 = await changeBatch(admin, create(2));
  await rejects(() => changeBatch(admin, { ...create(2), name: `Again ${tag}` }), /already has a batch/);
  await changeBatch(admin, { operation: "assign", batch: b1, student: student.account });
  await changeBatch(admin, { operation: "assign", batch: b2, student: mate.account });
  await rejects(() => changeBatch(admin, { operation: "assign", batch: b1, student: accounts.get("outsider")! }), /enrolled in this section/);
  // FC-003 lets a teacher of the student's course place them (tests/class-batches.test.ts); other staff roles still cannot.
  await rejects(() => changeBatch(actor("hod", "hod"), { operation: "assign", batch: b1, student: mate.account }));
  const listed = (await sectionBatches(admin)).find(s => s.id === f.section)!;
  assert.deepEqual(listed.batches.filter(b => b.name.endsWith(tag)).map(b => b.number), [1, 2]);
  assert.equal(listed.students.find(s => s.id === mate.account)?.batch_id, b2);
  assert.deepEqual(await sectionBatches(faculty), []);

  // Two past labs at the same time for different batches, with different teachers and rooms.
  const t = day(-3);
  const lab = (who: Scope, room: string, batch: string | undefined, start: string, end: string) =>
    changeClass(admin, { operation: "draft", offering: f.offering, faculty: who.account, room, start, end, weeks: 1, batch });
  const one = await lab(faculty, rooms[0], b1, `${t}T05:00`, `${t}T06:00`);
  const two = await lab(other, rooms[1], b2, `${t}T05:00`, `${t}T06:00`);
  await rejects(() => changeClass(admin, { operation: "draft", offering: f.otherDepartmentOffering, faculty: faculty.account, room: rooms[0],
    start: `${t}T07:00`, end: `${t}T08:00`, weeks: 1, batch: b1 }));
  for (const session of [one, two]) await changeClass(admin, { operation: "publish", session, revision: 0 });
  // A whole-section class excludes every batch at that time.
  const whole = await lab(faculty, rooms[0], undefined, `${t}T06:30`, `${t}T07:30`);
  await changeClass(admin, { operation: "publish", session: whole, revision: 0 });
  const clash = await lab(other, rooms[1], b2, `${t}T07:00`, `${t}T08:00`);
  await rejects(() => changeClass(admin, { operation: "publish", session: clash, revision: 0 }), /section or lab batch already has a class/);

  const ids = async (who: Scope) => (await timetable(who, t, 1)).map(s => s.id).filter(id => [one, two, whole].includes(id)).sort();
  assert.deepEqual(await ids(student), [one, whole].sort());
  assert.deepEqual(await ids(mate), [two, whole].sort());
  assert.equal(await sessionDetail(student, two), null);
  assert.match((await sessionDetail(student, one))!.row.section, new RegExp(`Batch 1 ${tag}$`));
  const inCalendar = (await calendar(mate, { month: t.slice(0, 7), kind: "class" })).map(c => c.id);
  assert.ok(inCalendar.includes(two) && !inCalendar.includes(one), "the calendar follows the batch");

  // The roll for a batch class lists only that batch; marking someone else is refused.
  const roll = (await sessionDetail(other, two))!.learners.map(l => l.student);
  assert.deepEqual(roll, [mate.account]);
  await rejects(() => changeClass(faculty, { operation: "attendance", session: one, revision: 1, reason: "",
    marks: [{ student: student.account, status: "present" }, { student: mate.account, status: "present" }] }), /every learner once/);
  await changeClass(faculty, { operation: "attendance", session: one, revision: 1, reason: "", marks: [{ student: student.account, status: "present" }] });

  // Moving to another batch keeps the class already marked, and shows the new batch's classes.
  await changeBatch(admin, { operation: "assign", batch: b2, student: student.account });
  assert.deepEqual(await ids(student), [one, two, whole].sort());
  assert.ok((await attendanceSummary(student)).find(r => r.offering_id === f.offering)!.recorded >= 1, "the batch 1 mark still counts");
  await changeBatch(admin, { operation: "remove", section: f.section, student: mate.account });
  assert.deepEqual(await ids(mate), [whole], "a student outside every batch sees whole-section classes only");
  assert.equal(await sessionDetail(actor("tenant", "student", f.otherInstitution), one), null);
  const audit = (await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, b2])).rows;
  assert.deepEqual(audit.map(a => a.action), ["lab_batch.created", "lab_batch.assigned", "lab_batch.assigned", "lab_batch.removed"]);
  assert.equal(audit[3].subject_id, mate.account);
});
