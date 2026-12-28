// covers: DH-018
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { decideLabAllocation, departmentLabs, labAllocations, labOfferings, labResources, requestLabAllocation, setLabDepartment } from "../lib/department-labs";
import { bookings, decideBooking } from "../lib/operations";
import { fixtures as f } from "../scripts/fixtures";
import { actor, owner } from "./aura-catalog-support";
import type { Scope } from "../lib/scope";

// Fictional rooms, classes and requests only; everything made here is removed in `after`.
const i = f.institution;
const tag = randomUUID().slice(0, 8);
const ids = { lab: randomUUID(), mechLab: randomUUID(), plain: randomUUID(), scope: randomUUID(), session: randomUUID(), late: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
// A date in India time, `days` from today.
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const at = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+05:30`);
const clock = (value: Date) => new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "Asia/Kolkata" }).format(value);
let hod: Scope, otherHod: Scope, faculty: Scope, student: Scope, admin: Scope, principal: Scope;

before(async () => {
  [hod, faculty, student, admin, principal] = await Promise.all([actor("hod", "hod"), actor("faculty", "faculty"), actor("student", "student"), actor("admin", "admin"), actor("principal", "principal")]);
  const replacement = await actor("replacement", "hod");
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3) ON CONFLICT DO NOTHING", [i, replacement.account, f.otherDepartment]);
  otherHod = replacement;
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity,lab_department_id) VALUES
    ($1,$2,$3,'room','Fictional ECE block',30,$8),($1,$4,$5,'room','Fictional workshop',20,$9),($1,$6,$7,'room','Fictional block',60,NULL),
    ($1,$10,$11,'equipment','Fictional ECE block',NULL,$8)`,
  [i, ids.lab, `Circuits lab ${tag}`, ids.mechLab, `Workshop ${tag}`, ids.plain, `Seminar hall ${tag}`, f.department, f.otherDepartment, ids.scope, `Scope ${tag}`]);
  // A published class in the ECE lab from 10:00 to 11:00, three days from now.
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange($6::timestamptz,$7::timestamptz),'published',$4,now()
    FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, ids.session, f.offering, faculty.account, ids.lab, at(date(3), "10:00"), at(date(3), "11:00")]);
});
after(async () => {
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=ANY($2)", [i, [ids.lab, ids.mechLab, ids.plain]]);
  await owner.query("DELETE FROM lab_allocation WHERE institution_id=$1 AND resource_id=ANY($2)", [i, [ids.lab, ids.mechLab, ids.plain]]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.session, ids.late]]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.lab, ids.mechLab, ids.plain, ids.scope]]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND department_id=$3", [i, otherHod.account, f.otherDepartment]);
  await Promise.all([db.end(), owner.end()]);
});

test("a head of department sees only their own labs, with taken and free times for a day or a week", async () => {
  const view = await departmentLabs(hod, { date: date(3) });
  assert.ok(view);
  assert.deepEqual(view.rooms.filter(r => r.name.endsWith(tag)).map(r => r.name), [`Circuits lab ${tag}`], "another department's lab and plain rooms are not listed");
  assert.ok(view.equipment.some(e => e.id === ids.scope && e.state === "available"), "lab equipment is listed with its state");
  const day = view.days.find(d => d.room === ids.lab)!;
  assert.equal(day.date, date(3));
  assert.deepEqual(day.taken.map(t => [t.kind, clock(t.starts_at), clock(t.ends_at)]), [["class", "10:00", "11:00"]]);
  assert.deepEqual(day.free.map(t => [clock(t.starts_at), clock(t.ends_at)]), [["08:00", "10:00"], ["11:00", "18:00"]]);
  const week = await departmentLabs(hod, { date: date(1), span: "week" });
  assert.equal(week!.days.filter(d => d.room === ids.lab).length, 7);
  assert.deepEqual(week!.days.filter(d => d.room === ids.lab).map(d => d.date), [1, 2, 3, 4, 5, 6, 7].map(date));
  const mech = await departmentLabs(otherHod, { date: date(3) });
  assert.deepEqual(mech!.rooms.filter(r => r.name.endsWith(tag)).map(r => r.name), [`Workshop ${tag}`]);
  for (const other of [faculty, student, admin, principal, { ...hod, institution: f.otherInstitution }]) {
    const seen = await departmentLabs(other, { date: date(3) });
    assert.ok(!seen || !seen.rooms.some(r => r.id === ids.lab), `${other.role} does not see the department's labs`);
  }
  assert.ok((await labOfferings(hod)).some(o => o.id === f.offering));
  assert.ok(!(await labOfferings(hod)).some(o => o.id === f.otherDepartmentOffering));
});

