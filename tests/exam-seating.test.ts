// covers: AD-029, AD-009, SA-015, SA-016, LE-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { WorkflowError } from "../lib/assignments";
import { notifications } from "../lib/automation";
import { db } from "../lib/db";
import * as seating from "../lib/exam-seating";
import { addSittings, bringUpToDate, copySeating, draftSeating, makeSeating, myRooms, parseSeats, placeStudent, publishSeating, recordInRoom, releaseSeat, removeSeatingRoom,
  roomSheet, saveSeatingRoom, seatingHome, seatingPlan, setEasySeat, setInvigilators, withdrawSeating } from "../lib/exam-seating";
import { cancelExam, changeSitting, draftExam, publishExam, recordRegistration } from "../lib/exams";
import { demoEmail, fixtures, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { at, clearSeatingFixture, seatingFixture, type SeatingFixture } from "./exam-seating-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, as = new Map<string, Scope>();
let x: SeatingFixture, admin: Scope, second: Scope;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) => assert.rejects(async () => run(), (e: unknown) => {
  assert.ok(e instanceof WorkflowError || (e as Error).name === "ZodError", String(e));
  if (pattern) assert.match((e as Error).message, pattern);
  return true;
});
const student = (account: string): Scope => ({ institution: i, account, role: "student" }), teacher = (account: string): Scope => ({ institution: i, account, role: "faculty" });
/** Alternate exam slots so that no test's plan overlaps another's. */
let slot = 20;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : i });
  }
  x = await seatingFixture(owner);
  admin = as.get("admin")!;
  // The second person: a teacher who holds the exam-cell duty.
  second = teacher(x.teachers[3]);
  await owner.query("INSERT INTO delegation (institution_id,duty,delegate_id,reason,granted_by,expires_at) VALUES ($1,'exam_cell',$2,'Fictional exam cell',$3,now()+interval '30 days')", [i, second.account, admin.account]);
});
after(async () => {
  await clearSeatingFixture(owner, x);
  await Promise.all([db.end(), owner.end()]);
});

/** What a student sees for the exams of the running test (earlier tests leave theirs behind). */
let current: string[] = [];
const mySeats = async (scope: Scope) => (await seating.mySeats(scope)).filter(s => current.includes(s.sitting_id));
/** Two published exams at one time. Their own rooms and invigilators are hall 1 and 2, teachers 1 and 2. */
async function sittings(days = slot++, kind: "internal" | "external" = "internal") {
  const ids: string[] = [];
  for (const n of [0, 1]) {
    const exam = await draftExam(admin, { offering: x.offerings[n], kind, title: `Paper ${n + 1}`, start: at(days, 10), end: at(days, 12), room: x.rooms[n], invigilator: x.teachers[n], source: "Fictional circular" });
    await publishExam(admin, { exam, revision: 1 });
    ids.push(exam);
  }
  return current = ids;
}
const revision = async (plan: string) => (await owner.query<{ revision: number }>("SELECT revision FROM exam_seating_plan WHERE id=$1", [plan])).rows[0].revision;
const on = async (plan: string) => ({ plan, revision: await revision(plan) });
const grid = { rows: 5, perRow: 6, easy: [1, 2, 3, 4, 5, 6].map(seat => ({ row: 1, seat })) };
/** A draft by the office with hall 1 (or another), its invigilator and the seating made. */
async function ready(exams: string[], hall = 0, layout: { rows: number; perRow: number } = grid) {
  const plan = await draftSeating(admin, { sittings: exams });
  await saveSeatingRoom(admin, { ...await on(plan), room: x.rooms[hall], ...layout });
  await makeSeating(admin, await on(plan));
  await setInvigilators(admin, { ...await on(plan), room: x.rooms[hall], people: [x.teachers[hall]] });
  return plan;
}
const publish = async (plan: string) => publishSeating(second, await on(plan));
const seatsOf = async (plan: string) => new Map((await owner.query<{ student_id: string; seat: string }>("SELECT student_id,room_id||'|'||row_no||'|'||seat_no AS seat FROM exam_seat WHERE plan_id=$1", [plan])).rows.map(r => [r.student_id, r.seat]));
const alerts = async (plan: string) => (await owner.query<{ recipient_id: string; title: string }>("SELECT recipient_id,title FROM notification WHERE institution_id=$1 AND kind='exam_seat' AND entity_id=$2", [i, plan])).rows;
const reasons = async (plan: string) => (await seatingPlan(admin, plan))!.problems.block;
/** Moves an exam and its plan to now, as the database owner, so the day itself can be tested. */
async function startNow(plan: string) {
  await owner.query("UPDATE exam_seating_plan SET slot=tstzrange(now()-interval '10 minutes',now()+interval '2 hours','[)') WHERE id=$1", [plan]);
  await owner.query("UPDATE exam_sitting SET slot=tstzrange(now()-interval '10 minutes',now()+interval '2 hours','[)') WHERE id IN (SELECT sitting_id FROM exam_seating_sitting WHERE plan_id=$1)", [plan]);
  await owner.query("UPDATE exam_sitting e SET slot=s.slot FROM exam_seating_sitting s WHERE s.plan_id=$1 AND s.sitting_id=e.id", [plan]);
}
async function finish(plan: string) {   // frees the rooms and people for the next test that uses today
  await owner.query("UPDATE exam_seating_plan SET state='withdrawn',withdrawn_at=now(),withdrawn_by=prepared_by,withdraw_reason='Test over' WHERE id=$1", [plan]);
  await owner.query("UPDATE exam_sitting SET state='cancelled' WHERE id IN (SELECT sitting_id FROM exam_seating_sitting WHERE plan_id=$1)", [plan]);
}

