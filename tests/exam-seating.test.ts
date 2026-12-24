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
import { academicSnapshot } from "../lib/academic-snapshot";
import { changeClass } from "../lib/academic-day";
import { calendar } from "../lib/calendar";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { changeClub } from "../lib/clubverse";
import { decideBooking } from "../lib/operations";
import { changeResource } from "../lib/resource-booking";
import { addSittings, bringUpToDate, changeInvigilators, copySeating, draftSeating, makeSeating, myRooms, parseSeats, placeStudent, publishSeating, recordInRoom, releaseSeat, removeSeatingRoom,
  roomSheet, saveSeatingRoom, seatingHome, seatingPlan, setEasySeat, setInvigilators, withdrawSeating } from "../lib/exam-seating";
import { cancelExam, changeSitting, draftExam, exams as examsOf, publishExam, recordRegistration } from "../lib/exams";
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
  assert.deepEqual((await mySeats(me)).map(s => [s.ready, s.room, s.row]), [[false, null, null]], "the student is told, not shown the old seat");
  // The old seat's alert is gone; one message says the plan was withdrawn.
  assert.deepEqual((await notifications(me)).filter(n => n.entity_id === plan).map(n => n.title.split(" for the exam")[0]), ["Your seat was withdrawn"]);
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
  // A class cannot take the hall any more; one that was there before this rule (its checks switched off here) shows on the plan.
  await assert.rejects(addClass(x.rooms[0], as.get("replacement")!.account), /holds a published exam seating plan/);
  await owner.query("ALTER TABLE class_session DISABLE TRIGGER exam_hall_kept");
  try { await addClass(x.rooms[0], as.get("replacement")!.account); } finally { await owner.query("ALTER TABLE class_session ENABLE TRIGGER exam_hall_kept"); }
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
    // Every exam in it is cancelled after it began: the plan can go, so the hall is free for the rest of the time.
    await owner.query("UPDATE exam_sitting SET state='cancelled',change_reason='Fictional' WHERE (institution_id,id) IN (SELECT institution_id,sitting_id FROM exam_seating_sitting WHERE plan_id=$1)", [plan]);
    await withdrawSeating(admin, { ...await on(plan), reason: "The exam was cancelled" });
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM exam_seating_room WHERE plan_id=$1 AND live", [plan])).rows[0].n, 0);
  } finally { await finish(plan); }
});

