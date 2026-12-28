// covers: OP-003, OP-005, AD-026, CR-020
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { changeLifecycle, decideEquipmentRequest, endorseEquipmentRequest, equipmentLifecycle, equipmentRequests, handOverEquipment, requestableEquipment, requestEquipment } from "../lib/equipment";
import { closeMaintenance, recordMaintenance } from "../lib/lab-desk";
import { changeLabInduction } from "../lib/lab-induction";
import { equipmentStatus, issueLoan, returnLoan } from "../lib/operations";
import { recordHistory } from "../lib/record-history";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// Lab safety across both ways equipment leaves a lab: the lab desk's direct loan and a member's request (approval, then hand-over).
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const lab = { open: randomUUID(), inducted: randomUUID() };
const kit = { probe: randomUUID(), laser: randomUUID(), drill: randomUUID(), meter: randomUUID(), scope: randomUUID(), lens: randomUUID(), gauge: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));
const openFaults = async (item: string) => (await owner.query<{ id: string; kind: string; out_of_service: boolean; note: string; recorded_by: string }>(
  "SELECT id,kind,out_of_service,note,recorded_by FROM lab_maintenance WHERE institution_id=$1 AND equipment_id=$2 AND state='open'", [i, item])).rows;
const audited = async (entity: string, action: string) =>
  Number((await owner.query("SELECT count(*) FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action=$3", [i, entity, action])).rows[0].count);
const loanOf = async (request: string) => (await owner.query("SELECT loan_id FROM equipment_request WHERE institution_id=$1 AND id=$2", [i, request])).rows[0].loan_id as string;
const broken = /reported broken and can't be lent until it's repaired/;
const induction = /Finish this lab’s safety induction first/;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block'),($1,$4,$5,'room','Fictional block'),
    ($1,$6,$7,'equipment','Fictional lab'),($1,$8,$9,'equipment','Fictional lab'),($1,$10,$11,'equipment','Fictional lab'),($1,$12,$13,'equipment','Fictional store')`,
  [i, lab.open, `Workshop ${tag}`, lab.inducted, `Laser lab ${tag}`, kit.probe, `Probe ${tag}`, kit.laser, `Laser cutter ${tag}`, kit.drill, `Drill ${tag}`,
    kit.meter, `Meter ${tag}`]);
  await owner.query(`INSERT INTO lab_equipment (institution_id,equipment_id,lab_id,assigned_by) VALUES ($1,$2,$3,$5),($1,$4,$6,$5),($1,$7,$3,$5)`,
    [i, kit.probe, lab.open, kit.laser, as.get("admin")!.account, lab.inducted, kit.drill]);
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional lab'),($1,$4,$5,'equipment','Fictional lab'),
    ($1,$6,$7,'equipment','Fictional store')`, [i, kit.scope, `Oscilloscope ${tag}`, kit.lens, `Lens kit ${tag}`, kit.gauge, `Gauge ${tag}`]);
  await owner.query(`INSERT INTO lab_equipment (institution_id,equipment_id,lab_id,assigned_by) VALUES ($1,$2,$4,$5),($1,$3,$4,$5)`,
    [i, kit.scope, kit.lens, lab.open, as.get("admin")!.account]);
});
after(async () => {
  const items = Object.values(kit), labs = Object.values(lab);
  await owner.query("DELETE FROM equipment_request WHERE institution_id=$1 AND resource_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM custody_loan WHERE institution_id=$1 AND resource_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM lab_maintenance WHERE institution_id=$1 AND equipment_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM equipment_lifecycle_change WHERE institution_id=$1 AND resource_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM lab_equipment WHERE institution_id=$1 AND equipment_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM lab_induction WHERE institution_id=$1 AND room_id=ANY($2)", [i, labs]);
  await owner.query("DELETE FROM lab_induction_policy WHERE institution_id=$1 AND room_id=ANY($2)", [i, labs]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, [...items, ...labs]]);
  await Promise.all([db.end(), owner.end()]);
});