test("only the exam cell of this college prepares a plan, for published exams at one time", async () => {
  const exams = await sittings();
  for (const alias of ["faculty", "hod", "principal", "student", "tenant"]) await rejects(() => draftSeating(as.get(alias)!, { sittings: exams }));
  await rejects(() => draftSeating({ ...admin, institution: fixtures.otherInstitution }, { sittings: exams }), /unavailable/);
  const later = await sittings();
  await rejects(() => draftSeating(admin, { sittings: [exams[0], later[1]] }), /same start and finish/);
  const unpublished = await draftExam(admin, { offering: x.offerings[0], kind: "internal", title: "Draft", start: at(slot, 10), end: at(slot, 12), room: x.rooms[0], invigilator: x.teachers[0] });
  await rejects(() => draftSeating(admin, { sittings: [unpublished] }), /published exams/);
  await rejects(() => draftSeating(admin, { sittings: [] }), /at least one exam/);
  // The same form sent twice at once makes one plan.
  const twice = await Promise.allSettled([draftSeating(admin, { sittings: [exams[0]] }), draftSeating(admin, { sittings: [exams[0]] })]);
  assert.deepEqual(twice.map(t => t.status).sort(), ["fulfilled", "rejected"]);
  const plan = (twice.find(t => t.status === "fulfilled") as PromiseFulfilledResult<string>).value;
  await addSittings(admin, { ...await on(plan), sittings: [exams[1]] });
  await rejects(async () => addSittings(admin, { ...await on(plan), sittings: [later[0]] }), /one time/);
  await rejects(() => saveSeatingRoom(admin, { plan, revision: 1, room: x.rooms[0], ...grid }), /changed since you opened it/);
  await rejects(async () => saveSeatingRoom(as.get("hod")!, { ...await on(plan), room: x.rooms[0], ...grid }), /unavailable/);
  for (const alias of ["faculty", "hod", "principal", "student", "tenant"]) assert.equal(await seatingPlan(as.get(alias)!, plan), null, alias);
  assert.equal(await seatingPlan({ ...admin, institution: fixtures.otherInstitution }, plan), null);
  assert.equal(await seatingHome(as.get("student")!), null);
  assert.ok((await seatingHome(second))!.plans.some(p => p.id === plan && p.state === "draft"));
  for (const alias of ["principal", "hod"]) assert.ok(!(await seatingHome(as.get(alias)!))!.plans.some(p => p.id === plan), `${alias} does not see drafts`);
  await withdrawSeating(admin, { ...await on(plan), reason: "Not needed" });
});

