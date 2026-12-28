// covers: DH-032, DH-033, DH-034
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeClass, seriesWeeks, timetable, usableSlots } from "../lib/academic-day";
import { addCalendarEntry, withdrawCalendarEntry, withdrawnHolidayClasses } from "../lib/calendar";
import { notifications } from "../lib/automation";
import { assignCover, coverPlan, decideLeave, departmentLeave, endCover, leavePolicy, leaveQueue, myLeave, recordAbsence, requestLeave, saveLeavePolicy, takeBackLeave } from "../lib/staff-leave";
import { setTermEnd, termEnds } from "../lib/term-end";
import { firstClash } from "../lib/timetable-grid";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const tag = randomUUID().slice(0, 6);
// Own classes, own term and dates far ahead, so nothing here touches other tests' classes.
const A = { section: randomUUID(), offering: randomUUID() }, B = { section: randomUUID(), offering: randomUUID() };
const T = { term: randomUUID(), section: randomUUID(), offering: randomUUID() };
const room = randomUUID(), room2 = randomUUID();
let day = "", far = "", next = "", nextEnd = "";
const at = (date: string, from: string, to: string) => `[${date} ${from}:00+05:30,${date} ${to}:00+05:30)`;
async function session(offering: string, section: string, faculty: string, slot: string, state = "published", where = room) {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,published_at,created_by)
    VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,$6,$7,CASE WHEN $7='draft' THEN NULL ELSE now() END,$4) RETURNING id`, [f.institution, offering, section, faculty, where, slot, state]);
  return row.id;
}

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["faculty", "hod", "replacement", "admin", "principal", "student", "outsider"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  ({ rows: [{ day, far, next, nextEnd }] } = await owner.query(`SELECT to_char(current_date+200,'YYYY-MM-DD') AS day,to_char(current_date+230,'YYYY-MM-DD') AS far,
    to_char(current_date+400,'YYYY-MM-DD') AS next,to_char(current_date+404,'YYYY-MM-DD') AS "nextEnd"`));
  // An HOD seat of this department that has ended.
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id,ended_at) VALUES ($1,$2,'hod',$3,now()) ON CONFLICT DO NOTHING",
    [f.institution, id.get("principal"), f.department]);
  for (const [r, n] of [[room, 1], [room2, 2]]) await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Leave test')", [f.institution, r, `Leave room ${n} ${tag}`]);
  await owner.query("INSERT INTO academic_term (institution_id,id,scheme_id,name) VALUES ($1,$2,$3,$4)", [f.institution, T.term, f.scheme, `Leave term ${tag}`]);
  for (const x of [A, B, { section: T.section, offering: T.offering, term: T.term }]) {
    await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [f.institution, x.section, `Leave ${tag} ${x.section.slice(0, 4)}`]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)",
      [f.institution, x.offering, f.course, x.section, "term" in x ? x.term : f.term]);
  }
  // The teacher on leave teaches A and T; the substitute teaches only B (so they are not on A's roll).
  await owner.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$4,'faculty'),($1,$2,$5,'student'),($1,$3,$6,'faculty'),
    ($1,$7,$4,'faculty'),($1,$7,$5,'student')`, [f.institution, A.offering, B.offering, id.get("faculty"), id.get("student"), id.get("replacement"), T.offering]);
  // A teacher whose only class is in the other department.
  id.set("elsewhere", `leave-elsewhere-${tag}`);
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,'Esha Elsewhere',$2,true,now(),now())`, [id.get("elsewhere"), `leave.elsewhere.${tag}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'faculty')", [f.institution, id.get("elsewhere")]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [f.institution, f.otherDepartmentOffering, id.get("elsewhere")]);
  // The office's (admin's) HOD seat in another department, to show a foreign HOD is refused.
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3) ON CONFLICT DO NOTHING",
    [f.institution, id.get("admin"), f.otherDepartment]);
});