test("an open out-of-service fault blocks a request, its approval and its hand-over; closing it lends the item again", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const id = await requestEquipment(student, { item: kit.probe, purpose: "Sensor practice", from: day(0), to: day(1), supervisor: faculty.account });
  await endorseEquipmentRequest(faculty, { request: id, decision: "approved", reason: "I will supervise" });
  const fault = await recordMaintenance(admin, { equipment: kit.probe, kind: "fault", note: "Cracked casing", out_of_service: true });
  assert.ok(!(await requestableEquipment(student)).some(e => e.id === kit.probe), "a broken item is not offered");
  await rejects(() => requestEquipment(faculty, { item: kit.probe, purpose: "Demo", from: day(2), to: day(2) }), broken);
  await rejects(() => decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Free" }), broken);
  await closeMaintenance(admin, { record: fault, outcome: "Casing replaced" });
  await decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Collect from the workshop" });

  // A fault reported after approval still stops the hand-over.
  const again = await recordMaintenance(admin, { equipment: kit.probe, kind: "fault", note: "Loose lead", out_of_service: true });
  await rejects(() => handOverEquipment(admin, id), broken);
  // A record that does not take the item out of service does not block it.
  await closeMaintenance(admin, { record: again, outcome: "Lead resoldered" });
  await recordMaintenance(admin, { equipment: kit.probe, kind: "calibration", note: "Routine check" });
  const loan = await handOverEquipment(admin, id);

  // A good return opens nothing; the item is lendable at the desk straight away.
  await returnLoan(admin, { loan, condition: "good" });
  assert.deepEqual((await openFaults(kit.probe)).map(f => f.kind), ["calibration"]);
  const desk = await issueLoan(admin, { item: kit.probe, kind: "equipment", borrower: faculty.account, due: day(0) });
  await returnLoan(admin, { loan: desk, condition: "good" });
});

test("where the item's lab requires induction, a student without a valid one is refused at request, approval and hand-over; staff are not", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!;
  await changeLabInduction(admin, { operation: "lab-policy", room: lab.inducted, department: fixtures.department });
  const ask = { item: kit.laser, purpose: "Cut a chassis", from: day(0), to: day(2), supervisor: faculty.account };
  await rejects(() => requestEquipment(student, ask), induction);
  // The induction has to last through the last day of the loan.
  await changeLabInduction(admin, { operation: "lab-verify", room: lab.inducted, student: student.account, validThrough: day(1) });
  await rejects(() => requestEquipment(student, ask), induction);
  await changeLabInduction(admin, { operation: "lab-verify", room: lab.inducted, student: student.account, validThrough: day(10) });
  const id = await requestEquipment(student, ask);
  await endorseEquipmentRequest(faculty, { request: id, decision: "approved", reason: "I will supervise" });

  await changeLabInduction(admin, { operation: "lab-revoke", room: lab.inducted, student: student.account });
  await rejects(() => decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "x" }), induction);
  await changeLabInduction(admin, { operation: "lab-verify", room: lab.inducted, student: student.account, validThrough: day(10) });
  await decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Trained" });

  // State can change between approval and hand-over, so the hand-over checks again.
  await changeLabInduction(admin, { operation: "lab-revoke", room: lab.inducted, student: student.account });
  await rejects(() => handOverEquipment(admin, id), induction);
  assert.equal((await owner.query("SELECT state FROM equipment_request WHERE institution_id=$1 AND id=$2", [i, id])).rows[0].state, "approved", "nothing changed");
  await changeLabInduction(admin, { operation: "lab-verify", room: lab.inducted, student: student.account, validThrough: day(10) });
  const loan = await handOverEquipment(admin, id);
  await returnLoan(admin, { loan, condition: "good" });

  // Staff borrow for themselves without a student induction, and an item in a lab with no requirement needs none.
  const staff = await requestEquipment(faculty, { item: kit.laser, purpose: "Prepare the demo", from: day(3), to: day(3) });
  await decideEquipmentRequest(admin, { request: staff, decision: "approved", reason: "Staff use" });
  await changeLabInduction(admin, { operation: "lab-revoke", room: lab.inducted, student: student.account });
  await requestEquipment(student, { item: kit.drill, purpose: "Drill a panel", from: day(4), to: day(4), supervisor: faculty.account });

  // An induction valid through exactly the last day of the loan is enough; one ending the day before is not.
  const edge = { item: kit.laser, purpose: "Engrave a plate", from: day(5), to: day(6), supervisor: faculty.account };
  await changeLabInduction(admin, { operation: "lab-verify", room: lab.inducted, student: student.account, validThrough: day(5) });
  await rejects(() => requestEquipment(student, edge), induction);
  await changeLabInduction(admin, { operation: "lab-verify", room: lab.inducted, student: student.account, validThrough: day(6) });
  const exact = await requestEquipment(student, edge);
  await endorseEquipmentRequest(faculty, { request: exact, decision: "approved", reason: "I will supervise" });
  await decideEquipmentRequest(admin, { request: exact, decision: "approved", reason: "Inducted through the last day" });

  // A supervisor from outside the lab's department is named as such, in words the office can act on too.
  const outside = /The student’s supervising teacher must be a current teacher from this lab’s department/;
  await rejects(() => requestEquipment(student, { ...edge, from: day(8), to: day(8), supervisor: as.get("replacement")!.account }), outside);
});