test("rooms never hold more than their recorded number of seats, and the edge fits exactly", async () => {
  const exams = await sittings(), plan = await draftSeating(admin, { sittings: exams });
  const save = async (more: object) => saveSeatingRoom(admin, { ...await on(plan), room: x.rooms[2], rows: 3, perRow: 4, ...more });
  await rejects(() => save({ rows: 13, perRow: 1 }), /recorded with 12 seats, but this gives 13/);
  await rejects(() => save({ unusable: [{ row: 4, seat: 1 }] }), /outside/);
  await rejects(() => save({ rows: 0 }), /number of rows/);
  await rejects(async () => saveSeatingRoom(admin, { ...await on(plan), room: randomUUID(), ...grid }), /room of this college/);
  await save({ rows: 13, unusable: Array.from({ length: 40 }, (_, n) => ({ row: 4 + Math.floor(n / 4), seat: n % 4 + 1 })) });
  await rejects(async () => makeSeating(admin, await on(plan)), /20 students need a seat, but these rooms have 12/);
  // Eight more seats: exactly enough.
  await saveSeatingRoom(admin, { ...await on(plan), room: x.rooms[1], rows: 2, perRow: 4 });
  await makeSeating(admin, await on(plan));
  assert.equal((await seatsOf(plan)).size, 20);
  // The list counts neighbours in SQL and the plan page in the layout module; put students badly on purpose and compare.
  for (const [n, id] of x.students[0].slice(0, 4).entries()) await placeStudent(admin, { ...await on(plan), student: id, room: x.rooms[2], row: 1 + Math.floor(n / 2), seat: 1 + n % 2 });
  const [detail, row] = [(await seatingPlan(admin, plan))!, (await seatingHome(admin))!.plans.find(p => p.id === plan)!];
  assert.deepEqual([row.beside, row.behind], [detail.beside, detail.behind]);
  assert.ok(row.beside >= 2 && row.behind >= 2);
  // The database refuses too, whoever writes: a seat that is not there, one taken twice, and too many seats for the room.
  const [a, b] = x.students[0];
  await assert.rejects(owner.query("UPDATE exam_seat SET room_id=$2,row_no=9,seat_no=1 WHERE plan_id=$1 AND student_id=$3", [plan, x.rooms[1], a]), /not usable/);
  await assert.rejects(owner.query("UPDATE exam_seat s SET room_id=o.room_id,row_no=o.row_no,seat_no=o.seat_no FROM exam_seat o WHERE s.plan_id=$1 AND s.student_id=$2 AND o.plan_id=$1 AND o.student_id=$3", [plan, a, b]), /exam_seat_once/);
  await assert.rejects(owner.query("UPDATE exam_seating_room SET rows_count=20 WHERE plan_id=$1 AND room_id=$2", [plan, x.rooms[1]]), /exam_seating_room_capacity/);
  await assert.rejects(db.query("UPDATE exam_seat SET live=true WHERE plan_id=$1", [plan]), /permission denied/);
  await assert.rejects(db.query("DELETE FROM exam_room_record"), /permission denied/);
  // The record of the room says fewer seats by the time of publishing.
  await setInvigilators(admin, { ...await on(plan), room: x.rooms[2], people: [x.teachers[2]] });
  await setInvigilators(admin, { ...await on(plan), room: x.rooms[1], people: [x.teachers[1]] });
  await owner.query("UPDATE campus_resource SET capacity=11 WHERE id=$1", [x.rooms[2]]);
  await rejects(() => publish(plan), /recorded with 11 seats, but 12 students sit there/);
  await owner.query("UPDATE campus_resource SET capacity=12 WHERE id=$1", [x.rooms[2]]);
  await publish(plan);
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("a second person publishes; each student then sees only their own seat and each invigilator only their own room", async () => {
  const exams = await sittings(), plan = await ready(exams);
  const before = (await seatingPlan(admin, plan))!;
  assert.deepEqual([before.beside, before.behind, before.seats.length], [0, 0, 20], "two papers of ten in thirty seats: nobody near their own paper");
  assert.deepEqual(before.problems.block, []);
  const [asha, bela] = x.students[0], me = student(asha);
  assert.deepEqual(await mySeats(me), [], "nothing is shown before publishing");
  assert.deepEqual(await myRooms(teacher(x.teachers[0])), []);
  assert.equal(await roomSheet(teacher(x.teachers[0]), plan, x.rooms[0]), null);
  await rejects(async () => publishSeating(admin, await on(plan)), /somebody else in the exam cell or the office must check/);
  await rejects(async () => publishSeating(as.get("principal")!, await on(plan)), /unavailable/);
  const { told } = await publish(plan);
  assert.equal(told, 20);
  await rejects(async () => publishSeating(second, { plan, revision: await revision(plan) }), /already changed/);

  const mine = await mySeats(me), stored = (await owner.query("SELECT row_no,seat_no FROM exam_seat WHERE plan_id=$1 AND student_id=$2", [plan, asha])).rows[0];
  assert.deepEqual(mine.map(s => [s.sitting_id, s.ready, s.row, s.seat]), [[exams[0], true, stored.row_no, stored.seat_no]]);
  assert.deepEqual(Object.keys(mine[0]).sort(), ["location", "ready", "room", "row", "seat", "sitting_id"], "no name and no other student in what a student gets");
  assert.notDeepEqual((await mySeats(student(bela)))[0], mine[0]);
  // A student cannot open the plan, a room or another college's seats.
  assert.equal(await seatingPlan(me, plan), null);
  assert.equal(await roomSheet(me, plan, x.rooms[0]), null);
  assert.deepEqual(await mySeats({ ...me, institution: fixtures.otherInstitution }), []);
  assert.deepEqual(await mySeats(as.get("tenant")!), []);
  // Somebody who claims another role with this account gets nothing either.
  assert.equal(await roomSheet({ ...me, role: "faculty" }, plan, x.rooms[0]), null);

  const sheet = (await roomSheet(teacher(x.teachers[0]), plan, x.rooms[0]))!;
  assert.equal(sheet.seats.length, 20);
  assert.ok(!/usn|easy|email/i.test(JSON.stringify(Object.keys(sheet.seats[0]))));
  for (const other of [teacher(x.teachers[1]), as.get("hod")!, as.get("principal")!, as.get("faculty")!]) assert.equal(await roomSheet(other, plan, x.rooms[0]), null);
  assert.deepEqual((await myRooms(teacher(x.teachers[0]))).map(r => [r.plan, r.students]), [[plan, 20]]);
  // Leadership: totals without names.
  for (const alias of ["principal", "hod"]) {
    const row = (await seatingHome(as.get(alias)!))!.plans.find(p => p.id === plan)!;
    assert.deepEqual([row.students, row.rooms, row.beside, row.needs_check], [20, 1, 0, false], alias);
    assert.ok(!JSON.stringify(row).includes("Fictional student"));
  }
  // One alert each, in the app, and only while the plan stands.
  const sent = await alerts(plan);
  assert.equal(sent.filter(n => n.title.startsWith("Your seat is ready")).length, 20);
  assert.deepEqual(sent.filter(n => n.title.startsWith("You are looking after")).map(n => n.recipient_id), [x.teachers[0]]);
  assert.equal((await notifications(me)).filter(n => n.kind === "exam_seat" && n.entity_id === plan).length, 1);
  assert.ok(!(await notifications(as.get("student")!)).some(n => n.entity_id === plan));
  await rejects(async () => withdrawSeating(as.get("hod")!, { ...await on(plan), reason: "x" }));
  await withdrawSeating(admin, { ...await on(plan), reason: "New rooms" });
  assert.deepEqual((await mySeats(me)).map(s => [s.ready, s.room, s.row]), [[false, null, null]], "the student is told it is being changed, not the old seat");
  assert.ok(!(await notifications(me)).some(n => n.entity_id === plan));
});

test("when nobody else can check, one person may publish with a note that is kept", async () => {
  const plan = await ready(await sittings());
  await owner.query("UPDATE delegation SET revoked_at=now(),revoked_by=$2 WHERE delegate_id=$1", [second.account, admin.account]);
  const others = (await owner.query<{ account_id: string }>("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND role='admin' AND ended_at IS NULL AND account_id<>$2 RETURNING account_id", [i, admin.account])).rows.map(r => r.account_id);
  try {
    await rejects(async () => publishSeating(admin, await on(plan)), /short note/);
    await publishSeating(admin, { ...await on(plan), note: "Checked against the printed roll list" });
  } finally {
    await owner.query("UPDATE delegation SET revoked_at=NULL,revoked_by=NULL WHERE delegate_id=$1", [second.account]);
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND role='admin' AND account_id=ANY($2)", [i, others]);
  }
  assert.equal((await seatingPlan(second, plan))!.approval_note, "Checked against the printed roll list");
  await assert.rejects(owner.query("UPDATE exam_seating_plan SET approval_note=NULL WHERE id=$1", [plan]), /exam_seating_second_person/);
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("two people publishing at once publish once, and two plans cannot share a room or an invigilator", async () => {
  const exams = await sittings();
  const one = await ready([exams[0]], 2, { rows: 3, perRow: 4 });
  const race = await Promise.allSettled([publish(one), publish(one)]);
  assert.deepEqual(race.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  assert.equal((await alerts(one)).length, 11, "ten students and one invigilator, one alert each");
  // The second plan at the same time wants the same hall and the same teacher.
  const two = await draftSeating(admin, { sittings: [exams[1]] });
  await saveSeatingRoom(admin, { ...await on(two), room: x.rooms[2], rows: 3, perRow: 4 });
  await makeSeating(admin, await on(two));
  await rejects(async () => setInvigilators(admin, { ...await on(two), room: x.rooms[2], people: [x.teachers[2]] }), /in another seating plan at this time/);
  await setInvigilators(admin, { ...await on(two), room: x.rooms[2], people: [x.teachers[1]] });
  await rejects(() => publish(two), /Seating hall .* 3 is in another seating plan at this time/);
  assert.ok((await seatingPlan(admin, two))!.options.find(o => o.id === x.rooms[2])!.taken);
  // The database itself keeps them apart, whatever the application checked.
  await assert.rejects(owner.query("UPDATE exam_seating_plan SET state='published',published_by=$2,published_at=now() WHERE id=$1", [two, second.account]), /exam_seating_room_overlap/);
  await removeSeatingRoom(admin, { ...await on(two), room: x.rooms[2] });
  await saveSeatingRoom(admin, { ...await on(two), room: x.rooms[1], rows: 4, perRow: 6 });
  await makeSeating(admin, await on(two));
  await setInvigilators(admin, { ...await on(two), room: x.rooms[1], people: [x.teachers[1]] });
  await publish(two);
  await assert.rejects(owner.query("UPDATE exam_seating_invigilator SET account_id=$2 WHERE plan_id=$1", [two, x.teachers[2]]), /exam_seating_invigilator_overlap/);
  // A later exam cannot take a room or a person a published plan is using.
  const third = await draftExam(admin, { offering: fixtures.otherOffering, kind: "internal", title: "Other", start: at(slot - 1, 11), end: at(slot - 1, 13), room: x.rooms[2], invigilator: x.teachers[3] });
  await rejects(() => publishExam(admin, { exam: third, revision: 1 }), /seating plan uses the room/);
  const fourth = await draftExam(admin, { offering: fixtures.otherOffering, kind: "internal", title: "Other", start: at(slot - 1, 11), end: at(slot - 1, 13), room: x.rooms[3], invigilator: x.teachers[2] });
  await rejects(() => publishExam(admin, { exam: fourth, revision: 1 }), /looks after a room in a published seating plan/);
  for (const plan of [one, two]) await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("rooms and invigilators are checked against classes, bookings, leave, other exams and roles", async () => {
  const day = slot, exams = await sittings(), plan = await ready(exams);
  const span = "tstzrange($3::timestamp AT TIME ZONE 'Asia/Kolkata',$4::timestamp AT TIME ZONE 'Asia/Kolkata')", times = [at(day, 11), at(day, 13)];
  const put = async (person: string) => setInvigilators(admin, { ...await on(plan), room: x.rooms[0], people: [person] });
  const addClass = (room: string, person: string, pending: string | null = null) => owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,teacher_pending)
    SELECT o.institution_id,gen_random_uuid(),o.id,o.section_id,$5,$6,${span},'published',$5,now(),$7 FROM offering o WHERE o.institution_id=$1 AND o.id=$2`, [i, fixtures.otherOffering, ...times, person, room, pending]);
  const clear = () => owner.query("DELETE FROM class_session WHERE institution_id=$1 AND (faculty_id=ANY($2) OR room_id=ANY($3))", [i, x.teachers, x.rooms]);
  await rejects(() => put(as.get("student")!.account), /current teachers/);
  await rejects(() => put(as.get("tenant")!.account), /current teachers/);
  await rejects(() => put(randomUUID()), /current teachers/);

  await addClass(x.rooms[2], x.teachers[2]);
  await rejects(() => put(x.teachers[2]), /teaches a class at this time/);
  await clear(); await addClass(x.rooms[2], x.teachers[2], "Named teacher without an account");
  await put(x.teachers[2]);   // a stand-in for a teacher without an account is not teaching
  await clear();
  await owner.query(`INSERT INTO staff_leave (institution_id,account_id,department_id,kind,starts_on,ends_on,reason,needs_principal,state,requested_by,hod_by,hod_at)
    VALUES ($1,$2,$3,'Casual leave',$4::date,$4::date,'Fictional private reason',false,'approved',$2,$5,now())`, [i, x.teachers[2], fixtures.department, at(day, 0).slice(0, 10), as.get("hod")!.account]);
  assert.ok((await reasons(plan)).some(r => /is on approved leave that day/.test(r)), "leave approved after they were chosen is found");
  assert.ok(!JSON.stringify(await seatingPlan(admin, plan)).includes("Fictional private reason"));
  await rejects(() => publish(plan), /approved leave/);
  await rejects(() => put(x.teachers[2]), /approved leave/);
  await owner.query("DELETE FROM staff_leave WHERE account_id=$1", [x.teachers[2]]);
  await put(x.teachers[2]);

  // Another exam at an overlapping time, outside this plan.
  await owner.query(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
    SELECT o.institution_id,o.id,o.section_id,'internal','Other exam',${span},$5,$6,'published',$6,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$2`, [i, fixtures.otherOffering, ...times, x.rooms[2], x.teachers[2]]);
  await rejects(() => publish(plan), /looks after another exam at this time/);
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND room_id=$2", [i, x.rooms[2]]);

  await addClass(x.rooms[0], as.get("replacement")!.account);
  await rejects(() => publish(plan), /has a class at this time/);
  await clear();
  const booking = await owner.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,state,decided_by,reason) VALUES ($1,$2,$5,'Fictional talk',${span},'approved',$5,'ok') RETURNING id`, [i, x.rooms[0], ...times, admin.account]);
  await rejects(() => publish(plan), /is booked at this time/);
  await owner.query("DELETE FROM facility_booking WHERE id=$1", [booking.rows[0].id]);

  // Teaching the paper is only pointed out.
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, x.offerings[0], x.teachers[2]]);
  const state = (await seatingPlan(admin, plan))!.problems;
  assert.deepEqual(state.block, []);
  assert.ok(state.warn.some(w => /teaches Fictional course/.test(w)));
  // A teacher who leaves the college.
  await owner.query("UPDATE membership SET ended_at=now() WHERE account_id=$1", [x.teachers[2]]);
  await rejects(() => publish(plan), /is not a current teacher here/);
  await owner.query("UPDATE membership SET ended_at=NULL WHERE account_id=$1", [x.teachers[2]]);
  await setInvigilators(admin, { ...await on(plan), room: x.rooms[0], people: [] });
  await rejects(() => publish(plan), /has no invigilator/);
  await put(x.teachers[2]);
  await publish(plan);
  // A class placed in the hall afterwards shows on the published plan.
  await addClass(x.rooms[0], as.get("replacement")!.account);
  assert.deepEqual((await reasons(plan)).map(r => r.replace(/^Seating hall \S+ 1 /, "")), ["has a class at this time."]);
  assert.equal((await seatingHome(as.get("principal")!))!.plans.find(p => p.id === plan)!.needs_check, true);
  await clear();
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("easy-to-reach seats are honoured, and only the exam cell knows who has the mark", async () => {
  const last = x.students[1].at(-1)!;
  for (const alias of ["faculty", "hod", "principal", "student", "tenant"]) await rejects(() => setEasySeat(as.get(alias)!, { student: last, needed: true }), /unavailable/);
  await rejects(() => setEasySeat(admin, { student: x.teachers[0], needed: true }), /current student/);
  await rejects(() => setEasySeat(admin, { student: as.get("tenant")!.account, needed: true }), /current student/);
  await setEasySeat(admin, { student: last, needed: true });
  await setEasySeat(admin, { student: last, needed: true });
  assert.equal((await owner.query("SELECT 1 FROM exam_easy_seat WHERE student_id=$1", [last])).rowCount, 1);
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND action='exam_seating.easy_seats_changed' AND (subject_id IS NOT NULL OR entity_id<>$1)", [i])).rowCount, 0, "the history never names the student");
  const plan = await ready(await sittings());
  const seat = async (id: string) => (await owner.query("SELECT row_no,seat_no,fixed FROM exam_seat WHERE plan_id=$1 AND student_id=$2", [plan, id])).rows[0];
  assert.equal((await seat(last)).row_no, 1);
  await rejects(async () => placeStudent(admin, { ...await on(plan), student: last, room: x.rooms[0], row: 5, seat: 6 }), /easy-to-reach/);
  await saveSeatingRoom(admin, { ...await on(plan), room: x.rooms[0], ...grid, easy: [{ row: 5, seat: 6 }] });
  assert.ok((await reasons(plan)).some(r => /1 student needs an easy-to-reach seat and does not have one/.test(r)));
  await rejects(() => publish(plan), /easy-to-reach/);
  await bringUpToDate(admin, await on(plan));
  assert.deepEqual([(await seat(last)).row_no, (await seat(last)).seat_no], [5, 6]);
  await setEasySeat(admin, { student: x.students[0][0], needed: true });
  await rejects(async () => makeSeating(admin, await on(plan)), /2 students need an easy-to-reach seat, but only 1 is free/);
  await setEasySeat(admin, { student: x.students[0][0], needed: false });
  await bringUpToDate(admin, await on(plan));
  await setInvigilators(admin, { ...await on(plan), room: x.rooms[0], people: [x.teachers[0]] });
  await publish(plan);
  assert.ok(!/easy/i.test(JSON.stringify(await roomSheet(teacher(x.teachers[0]), plan, x.rooms[0]))), "the invigilator's list does not show it");
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
  await setEasySeat(admin, { student: last, needed: false });
});

test("a seat set by hand stays when the seating is made again, and two students can change places", async () => {
  const plan = await ready(await sittings()), before = await seatsOf(plan);
  const [a, b] = x.students[0], [, row, seat] = before.get(b)!.split("|").map(Number);
  await placeStudent(admin, { ...await on(plan), student: a, room: x.rooms[0], row, seat });
  const swapped = await seatsOf(plan);
  assert.deepEqual([swapped.get(a), swapped.get(b)], [before.get(b), before.get(a)]);
  await rejects(async () => placeStudent(admin, { ...await on(plan), student: b, room: x.rooms[0], row, seat }), /by hand/);
  await rejects(async () => placeStudent(admin, { ...await on(plan), student: b, room: x.rooms[0], row: 6, seat: 1 }), /not in use/);
  await rejects(async () => placeStudent(admin, { ...await on(plan), student: as.get("student")!.account, room: x.rooms[0], row: 5, seat: 6 }), /not writing/);
  await makeSeating(admin, await on(plan));
  assert.equal((await seatsOf(plan)).get(a), before.get(b));
  await releaseSeat(admin, { ...await on(plan), student: a });
  await makeSeating(admin, await on(plan));
  assert.deepEqual(await seatsOf(plan), before, "the same records give the same seats");
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("changes after publishing are named exactly; a late student gets a free seat and nobody else is told", async () => {
  const day = slot, exams = await sittings(), plan = await ready(exams);
  await publish(plan);
  const first = await seatsOf(plan), gone = x.students[0][3], late = await x.person("student", `Fictional student ${x.tag} late`);
  x.students[1].push(late);
  await owner.query("UPDATE roster SET ended_at=now() WHERE offering_id=$1 AND account_id=$2", [x.offerings[0], gone]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, x.offerings[1], late]);
  assert.deepEqual(await reasons(plan), [`1 student has no seat: Fictional student ${x.tag} late.`, `1 student with a seat is no longer writing these papers: Fictional student ${x.tag} 1-04.`]);
  assert.deepEqual(await mySeats(student(gone)), []);
  await rejects(async () => bringUpToDate(as.get("faculty")!, await on(plan)));
  const target = await on(plan), both = await Promise.allSettled([bringUpToDate(admin, target), bringUpToDate(second, target)]);
  assert.deepEqual(both.map(r => r.status).sort(), ["fulfilled", "rejected"], "the same update sent twice happens once");
  const now = await seatsOf(plan);
  assert.deepEqual([now.has(gone), now.has(late), now.size], [false, true, 20]);
  for (const [id, seat] of first) if (id !== gone) assert.equal(now.get(id), seat, "nobody else moved");
  assert.equal((await mySeats(student(late)))[0].ready, true);
  const sent = await alerts(plan);
  assert.equal(sent.length, 22); assert.equal(sent.filter(n => n.recipient_id === late).length, 1);
  assert.deepEqual(await reasons(plan), []);

  // One exam moves: its students are told to wait, and the reason says so.
  const { rows: [{ revision: examRevision }] } = await owner.query("SELECT revision FROM exam_sitting WHERE id=$1", [exams[1]]);
  await changeSitting(admin, { exam: exams[1], revision: examRevision, reason: "Hall repair", start: at(day, 14), end: at(day, 16) });
  assert.ok((await reasons(plan)).some(r => /Paper 2 moved to another time\./.test(r)));
  assert.equal((await mySeats(student(late)))[0].ready, false);
  assert.equal((await mySeats(student(x.students[0][0])))[0].ready, true);
  // The other is cancelled: nothing is left to seat.
  await cancelExam(admin, { exam: exams[0], reason: "Fictional reason" });
  assert.ok((await reasons(plan)).some(r => /Paper 1 was cancelled\./.test(r)));
  assert.deepEqual(await mySeats(student(x.students[0][0])), []);
  await rejects(async () => bringUpToDate(admin, await on(plan)), /Every exam in this plan was cancelled or moved/);
  await withdrawSeating(admin, { ...await on(plan), reason: "Both changed" });
  await owner.query("UPDATE roster SET ended_at=NULL WHERE offering_id=$1 AND account_id=$2", [x.offerings[0], gone]);
  await owner.query("DELETE FROM roster WHERE offering_id=$1 AND account_id=$2", [x.offerings[1], late]);
});

test("a changed copy replaces the plan only when published, and tells only students whose seat changed", async () => {
  const exams = await sittings(), plan = await ready(exams);
  await publish(plan);
  const copy = await copySeating(admin, await on(plan));
  assert.equal(await copySeating(second, await on(plan)), copy, "a second press opens the same copy");
  const [a, b] = [x.students[0][0], x.students[0][1]], old = await seatsOf(plan), [, row, seat] = old.get(b)!.split("|").map(Number);
  await placeStudent(admin, { ...await on(copy), student: a, room: x.rooms[0], row, seat });
  const seen = async (id: string) => { const [s] = await mySeats(student(id)); return `${x.rooms[0]}|${s.row}|${s.seat}`; };
  assert.equal(await seen(a), old.get(a), "the published plan stays in use");
  await rejects(async () => publishSeating(admin, await on(copy)), /somebody else/);
  assert.equal((await publish(copy)).told, 2);
  assert.equal(await seen(a), old.get(b));
  assert.deepEqual((await alerts(copy)).map(n => [n.recipient_id, n.title.startsWith("Your seat changed")]).sort(), [[a, true], [b, true]].sort());
  assert.equal((await seatingPlan(admin, plan))!.state, "withdrawn");
  assert.equal((await owner.query("SELECT 1 FROM exam_seating_sitting WHERE sitting_id=$1 AND live", [exams[0]])).rowCount, 1);
  // If the published plan was withdrawn in the meantime, everybody was told to wait, so everybody is told their seat.
  const again = await copySeating(admin, await on(copy));
  await withdrawSeating(admin, { ...await on(copy), reason: "Hall closed" });
  assert.equal((await publish(again)).told, 20);
  await withdrawSeating(admin, { ...await on(again), reason: "Test over" });
});

test("a student recorded as not eligible has no seat until that record changes", async () => {
  const exams = await sittings(slot++, "external"), no = x.students[0][2];
  await recordRegistration(admin, { sitting: exams[0], students: [no], status: "not_eligible", note: "Fictional" });
  const plan = await ready(exams);
  assert.deepEqual([(await seatsOf(plan)).has(no), (await seatsOf(plan)).size], [false, 19]);
  await recordRegistration(admin, { sitting: exams[0], students: [no], status: "registered" });
  assert.ok((await reasons(plan)).some(r => /1 student has no seat/.test(r)));
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("on the day the room's own invigilator records absences and notes, which can only be added to", async () => {
  const plan = await ready(await sittings()), room = x.rooms[0], mine = teacher(x.teachers[0]), [a] = x.students[0];
  await publish(plan);
  await rejects(() => recordInRoom(mine, { plan, room, kind: "absent", student: a }), /one hour before/);
  await startNow(plan);
  try {
    for (const who of [teacher(x.teachers[1]), admin, second, as.get("principal")!, student(a), { ...mine, institution: fixtures.otherInstitution }]) await rejects(() => recordInRoom(who, { plan, room, kind: "absent", student: a }), /Only the invigilator/);
    await rejects(() => recordInRoom(mine, { plan, room, kind: "absent", student: as.get("student")!.account }), /does not sit in your room/);
    await Promise.all([1, 2, 3].map(() => recordInRoom(mine, { plan, room, kind: "absent", student: a })));
    const count = async () => (await owner.query("SELECT 1 FROM exam_room_record WHERE plan_id=$1", [plan])).rowCount;
    assert.equal(await count(), 1, "pressing three times records it once");
    assert.equal((await roomSheet(mine, plan, room))!.seats.find(s => s.student_id === a)!.absent, true);
    await recordInRoom(mine, { plan, room, kind: "present", student: a });
    assert.equal((await roomSheet(admin, plan, room))!.seats.find(s => s.student_id === a)!.absent, false);
    assert.equal(await count(), 2, "the first entry stays");
    await rejects(() => recordInRoom(mine, { plan, room, kind: "incident", note: " " }), /short note/);
    for (let n = 0; n < 2; n++) await recordInRoom(mine, { plan, room, kind: "incident", note: "Lights went off for five minutes." });
    assert.deepEqual((await roomSheet(admin, plan, room))!.notes.map(n => n.note), ["Lights went off for five minutes."]);
    assert.equal((await roomSheet(mine, plan, room))!.notes.length, 1);
    // A second invigilator of the room sees who is absent, not the first one's note.
    await owner.query("INSERT INTO exam_seating_invigilator (institution_id,plan_id,account_id,room_id,slot,live) SELECT institution_id,id,$2,$3,slot,live FROM exam_seating_plan WHERE id=$1", [plan, x.teachers[1], room]);
    assert.deepEqual((await roomSheet(teacher(x.teachers[1]), plan, room))!.notes, []);
    await assert.rejects(db.query("UPDATE exam_room_record SET note='x' WHERE plan_id=$1", [plan]), /permission denied/);
    await rejects(async () => withdrawSeating(admin, { ...await on(plan), reason: "Too late" }), /has started/);
    await rejects(async () => copySeating(admin, await on(plan)), /has started/);
  } finally { await finish(plan); }
});

test("seats are typed as row-seat", () => {
  assert.deepEqual(parseSeats(" 2-3, 4 - 1\n"), [{ row: 2, seat: 3 }, { row: 4, seat: 1 }]);
  assert.deepEqual(parseSeats(""), []);
  assert.throws(() => parseSeats("B4"), /row-seat/);
});