test("everywhere a student sees an exam's room, it is their own seat's room, never the room the exam was first given", async () => {
  const day = slot, exams = await sittings(), who = student(x.students[1][0]);   // Paper 2 was first given hall 2
  const [original, hall] = await Promise.all([1, 3].map(async n => (await owner.query<{ name: string }>("SELECT name FROM campus_resource WHERE id=$1", [x.rooms[n]])).rows[0].name));
  const title = `Paper 2 in ${x.tag}`;   // told apart from the exams earlier tests left behind
  await owner.query("UPDATE exam_sitting SET title=$2 WHERE id=$1", [exams[1], title]);
  const seen = async (person = who) => {
    const sitting = (await examsOf(person)).find(e => e.id === exams[1])!, month = at(day, 0).slice(0, 7);
    const snapshot = (await academicSnapshot(person, "Asia/Kolkata", new Date(sitting.start.getTime() - 86400000)))!;
    const agenda = (await calendar(person, { month })).find(c => c.id === exams[1])!;
    const run = await agentRun(person, await runAgent(person, "exam-preparation", {}));
    const aura = run!.preview!.sections.flatMap(s => s.items).find(item => item.title.startsWith(title))!.detail;
    return { exams: sitting.room, academics: snapshot.subjects.find(s => s.id === x.offerings[1])!.exam!.room, needs: snapshot.actions.find(a => a.key === `exam:${exams[1]}`)!.why, calendar: agenda.title, aura };
  };
  const before = await seen();
  assert.deepEqual([before.exams, before.academics, before.needs, before.calendar, before.aura.includes(` · ${original} · `)], [original, original, `Internal exam in ${original}`, `${title} · ${original}`, true], "no plan: the exam's own room");
  const plan = await ready(exams, 3);
  assert.equal((await seen()).exams, original, "a draft plan changes nothing for students");
  await publish(plan);
  const [mine] = await mySeats(who), place = `${hall}, row ${mine.row}, seat ${mine.seat}`;
  const after = await seen();
  assert.deepEqual([after.exams, after.academics, after.needs, after.calendar], [place, place, `Internal exam in ${place}`, `${title} · ${place}`]);
  assert.ok(after.aura.includes(place) && !after.aura.includes(original));
  // Staff still see the room the exam was given.
  assert.equal((await examsOf(admin)).find(e => e.id === exams[1])!.room, original);
  // Somebody who joined after publishing has no seat yet: no room is named anywhere, and the other papers' students keep theirs.
  const late = await x.person("student", `Fictional student ${x.tag} joined`);
  x.students[1].push(late);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, x.offerings[1], late]);
  const none = await seen(student(late));
  assert.deepEqual([none.exams, none.academics, none.needs, none.calendar], ["Room: see Examinations", "Room: see Examinations", "Internal exam. Room: see Examinations", `${title} · Room: see Examinations`]);
  assert.ok(!none.aura.includes(original));
  assert.deepEqual((await mySeats(student(late))).map(s => [s.ready, s.lost]), [[false, true]], "Examinations tells them to ask the exam office");
  await owner.query("DELETE FROM roster WHERE offering_id=$1 AND account_id=$2", [x.offerings[1], late]);
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("whoever worked on a draft cannot publish it, even when somebody else changed it last", async () => {
  const plan = await ready(await sittings());   // made by the office
  await releaseSeat(admin, { ...await on(plan), student: x.students[0][0] }).catch(() => undefined);
  await saveSeatingRoom(second, { ...await on(plan), room: x.rooms[0], ...grid });   // the second person changes it last
  const third = await x.person("admin", `Fictional office ${x.tag}`);
  const office: Scope = { ...admin, account: third };
  try {
    for (const who of [admin, second]) await rejects(async () => publishSeating(who, await on(plan)), /You worked on this plan, so somebody else in the exam cell or the office/);
    const page = (await seatingPlan(admin, plan))!;
    assert.deepEqual([page.mine, page.makers.length], [true, 2]);
    assert.ok(page.others.some(o => o.id === third) && !page.others.some(o => [admin.account, second.account].includes(o.id)), "only people who did not work on it are named");
    await publishSeating(office, await on(plan));
    const done = (await seatingPlan(admin, plan))!;
    assert.deepEqual([done.makers.length, done.published], [2, `Fictional office ${x.tag}`]);
    assert.ok(!done.makers.includes(done.published!), "made by and checked by are different people");
    await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
    // Nobody is left who did not work on it: one of them may publish, with a note.
    const again = await ready(await sittings());
    await saveSeatingRoom(second, { ...await on(again), room: x.rooms[0], ...grid });
    const others = (await owner.query<{ account_id: string }>("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND role='admin' AND ended_at IS NULL AND account_id<>$2 RETURNING account_id", [i, admin.account])).rows.map(r => r.account_id);
    try {
      await rejects(async () => publishSeating(admin, await on(again)), /short note/);
      await publishSeating(admin, { ...await on(again), note: "Checked together against the roll list" });
    } finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND role='admin' AND account_id=ANY($2)", [i, others]); }
    await withdrawSeating(admin, { ...await on(again), reason: "Test over" });
  } finally { await owner.query("UPDATE membership SET ended_at=now() WHERE account_id=$1", [third]); }
});