test("an allocation request becomes one booking per date in the office's queue; clashes and other departments are refused", async () => {
  const weekly = { room: ids.lab, offering: f.offering, purpose: `Practicals ${tag}`, repeat: "weekly", first_on: date(4), last_on: date(18), starts: "14:00", minutes: 120 };
  await rejects(() => requestLabAllocation(hod, { ...weekly, repeat: "once", first_on: date(3), starts: "10:30", minutes: 60 }), /already taken on .* \(a class\)/);
  await rejects(() => requestLabAllocation(hod, { ...weekly, room: ids.mechLab }), /laboratory of your department/);
  await rejects(() => requestLabAllocation(hod, { ...weekly, room: ids.plain }), /laboratory of your department/);
  await rejects(() => requestLabAllocation(hod, { ...weekly, offering: f.otherDepartmentOffering }), /course section of your department/);
  await rejects(() => requestLabAllocation(otherHod, weekly), /laboratory of your department/);
  await rejects(() => requestLabAllocation(hod, { ...weekly, first_on: date(-7) }), /future/);
  await rejects(() => requestLabAllocation(hod, { ...weekly, repeat: "daily", first_on: date(4), last_on: date(100) }), /at most 40 dates/);
  await rejects(() => requestLabAllocation(hod, { ...weekly, last_on: date(2) }), /on or after/);
  for (const other of [faculty, student, admin, principal, { ...hod, institution: f.otherInstitution }]) await rejects(() => requestLabAllocation(other, weekly), /unavailable|out of date|can do this/);

  const made = await requestLabAllocation(hod, weekly);
  assert.equal(made.dates, 3, "weekly on the first date's weekday, three weeks");
  const [mine] = (await labAllocations(hod)).filter(row => row.id === made.id);
  assert.equal(mine.state, "requested");
  assert.equal(mine.requested_count, 3);
  assert.deepEqual(mine.dates.map(d => clock(new Date(d.starts_at))), ["14:00", "14:00", "14:00"]);
  assert.ok(!(await labAllocations(otherHod)).some(row => row.id === made.id), "another department's head does not see it");
  assert.deepEqual(await labAllocations(student), []);
  assert.deepEqual(await labAllocations(faculty), []);
  // The office's ordinary booking queue holds every date, with the course section in the purpose.
  const queue = (await bookings(admin)).filter(b => b.purpose.includes(`Practicals ${tag}`));
  assert.equal(queue.length, 3);
  assert.ok(queue.every(b => b.state === "requested" && b.purpose.startsWith("Introduction to Programming")), JSON.stringify(queue.map(b => b.purpose)));
  // Requests waiting for the office are listed but do not hold the lab.
  const day = (await departmentLabs(hod, { date: date(4) }))!.days.find(d => d.room === ids.lab)!;
  assert.deepEqual(day.requested.map(t => clock(t.starts_at)), ["14:00"]);
  assert.deepEqual(day.free.map(t => [clock(t.starts_at), clock(t.ends_at)]), [["08:00", "18:00"]]);

  // Only the office decides; approval is visible to the department and the lab becomes taken.
  await rejects(() => decideLabAllocation(hod, { allocation: made.id, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => decideLabAllocation({ ...admin, institution: f.otherInstitution }, { allocation: made.id, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  assert.equal(await decideLabAllocation(admin, { allocation: made.id, decision: "approved", reason: `Lab assistant on duty ${tag}` }), 3);
  const approved = (await labAllocations(hod)).find(row => row.id === made.id)!;
  assert.equal(approved.state, "approved");
  assert.equal(approved.approved, 3);
  assert.ok(approved.dates.every(d => d.reason === `Lab assistant on duty ${tag}`));
  const taken = (await departmentLabs(hod, { date: date(11) }))!.days.find(d => d.room === ids.lab)!;
  assert.deepEqual(taken.taken.map(t => [t.kind, clock(t.starts_at), clock(t.ends_at)]), [["booked", "14:00", "16:00"]]);
  await rejects(() => decideLabAllocation(admin, { allocation: made.id, decision: "declined", reason: "x" }), /No date/);
  // A new request over an approved date is refused before it reaches the office.
  await rejects(() => requestLabAllocation(hod, { ...weekly, repeat: "once", first_on: date(11), last_on: undefined, starts: "15:00", minutes: 30 }), /already taken on .* \(an approved booking\)/);
  const { rows: [{ decided }] } = await owner.query("SELECT count(*)::int AS decided FROM facility_booking WHERE institution_id=$1 AND allocation_id=$2 AND decided_at IS NOT NULL", [i, made.id]);
  assert.equal(decided, 3, "each decision records when it was made");
});

test("a clash that appears after the request stops the whole approval; dates can also be decided one at a time", async () => {
  const daily = { room: ids.lab, offering: f.offering, purpose: `Project week ${tag}`, repeat: "daily", first_on: date(22), last_on: date(24), starts: "09:00", minutes: 60 };
  const made = await requestLabAllocation(hod, daily);
  const dates = (await labAllocations(hod)).find(row => row.id === made.id)!.dates;
  assert.ok(dates.length >= 2 && dates.length <= 3, "every day except Sunday");
  // A class published in the lab after the request, on the last date.
  const last = new Date(dates[dates.length - 1].starts_at);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange($6::timestamptz,$6::timestamptz+interval '30 minutes'),'published',$4,now()
    FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, ids.late, f.offering, faculty.account, ids.lab, last]);
  await rejects(() => decideLabAllocation(admin, { allocation: made.id, decision: "approved", reason: "x" }), /class is scheduled .* \(\d{2} \w{3} \d{4}\)/);
  assert.equal((await labAllocations(hod)).find(row => row.id === made.id)!.state, "requested", "nothing was approved");
  // The office approves the first date in the booking queue, then declines the rest together.
  await decideBooking(admin, { booking: dates[0].id, decision: "approved", reason: "First day only" });
  await decideLabAllocation(admin, { allocation: made.id, decision: "declined", reason: `Exam week ${tag}` });
  const row = (await labAllocations(hod)).find(r => r.id === made.id)!;
  assert.equal(row.state, "partly approved");
  assert.equal(row.approved, 1);
  assert.equal(row.declined, dates.length - 1);
  assert.ok(row.dates.slice(1).every(d => d.state === "declined" && d.reason === `Exam week ${tag}`));
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [i, made.id]);
  assert.deepEqual(rows.map(r => r.action), ["lab_allocation.requested", "lab_allocation.declined"]);
});

test("the office records which rooms and equipment are a department's labs", async () => {
  const listed = await labResources(admin);
  assert.ok(listed?.resources.some(r => r.id === ids.plain && r.department === null));
  assert.equal(await labResources(hod), null);
  await rejects(() => setLabDepartment(hod, { resource: ids.plain, department: f.department }), /unavailable|out of date|can do this/);
  await rejects(() => setLabDepartment({ ...admin, institution: f.otherInstitution }, { resource: ids.plain, department: f.department }), /unavailable|out of date|can do this/);
  await rejects(() => setLabDepartment(admin, { resource: ids.plain, department: randomUUID() }), /department/);
  await setLabDepartment(admin, { resource: ids.plain, department: f.department });
  assert.ok((await departmentLabs(hod, { date: date(3) }))!.rooms.some(r => r.id === ids.plain));
  await setLabDepartment(admin, { resource: ids.plain, department: "" });
  assert.ok(!(await departmentLabs(hod, { date: date(3) }))!.rooms.some(r => r.id === ids.plain));
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [i, ids.plain]);
  assert.deepEqual(rows.map(r => r.action), ["resource.lab_assigned", "resource.lab_cleared"]);
});