test("a damaged return opens an out-of-service fault that blocks the desk and every step of a request until it is closed", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const first = await requestEquipment(faculty, { item: kit.drill, purpose: "Mount brackets", from: day(0), to: day(0) });
  await decideEquipmentRequest(admin, { request: first, decision: "approved", reason: "Free" });
  await handOverEquipment(admin, first);
  const next = await requestEquipment(student, { item: kit.drill, purpose: "Club project", from: day(1), to: day(2), supervisor: faculty.account });
  await endorseEquipmentRequest(faculty, { request: next, decision: "approved", reason: "I will supervise" });
  await decideEquipmentRequest(admin, { request: next, decision: "approved", reason: "After the current loan" });
  const waiting = await requestEquipment(faculty, { item: kit.drill, purpose: "Later job", from: day(5), to: day(5) });

  await returnLoan(admin, { loan: await loanOf(first), condition: "damaged" });
  const [fault, ...more] = await openFaults(kit.drill);
  assert.equal(more.length, 0);
  assert.deepEqual([fault.kind, fault.out_of_service, fault.recorded_by], ["fault", true, admin.account]);
  assert.match(fault.note, /Returned damaged/);
  assert.equal(await audited(fault.id, "lab.maintenance_fault"), 1, "audited like a fault reported at the desk");

  await rejects(() => issueLoan(admin, { item: kit.drill, kind: "equipment", borrower: faculty.account, due: day(0) }), broken);
  await rejects(() => requestEquipment(faculty, { item: kit.drill, purpose: "x", from: day(8), to: day(8) }), broken);
  await rejects(() => decideEquipmentRequest(admin, { request: waiting, decision: "approved", reason: "x" }), broken);
  await owner.query("UPDATE equipment_request SET from_on=$3 WHERE institution_id=$1 AND id=$2", [i, next, day(0)]);
  await rejects(() => handOverEquipment(admin, next), broken);

  await closeMaintenance(admin, { record: fault.id, outcome: "Chuck replaced" });
  const loan = await handOverEquipment(admin, next);
  await decideEquipmentRequest(admin, { request: waiting, decision: "approved", reason: "Repaired" });
  await returnLoan(admin, { loan, condition: "good" });
  assert.deepEqual(await openFaults(kit.drill), [], "a good return opens nothing");
});

test("equipment in no lab returned damaged goes under repair until the office returns it to service", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!;
  const loan = await issueLoan(admin, { item: kit.meter, kind: "equipment", borrower: faculty.account, due: day(1) });
  await returnLoan(admin, { loan, condition: "damaged" });
  assert.equal((await equipmentStatus(admin)).find(e => e.id === kit.meter)?.state, "under repair");
  assert.equal(await audited(kit.meter, "equipment.under_repair"), 1);
  await rejects(() => issueLoan(admin, { item: kit.meter, kind: "equipment", borrower: faculty.account, due: day(1) }), /not in service/);
  await rejects(() => requestEquipment(faculty, { item: kit.meter, purpose: "x", from: day(1), to: day(1) }), /not in service/);
  await changeLifecycle(admin, { item: kit.meter, to: "in_service", reason: "Fuse replaced" });
  const id = await requestEquipment(faculty, { item: kit.meter, purpose: "Bench test", from: day(0), to: day(0) });
  await decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Repaired" });
  await returnLoan(admin, { loan: await handOverEquipment(admin, id), condition: "good" });
  assert.equal((await equipmentStatus(admin)).find(e => e.id === kit.meter)?.state, "available");
});