test("after a plan is published no class or booking can take its hall, and the message is plain", async () => {
  const day = slot, plan = await ready(await sittings());
  const books = async (hour: number) => (await owner.query<{ id: string }>(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot) VALUES ($1,$2,$3,'Fictional talk',
    tstzrange($4::timestamp AT TIME ZONE 'Asia/Kolkata',$5::timestamp AT TIME ZONE 'Asia/Kolkata')) RETURNING id`, [i, x.rooms[0], as.get("faculty")!.account, at(day, hour), at(day, hour + 1)])).rows[0].id;
  const during = await books(11), later = await books(15);
  const draft = (hour: number) => changeClass(admin, { operation: "draft", room: x.rooms[0], offering: fixtures.offering, faculty: as.get("faculty")!.account, start: at(day, hour), end: at(day, hour + 1), weeks: 1 });
  const clashing = await draft(11), free = await draft(16);
  // A club event that asked for the hall at the same time.
  const organizer = as.get("faculty")!;
  const club = await changeClub(organizer, { operation: "draft", name: `Seating club ${x.tag}`, purpose: "Host workshops", category: "technical", rules: "Open learning", audience: "campus", joining: "open" });
  for (const [who, stage, next] of [[organizer, 0, "submitted"], [admin, 1, "under_review"], [admin, 2, "approved"]] as const) await changeClub(who, { operation: "proposal", id: club, revision: stage, next });
  const gathering = await changeClub(organizer, { operation: "event-draft", club, title: `Fictional talk ${x.tag}`, location: "To be confirmed", requirements: "None", audience: "club", starts: at(day, 11), ends: at(day, 12), capacity: 10 });
  await changeResource(admin, { operation: "grant", resource: x.rooms[0], account: as.get("replacement")!.account, days: 2 });
  const event = (await changeResource(organizer, { operation: "request", event: gathering, resource: x.rooms[0] }))!;
  await publish(plan);
  const refused = /^Seating hall \S+ 1 holds a published exam seating plan on \d+ \w+ \d+, 10:00 AM to 12:00 PM\. Choose another room or time\.$/;
  await rejects(() => decideBooking(admin, { booking: during, decision: "approved", reason: "ok" }), refused);
  await decideBooking(admin, { booking: later, decision: "approved", reason: "ok" });
  await rejects(() => changeClass(admin, { operation: "publish", session: clashing, revision: 0 }), refused);
  await changeClass(admin, { operation: "publish", session: free, revision: 0 });
  await rejects(() => changeClass(admin, { operation: "move", session: free, revision: 1, start: at(day, 11), end: at(day, 12), reason: "Fictional" }), refused);
  await rejects(() => changeResource(as.get("replacement")!, { operation: "confirm", booking: event, revision: 0 }), refused);
  // Withdrawn: the hall is free again.
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
  await decideBooking(admin, { booking: during, decision: "approved", reason: "ok" });
  await owner.query("DELETE FROM resource_booking WHERE id=$1", [event]);
  await owner.query("DELETE FROM resource_custodian WHERE resource_id=$1", [x.rooms[0]]);
});

test("bringing a plan up to date says plainly when a student already has a seat elsewhere at that time", async () => {
  const exams = await sittings(), one = await ready([exams[0]], 2, { rows: 3, perRow: 4 });
  await publish(one);
  const two = await ready([exams[1]], 1, { rows: 4, perRow: 6 });
  await publish(two);
  const both = x.students[0][5];
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, x.offerings[1], both]);
  await rejects(async () => bringUpToDate(admin, await on(two)), /^A student already has a seat in another published plan at this time\.$/);
  assert.equal((await seatsOf(two)).size, 10, "nothing changed");
  await owner.query("DELETE FROM roster WHERE offering_id=$1 AND account_id=$2", [x.offerings[1], both]);
  for (const plan of [one, two]) await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("a student is told once that a plan was withdrawn, and sees 'no seat' unless a new one is on its way", async () => {
  const exams = await sittings(), plan = await ready(exams), me = student(x.students[0][0]);
  await publish(plan);
  await withdrawSeating(admin, { ...await on(plan), reason: "Hall closed" });
  assert.deepEqual((await mySeats(me)).map(s => [s.ready, s.lost]), [[false, true]], "withdrawn for good: no seat now");
  const gone = (await alerts(plan)).filter(n => n.title.startsWith("Your seat was withdrawn"));
  assert.deepEqual([gone.length, new Set(gone.map(n => n.recipient_id)).size], [20, 20]);
  await rejects(async () => withdrawSeating(admin, { ...await on(plan), reason: "Again" }), /unavailable/);
  assert.equal((await alerts(plan)).filter(n => n.title.startsWith("Your seat was withdrawn")).length, 20, "a second press tells nobody again");
  // The office starts again: now it is being changed.
  const next = await ready(exams);
  assert.deepEqual((await mySeats(me)).map(s => [s.ready, s.lost]), [[false, undefined]]);
  // The new plan leaves this student out (not eligible): they have no seat, and the others do.
  await owner.query("INSERT INTO exam_registration (institution_id,sitting_id,student_id,status,note,updated_by) VALUES ($1,$2,$3,'not_eligible','Fictional',$4)", [i, exams[0], me.account, admin.account]);
  await bringUpToDate(admin, await on(next));
  await publish(next);
  assert.deepEqual((await mySeats(me)).map(s => [s.ready, s.lost]), [[false, true]]);
  const other = student(x.students[0][1]);
  assert.equal((await mySeats(other))[0].ready, true);
  assert.deepEqual((await notifications(other)).filter(n => [plan, next].includes(n.entity_id)).map(n => n.title.split(" for the exam")[0]), ["Your seat is ready"], "the withdrawal message makes way for the new seat");
  await withdrawSeating(admin, { ...await on(next), reason: "Test over" });
});

test("once invigilators have recorded something the plan stays, and only who looks after a room can change until the end", async () => {
  const plan = await ready(await sittings()), room = x.rooms[0], ill = teacher(x.teachers[0]), stand = teacher(x.teachers[1]), [a] = x.students[0];
  await publish(plan);
  const copy = await copySeating(admin, await on(plan));
  // One hour before: absences can be recorded and the exam has not started, so a replacement could still have been published.
  await owner.query("UPDATE exam_seating_plan SET slot=tstzrange(now()+interval '20 minutes',now()+interval '2 hours','[)') WHERE id=ANY($1)", [[plan, copy]]);
  await owner.query("UPDATE exam_sitting e SET slot=p.slot FROM exam_seating_sitting s JOIN exam_seating_plan p ON p.id=s.plan_id WHERE p.id=$1 AND e.id=s.sitting_id", [plan]);
  try {
    // Before anything is recorded too: a sick invigilator is replaced at once, checked for clashes, by the exam cell only.
    const change = async (who: Scope, people: string[]) => changeInvigilators(who, { ...await on(plan), room, people });
    for (const who of [ill, as.get("hod")!, as.get("principal")!, { ...admin, institution: fixtures.otherInstitution }]) await rejects(() => change(who, [stand.account]), /unavailable/);
    await rejects(() => change(admin, []), /at least one/);
    await rejects(() => change(admin, [as.get("student")!.account]), /current teachers/);
    await owner.query(`INSERT INTO staff_leave (institution_id,account_id,department_id,kind,starts_on,ends_on,reason,needs_principal,state,requested_by,hod_by,hod_at)
      VALUES ($1,$2,$3,'Casual leave',(now() AT TIME ZONE 'Asia/Kolkata')::date-1,(now() AT TIME ZONE 'Asia/Kolkata')::date+1,'Fictional',false,'approved',$2,$4,now())`, [i, x.teachers[2], fixtures.department, as.get("hod")!.account]);
    await rejects(() => change(admin, [x.teachers[2]]), /is on approved leave that day\. Choose somebody else/);
    await recordInRoom(ill, { plan, room, kind: "absent", student: a });
    const seats = await seatsOf(plan), press = { ...await on(plan), room, people: [stand.account] };
    const twice = await Promise.allSettled([changeInvigilators(admin, press), changeInvigilators(second, press)]);
    assert.deepEqual(twice.map(t => t.status).sort(), ["fulfilled", "rejected"]);
    assert.equal(await roomSheet(ill, plan, room), null, "the earlier invigilator no longer has the room");
    const sheet = (await roomSheet(stand, plan, room))!;
    assert.deepEqual([sheet.invigilators.length, sheet.seats.find(s => s.student_id === a)!.absent], [1, true], "what was recorded stays");
    assert.deepEqual(await seatsOf(plan), seats);
    assert.equal((await alerts(plan)).filter(n => n.recipient_id === stand.account).length, 1);
    assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE entity_id=$1 AND action='exam_seating.invigilators_changed'", [plan])).rowCount, 1);
    assert.ok((await seatingPlan(admin, copy))!.problems.warn.some(w => /changed after this copy was made/.test(w)));
    // The copy made earlier can no longer replace the plan, no new copy is made, and the plan is not withdrawn.
    await rejects(async () => publishSeating(second, await on(copy)), /already recorded absences or notes/);
    await rejects(async () => copySeating(admin, await on(plan)), /already recorded absences or notes/);
    await rejects(async () => withdrawSeating(admin, { ...await on(plan), reason: "Too late" }), /already recorded absences or notes/);
    assert.equal((await seatingPlan(admin, plan))!.state, "published");
    // During the exam too; not after it.
    await startNow(plan);
    await changeInvigilators(admin, { ...await on(plan), room, people: [x.teachers[3], stand.account] });
    assert.equal((await roomSheet(teacher(x.teachers[3]), plan, room))!.invigilators.length, 2);
    await owner.query("UPDATE exam_seating_plan SET slot=tstzrange(now()-interval '3 hours',now()-interval '1 minute','[)') WHERE id=$1", [plan]);
    await rejects(() => change(admin, [stand.account]), /exam is over/);
    // Called off at the last minute and moved: the plan for the old time can be withdrawn, so a new one can be made. Its records stay.
    await owner.query("UPDATE exam_seating_plan SET slot=tstzrange(now()+interval '20 minutes',now()+interval '2 hours','[)') WHERE id=$1", [plan]);
    await owner.query("UPDATE exam_sitting SET slot=tstzrange(now()+interval '3 days',now()+interval '3 days 2 hours','[)') WHERE id=ANY($1)", [current]);
    await withdrawSeating(admin, { ...await on(plan), reason: "Moved to another day" });
    assert.equal((await roomSheet(admin, plan, room))!.seats.find(s => s.student_id === a)!.absent, true);
  } finally {
    await owner.query("DELETE FROM staff_leave WHERE account_id=$1", [x.teachers[2]]);
    await finish(plan);
  }
});

test("making the rows shorter drops listed seats the room no longer has, and says which", async () => {
  const plan = await draftSeating(admin, { sittings: await sittings() });
  const save = async (more: object) => saveSeatingRoom(admin, { ...await on(plan), room: x.rooms[0], ...grid, unusable: [{ row: 5, seat: 6 }, { row: 2, seat: 2 }], ...more });
  assert.deepEqual((await save({})).dropped, []);
  // The form sends back what it was prefilled with: row 1 up to seat 6, and 5-6 not used.
  assert.deepEqual((await save({ perRow: 5 })).dropped, ["5-6", "1-6"]);
  const room = (await seatingPlan(admin, plan))!.rooms[0];
  assert.deepEqual([room.seats_per_row, room.easy, room.unusable], [5, [1, 2, 3, 4, 5], [7]]);
  await rejects(() => save({ perRow: 5, unusable: [], easy: [{ row: 1, seat: 9 }] }), /outside/);
  await withdrawSeating(admin, { ...await on(plan), reason: "Test over" });
});

test("seats are typed as row-seat", () => {
  assert.deepEqual(parseSeats(" 2-3, 4 - 1\n"), [{ row: 2, seat: 3 }, { row: 4, seat: 1 }]);
  assert.deepEqual(parseSeats(""), []);
  assert.throws(() => parseSeats("B4"), /row-seat/);
});