after(async () => {
  try {
    const sessions = `SELECT id FROM class_session WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])`;
    const offerings = [A.offering, B.offering, T.offering];
    const leaves = "SELECT id FROM staff_leave WHERE institution_id=$1 AND account_id=ANY($2::text[])";
    const people = [id.get("faculty"), id.get("replacement")];
    await owner.query(`DELETE FROM notification WHERE institution_id=$1 AND entity_id IN (${sessions})`, [f.institution, offerings]);
    await owner.query(`DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${sessions}) OR entity_id=$3))`, [f.institution, offerings, T.term]);
    await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${sessions}) OR entity_id=$3)`, [f.institution, offerings, T.term]);
    await owner.query(`DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id IN (${leaves}))`, [f.institution, people]);
    await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (${leaves})`, [f.institution, people]);
    await owner.query("DELETE FROM class_substitution WHERE institution_id=$1 AND substitute_id=ANY($2::text[])", [f.institution, people]);
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id IN (" + sessions + ")", [f.institution, offerings]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id IN (" + sessions + ")", [f.institution, offerings]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", [f.institution, offerings]);
    await owner.query("DELETE FROM staff_leave WHERE institution_id=$1 AND account_id=ANY($2::text[])", [f.institution, people]);
    await owner.query("DELETE FROM staff_leave_policy WHERE institution_id=$1", [f.institution]);
    await owner.query("DELETE FROM calendar_entry WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", [f.institution, offerings]);
    for (const table of ["roster", "membership"]) await owner.query(`DELETE FROM ${table} WHERE account_id=$1`, [id.get("elsewhere")]);
    await owner.query('DELETE FROM "user" WHERE id=$1', [id.get("elsewhere")]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, offerings]);
    await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, [A.section, B.section, T.section]]);
    await owner.query("DELETE FROM academic_term WHERE institution_id=$1 AND id=$2", [f.institution, T.term]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, [room, room2]]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3", [f.institution, id.get("admin"), f.otherDepartment]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3", [f.institution, id.get("principal"), f.department]);
  } finally {
    await Promise.all([db.end(), owner.end()]);
  }
});

test("leave settings: suggested defaults until the office or principal saves them", async () => {
  const policy = (await leavePolicy(as("faculty", "faculty")))!;
  assert.deepEqual([policy.builtIn, policy.principalAfter, policy.kinds.length], [true, 3, 4]);
  assert.equal(await leavePolicy(as("faculty", "faculty", f.otherInstitution)), null);
  const body = { revision: 0, kinds: ["Casual leave", "On duty", "Earned leave", "Other"], principalAfter: 3 };
  await assert.rejects(saveLeavePolicy(as("faculty", "faculty"), body), /unavailable|out of date|can do this/);
  await assert.rejects(saveLeavePolicy(as("hod", "hod"), body), /unavailable|out of date|can do this/);
  await assert.rejects(saveLeavePolicy(as("admin", "admin", f.otherInstitution), body), /unavailable|out of date|can do this/);
  await assert.rejects(saveLeavePolicy(as("admin", "admin"), { ...body, kinds: ["A", "a"] }), /different name/);
  await saveLeavePolicy(as("admin", "admin"), body);
  await assert.rejects(saveLeavePolicy(as("principal", "principal"), body), /changed/);
  assert.equal((await leavePolicy(as("hod", "hod")))!.builtIn, false);
});

test("leave that was not asked for in time: two months back can still be put right, older days cannot", async () => {
  const teacher = as("replacement", "faculty"), hod = as("hod", "hod");
  const back = async (days: number) => (await owner.query<{ d: string }>(`SELECT to_char((clock_timestamp() AT TIME ZONE timezone)::date-$2::int,'YYYY-MM-DD') AS d FROM institution WHERE id=$1`, [f.institution, days])).rows[0].d;
  const [edge, before, year] = [await back(60), await back(61), await back(365)];
  const ask = (from: string, to = from) => requestLeave(teacher, { kind: "Casual leave", from, to, halfDay: false, reason: `Late ${tag}` });
  await assert.rejects(ask(year), /last 60 days, or later/);
  await assert.rejects(ask(before, edge), /last 60 days, or later/);
  await assert.rejects(recordAbsence(hod, { teacher: id.get("faculty")!, date: year, halfDay: false }), /last 60 days, or later/);
  await takeBackLeave(teacher, { leave: await ask(edge) });
});