test("another college and the wrong role are still refused", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!, tenant = { ...as.get("tenant")!, role: "admin" as const };
  const id = await requestEquipment(faculty, { item: kit.probe, purpose: "Check", from: day(6), to: day(6) });
  for (const who of [tenant, student, faculty, as.get("hod")!]) await rejects(() => decideEquipmentRequest(who, { request: id, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  await decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Free" });
  for (const who of [tenant, student, faculty]) await rejects(() => handOverEquipment(who, id), /unavailable|out of date|can do this/);
  const loan = await issueLoan(admin, { item: kit.probe, kind: "equipment", borrower: faculty.account, due: day(0) });
  for (const who of [tenant, student, faculty, as.get("replacement")!]) await rejects(() => returnLoan(who, { loan, condition: "damaged" }), /unavailable|out of date|can do this/);
  assert.deepEqual((await openFaults(kit.probe)).filter(f => f.kind === "fault"), [], "a refused return opens no fault");
  await rejects(() => issueLoan(tenant, { item: kit.probe, kind: "equipment", borrower: student.account, due: day(0) }));
  await returnLoan(admin, { loan, condition: "good" });
});

test("the office withdraws an approval the item can no longer meet: the dates are released and the student sees why", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!, tenant = { ...as.get("tenant")!, role: "admin" as const };
  const id = await requestEquipment(student, { item: kit.scope, purpose: "Measure a filter", from: day(0), to: day(1), supervisor: faculty.account });
  await endorseEquipmentRequest(faculty, { request: id, decision: "approved", reason: "I will supervise" });
  await decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Collect from the workshop" });
  const fault = await recordMaintenance(admin, { equipment: kit.scope, kind: "fault", note: "No trace on channel 1", out_of_service: true });
  await rejects(() => handOverEquipment(admin, id), /reported broken[\s\S]*withdraw the approval with a reason to release the dates/);
  await closeMaintenance(admin, { record: fault, outcome: "Probe swapped" });
  // While approved, the request holds the item against everyone else.
  await rejects(() => issueLoan(admin, { item: kit.scope, kind: "equipment", borrower: faculty.account, due: day(0) }), /approved request holds/);

  for (const who of [tenant, student, faculty]) await rejects(() => decideEquipmentRequest(who, { request: id, decision: "declined", reason: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Again" }), /already decided/);
  await decideEquipmentRequest(admin, { request: id, decision: "declined", reason: "The scope failed its check; please ask again next week." });
  const [mine] = (await equipmentRequests(student)).filter(r => r.id === id);
  assert.deepEqual([mine.state, mine.reason], ["declined", "The scope failed its check; please ask again next week."], "the student sees the decision and why");
  assert.equal((await owner.query("SELECT count(*) FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='equipment_request.approval_withdrawn' AND subject_id=$3",
    [i, id, student.account])).rows[0].count, "1");
  assert.ok((await recordHistory(student, "equipment_request", id))!.some(s => s.label === "Approval withdrawn by the office"));
  await rejects(() => handOverEquipment(admin, id), /unavailable|out of date|can do this/);
  await rejects(() => decideEquipmentRequest(admin, { request: id, decision: "declined", reason: "Twice" }), /already decided/);

  // The hold is gone: the desk lends it on those dates.
  const loan = await issueLoan(admin, { item: kit.scope, kind: "equipment", borrower: faculty.account, due: day(1) });
  // The office (no lab delegation) records a damaged return on a lab item: the fault opens under its name.
  assert.equal((await owner.query("SELECT count(*) FROM delegation WHERE institution_id=$1 AND delegate_id=$2 AND lab_id=$3", [i, admin.account, lab.open])).rows[0].count, "0");
  await returnLoan(admin, { loan, condition: "damaged" });
  const [opened] = await openFaults(kit.scope);
  assert.deepEqual([opened.kind, opened.out_of_service, opened.recorded_by], ["fault", true, admin.account]);
  assert.equal(await audited(opened.id, "lab.maintenance_fault"), 1);
});

test("equipment reported lost, in a lab or not, leaves service until the office returns it", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!;
  const lifecycle = async (item: string) => (await equipmentLifecycle(admin)).find(e => e.id === item)!;
  // A lab item lent at the desk.
  const desk = await issueLoan(admin, { item: kit.lens, kind: "equipment", borrower: faculty.account, due: day(1) });
  await returnLoan(admin, { loan: desk, condition: "lost" });
  // An item in no lab lent through a request.
  const id = await requestEquipment(faculty, { item: kit.gauge, purpose: "Site visit", from: day(0), to: day(0) });
  await decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Free" });
  await returnLoan(admin, { loan: await handOverEquipment(admin, id), condition: "lost" });
  assert.equal(await audited(id, "equipment_request.returned_lost"), 1);

  for (const item of [kit.lens, kit.gauge]) {
    const record = await lifecycle(item);
    assert.equal(record.lifecycle, "retired");
    assert.deepEqual(record.history.map(h => [h.from_state, h.to_state]), [["in_service", "retired"]]);
    assert.match(record.history[0].reason, /Reported lost/);
    assert.equal(await audited(item, "equipment.retired"), 1);
    assert.ok(!(await requestableEquipment(faculty)).some(e => e.id === item), "not offered");
    await rejects(() => requestEquipment(faculty, { item, purpose: "x", from: day(2), to: day(2) }), /not in service/);
    await rejects(() => issueLoan(admin, { item, kind: "equipment", borrower: faculty.account, due: day(1) }), /not in service/);
  }
  assert.deepEqual(await openFaults(kit.lens), [], "a lost item gets no repair fault");

  // Found again: the office returns it to service and it is lent as before.
  await changeLifecycle(admin, { item: kit.lens, to: "in_service", reason: "Found in the store room" });
  await returnLoan(admin, { loan: await issueLoan(admin, { item: kit.lens, kind: "equipment", borrower: faculty.account, due: day(0) }), condition: "good" });
});