test("leave requests: the HOD decides, longer leave also needs the principal, and the request lists its classes", async () => {
  const teacher = as("faculty", "faculty"), hod = as("hod", "hod"), principal = as("principal", "principal");
  const s1 = await session(A.offering, A.section, id.get("faculty")!, at(day, "04:00", "04:40"));
  await assert.rejects(requestLeave(as("student", "student"), { kind: "Casual leave", from: day, to: day, halfDay: false, reason: "x" }), /unavailable|out of date|can do this/);
  await assert.rejects(requestLeave(as("faculty", "faculty", f.otherInstitution), { kind: "Casual leave", from: day, to: day, halfDay: false, reason: "x" }), /unavailable|out of date|can do this/);
  await assert.rejects(requestLeave(as("replacement", "faculty"), { kind: "Sabbatical", from: day, to: day, halfDay: false, reason: "x" }), /kinds of leave/);
  await assert.rejects(requestLeave(teacher, { kind: "Casual leave", from: day, to: far, halfDay: true, reason: "x" }), /half day is a single day/);
  const short = await requestLeave(teacher, { kind: "Casual leave", from: day, to: day, halfDay: true, reason: `Family function ${tag}` });
  await assert.rejects(requestLeave(teacher, { kind: "On duty", from: day, to: day, halfDay: false, reason: "x" }), /already have leave/);
  const long = await requestLeave(teacher, { kind: "Earned leave", from: far, to: far, halfDay: false, reason: "Short trip" });
  const longer = await requestLeave(teacher, { kind: "Earned leave", from: next, to: nextEnd, halfDay: false, reason: "Conference" });

  const mine = await myLeave(teacher);
  const first = mine.find(l => l.id === short)!;
  assert.deepEqual([first.state, first.half_day, first.classes.map(c => c.id)], ["pending", true, [s1]]);
  assert.deepEqual(await myLeave(as("faculty", "faculty", f.otherInstitution)), []);

  // Denials: the teacher, the principal before the HOD, another department's HOD, another college, an ended HOD seat.
  await assert.rejects(decideLeave(teacher, { leave: short, decision: "approve" }), /unavailable|out of date|can do this/);
  await assert.rejects(decideLeave(principal, { leave: short, decision: "approve" }), /not waiting for the principal/);
  await assert.rejects(decideLeave(as("admin", "hod"), { leave: short, decision: "approve" }), /not in your department/);
  await assert.rejects(decideLeave(as("hod", "hod", f.otherInstitution), { leave: short, decision: "approve" }), /unavailable|out of date|can do this/);
  await assert.rejects(decideLeave(as("principal", "hod"), { leave: short, decision: "approve" }), /unavailable|out of date|can do this/);
  await assert.rejects(decideLeave(hod, { leave: short, decision: "decline" }), /Say why/);
  assert.ok((await leaveQueue(hod)).some(l => l.id === short));
  assert.ok(!(await leaveQueue(as("admin", "hod"))).some(l => l.id === short));

  assert.equal(await decideLeave(hod, { leave: short, decision: "approve" }), "approved");
  assert.equal(await decideLeave(hod, { leave: long, decision: "decline", note: "Exams that week" }), "declined");
  assert.equal(await decideLeave(hod, { leave: longer, decision: "approve" }), "with_principal");
  assert.ok((await leaveQueue(principal)).some(l => l.id === longer));
  assert.equal(await decideLeave(hod, { leave: longer, decision: "approve" }), "with_principal", "a second press of the same answer stands");
  await assert.rejects(decideLeave(hod, { leave: longer, decision: "decline", note: "Changed my mind" }), /already decided/);
  assert.equal(await decideLeave(principal, { leave: longer, decision: "approve", note: "Approved" }), "approved");

  // A teacher who teaches only in another department is not on this head's lists.
  const elsewhere = id.get("elsewhere")!;
  const week = (await departmentLeave(hod, day))!;
  assert.ok(!week.teachers.some(t => t.id === elsewhere), "the absence list names this department's teachers only");
  assert.ok((await departmentLeave(as("admin", "hod"), day))!.teachers.some(t => t.id === elsewhere), "their own head sees them");
  assert.ok(week.week.some(l => l.id === short) && week.teachers.some(t => t.id === id.get("faculty")));
  assert.equal(await departmentLeave(teacher, day), null);
});

test("cover: only free teachers, the substitute is told and may mark that one class while the cover stands", async () => {
  const hod = as("hod", "hod"), sub = as("replacement", "faculty"), teacher = id.get("faculty")!;
  const leave = (await myLeave(as("faculty", "faculty"))).find(l => l.starts_on === day && l.state === "approved")!;
  const s1 = leave.classes[0].id;
  const s2 = await session(A.offering, A.section, teacher, at(day, "04:40", "05:20"));
  // The substitute already teaches B at s2's time, so they are free for s1 only.
  await session(B.offering, B.section, id.get("replacement")!, at(day, "04:50", "05:30"), "published", room2);

  const plan = (await coverPlan(hod, leave.id))!;
  assert.deepEqual(plan.classes.map(c => [c.id, c.free.some(t => t.id === sub.account)]), [[s1, true], [s2, false]]);
  assert.ok(!plan.classes.some(c => c.free.some(t => t.id === id.get("elsewhere"))), "the cover list offers this department's teachers only");
  await assert.rejects(assignCover(hod, { leave: leave.id, session: s1, substitute: id.get("elsewhere")! }), /teacher of your department/);
  assert.equal(await coverPlan(as("admin", "hod"), leave.id), null);
  assert.equal(await coverPlan(sub, leave.id), null);

  await assert.rejects(assignCover(sub, { leave: leave.id, session: s1, substitute: sub.account }), /unavailable|out of date|can do this/);
  await assert.rejects(assignCover(as("admin", "hod"), { leave: leave.id, session: s1, substitute: sub.account }), /can no longer be covered/);
  await assert.rejects(assignCover(as("hod", "hod", f.otherInstitution), { leave: leave.id, session: s1, substitute: sub.account }), /unavailable|out of date|can do this/);
  await assert.rejects(assignCover(as("principal", "hod"), { leave: leave.id, session: s1, substitute: sub.account }), /unavailable|out of date|can do this/);
  await assert.rejects(assignCover(hod, { leave: leave.id, session: s1, substitute: id.get("student")! }), /teacher of your department/);
  await assert.rejects(assignCover(hod, { leave: leave.id, session: s2, substitute: sub.account }), /not free/);
  assert.equal(await assignCover(hod, { leave: leave.id, session: s1, substitute: sub.account }), "Rohan Roy");

  // Drafting a new class for the substitute at the covered time clashes with the cover; another teacher stays free.
  const NIL = "00000000-0000-0000-0000-000000000000";
  const { rows: [{ slot }] } = await owner.query("SELECT slot::text FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, s1]);
  const client = await db.connect();
  try {
    const draft = (faculty: string) => firstClash(client, f.institution, { slots: [slot], section: NIL, faculty, room: NIL, batch: null, skip: [], states: ["draft", "published", "conducted"] });
    const clash = await draft(sub.account);
    assert.deepEqual([clash?.kind, clash?.teacher], ["teacher", "Rohan Roy"]);
    assert.equal(await draft(id.get("principal")!), undefined);
  } finally { client.release(); }

  // The substitute is told, and sees the class; the class's students see who takes it.
  assert.ok((await notifications(sub)).some(n => n.kind === "cover" && n.entity_id === s1));
  assert.ok((await timetable(sub, day, 1)).some(s => s.id === s1));
  assert.ok(!(await timetable(sub, day, 1)).some(s => s.id === s2));
  assert.equal((await timetable(as("student", "student"), day, 1)).find(s => s.id === s1)?.substitute, "Rohan Roy");

  // The class is held (moved into the past here), then the substitute records attendance for it, and only it.
  await owner.query(`UPDATE class_session SET slot=tstzrange(lower(slot)-interval '400 days',upper(slot)-interval '400 days','[)') WHERE institution_id=$1 AND id=ANY($2::uuid[])`,
    [f.institution, [s1, s2]]);
  const mark = (s: Scope, session: string, revision: number) => changeClass(s, { operation: "attendance", session, revision, reason: "",
    marks: [{ student: id.get("student")!, status: "present" }] });
  await assert.rejects(mark(sub, s2, 0), /unavailable|out of date|can do this/);
  await assert.rejects(mark(as("replacement", "faculty", f.otherInstitution), s1, 0), /unavailable|out of date|can do this/);
  await assert.rejects(mark(as("faculty", "faculty"), s1, 0), /covering this class/, "the absent teacher cannot mark a covered class");
  await mark(sub, s1, 0);
  const { rows: [held] } = await owner.query("SELECT state,revision FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, s1]);
  assert.equal(held.state, "conducted");

  // Once the HOD takes the cover back, the substitute can neither see nor correct it.
  await assert.rejects(endCover(as("admin", "hod"), { session: s1 }), /no cover/);
  await endCover(hod, { session: s1 });
  await assert.rejects(changeClass(sub, { operation: "attendance", session: s1, revision: held.revision, reason: "Fix",
    marks: [{ student: id.get("student")!, status: "absent" }] }), /unavailable|out of date|can do this/);
  assert.ok(!(await notifications(sub)).some(n => n.entity_id === s1));
  assert.ok(!(await timetable(sub, day, 1)).some(s => s.id === s1));
  // With the cover ended, the class's own teacher may correct it again.
  await changeClass(as("faculty", "faculty"), { operation: "attendance", session: s1, revision: held.revision, reason: "Back from leave",
    marks: [{ student: id.get("student")!, status: "absent" }] });
});

test("the HOD records a single absence for a teacher of the department", async () => {
  const hod = as("hod", "hod"), date = `${Number(day.slice(0, 4)) + 2}${day.slice(4)}`;
  await assert.rejects(recordAbsence(as("faculty", "faculty"), { teacher: id.get("replacement"), date, halfDay: false }), /unavailable|out of date|can do this/);
  await assert.rejects(recordAbsence(hod, { teacher: id.get("student"), date, halfDay: false }), /teacher of your department/);
  await assert.rejects(recordAbsence(as("admin", "hod"), { teacher: id.get("replacement"), date, halfDay: false }), /teacher of your department/);
  const leave = await recordAbsence(hod, { teacher: id.get("replacement"), date, halfDay: false });
  assert.equal(await recordAbsence(hod, { teacher: id.get("replacement"), date, halfDay: false }), leave, "the same day is recorded once");
  assert.equal((await coverPlan(hod, leave))?.state, "approved");
});

test("term end and holidays: new weekly classes stop and skip; existing ones without attendance are cancelled and never counted", async () => {
  const admin = as("admin", "admin"), hod = as("hod", "hod");
  const ends = (await owner.query("SELECT to_char(current_date+280,'YYYY-MM-DD') AS d")).rows[0].d as string;
  const after_ = (await owner.query("SELECT to_char(current_date+290,'YYYY-MM-DD') AS d")).rows[0].d as string;
  const holiday = (await owner.query("SELECT to_char(current_date+270,'YYYY-MM-DD') AS d")).rows[0].d as string;
  const teacher = id.get("faculty")!;
  const held = await session(T.offering, T.section, teacher, at(after_, "04:00", "04:40"));
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, held, teacher]);
  await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,'present')", [f.institution, held, id.get("student")]);
  await owner.query("UPDATE class_session SET state='conducted' WHERE institution_id=$1 AND id=$2", [f.institution, held]);
  const late = await session(T.offering, T.section, teacher, at(after_, "05:00", "05:40"));
  const draft = await session(T.offering, T.section, teacher, at(after_, "06:00", "06:40"), "draft");
  const onHoliday = await session(T.offering, T.section, teacher, at(holiday, "04:00", "04:40"));

  await assert.rejects(setTermEnd(as("faculty", "faculty"), { term: T.term, ends }), /office or a department head/);
  await assert.rejects(setTermEnd(as("admin", "admin", f.otherInstitution), { term: T.term, ends }), /office or a department head/);
  assert.ok((await termEnds(hod)).some(t => t.id === T.term));
  assert.deepEqual(await termEnds(as("student", "student")), []);
  assert.deepEqual(await setTermEnd(hod, { term: T.term, ends }), { cancelled: 1, removed: 1 });

  const harvest = await addCalendarEntry(admin, { title: `Harvest holiday ${tag}`, kind: "holiday", from: holiday, to: holiday });
  const states = new Map((await owner.query<{ id: string; state: string; change_reason: string | null }>(
    "SELECT id,state,change_reason FROM class_session WHERE institution_id=$1 AND offering_id=$2", [f.institution, T.offering])).rows.map(r => [r.id, r]));
  assert.equal(states.get(held)?.state, "conducted", "a class with attendance is kept");
  assert.deepEqual([states.get(late)?.state, states.get(late)?.change_reason], ["cancelled", "After the term end"]);
  assert.equal(states.has(draft), false);
  assert.deepEqual([states.get(onHoliday)?.state, states.get(onHoliday)?.change_reason], ["cancelled", `Holiday: Harvest holiday ${tag}`]);
  // Cancelled classes have no marks, so only the held class counts.
  const { rows: [standing] } = await owner.query("SELECT present,recorded FROM attendance_standing WHERE institution_id=$1 AND offering_id=$2 AND student_id=$3",
    [f.institution, T.offering, id.get("student")]);
  assert.deepEqual([standing.present, standing.recorded], [1, 1]);

  // New weekly classes: weeks to reach the term end, without the holiday or anything after the term end.
  const start = (await owner.query("SELECT to_char(current_date+256,'YYYY-MM-DD') AS d")).rows[0].d as string;
  assert.equal(await seriesWeeks(db, f.institution, T.offering, start), 4);
  assert.equal(await seriesWeeks(db, f.institution, A.offering, start), 16);
  const weekly = Array.from({ length: 6 }, (_, n) => (owner.query("SELECT to_char($1::date+$2*7,'YYYY-MM-DD') AS d", [start, n])));
  const dates = (await Promise.all(weekly)).map(r => r.rows[0].d as string);
  const kept = await usableSlots(db, f.institution, T.offering, dates.map(d => at(d, "04:00", "04:40")));
  assert.deepEqual(kept.length, dates.filter(d => d <= ends && d !== holiday).length);
  assert.ok(dates.includes(holiday), "the holiday falls on one of these weekly dates");

  // Withdrawing the holiday restores nothing; the office is shown which classes it had cancelled.
  assert.equal((await withdrawnHolidayClasses(admin)).some(h => h.id === harvest), false);
  await withdrawCalendarEntry(admin, harvest);
  assert.equal((await owner.query("SELECT state FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, onHoliday])).rows[0].state, "cancelled");
  const shown = (await withdrawnHolidayClasses(admin)).find(h => h.id === harvest);
  assert.deepEqual(shown?.classes.map(c => [c.id, c.starts]), [[onHoliday, `${holiday} 04:00`]]);
  for (const who of [as("faculty", "faculty"), as("student", "student"), as("admin", "admin", f.otherInstitution)])
    assert.equal((await withdrawnHolidayClasses(who)).some(h => h.id === harvest), false);
});
