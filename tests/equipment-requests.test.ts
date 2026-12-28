// covers: OP-003
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { cancelEquipmentRequest, decideEquipmentRequest, endorseEquipmentRequest, equipmentRequests, handOverEquipment, requestableEquipment, requestEquipment } from "../lib/equipment";
import { equipmentStatus, issueLoan, loans, returnLoan } from "../lib/operations";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const kit = { meter: randomUUID(), drone: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));
const find = async (scope: Scope, id: string) => (await equipmentRequests(scope)).find(r => r.id === id);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional store'),($1,$4,$5,'equipment','Fictional store')",
    [i, kit.meter, `Multimeter ${tag}`, kit.drone, `Drone kit ${tag}`]);
});
after(async () => {
  const items = Object.values(kit);
  await owner.query("DELETE FROM equipment_request WHERE institution_id=$1 AND resource_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM custody_loan WHERE institution_id=$1 AND resource_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM equipment_lifecycle_change WHERE institution_id=$1 AND resource_id=ANY($2)", [i, items]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, items]);
  await Promise.all([db.end(), owner.end()]);
});

test("a student asks for equipment with a supervising teacher; the teacher endorses, the office approves, hands it over and inspects the return", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!;
  assert.ok((await requestableEquipment(student)).some(e => e.id === kit.meter), "any current member sees equipment in service");
  const ask = { item: kit.meter, purpose: "Circuits lab practice", from: day(0), to: day(2) };
  await rejects(() => requestEquipment(student, ask), /current teacher/);
  await rejects(() => requestEquipment(student, { ...ask, supervisor: as.get("outsider")!.account }), /current teacher/);
  for (const office of [admin, as.get("principal")!]) await rejects(() => requestEquipment(office, ask), /unavailable|out of date|can do this/);
  await rejects(() => requestEquipment({ ...as.get("tenant")!, role: "student" }, { ...ask, supervisor: faculty.account }), /unavailable|out of date|can do this/);
  await rejects(() => requestEquipment(student, { ...ask, supervisor: faculty.account, from: day(-1) }), /from today/);
  await rejects(() => requestEquipment(student, { ...ask, supervisor: faculty.account, to: day(40) }), /31 days/);
  await rejects(() => requestEquipment(student, { ...ask, supervisor: faculty.account, from: day(3), to: day(2) }));
  const id = await requestEquipment(student, { ...ask, supervisor: faculty.account });

  assert.equal((await find(student, id))?.awaiting_supervisor, true);
  assert.equal((await find(faculty, id))?.supervising, true, "the supervising teacher sees it");
  for (const other of [as.get("outsider")!, as.get("replacement")!, as.get("hod")!, { ...as.get("tenant")!, role: "admin" as const }])
    assert.equal(await find(other, id), undefined, `${other.role} does not see it`);
  await rejects(() => decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Free" }), /not endorsed/);
  await rejects(() => endorseEquipmentRequest(as.get("replacement")!, { request: id, decision: "approved", reason: "x" }), /unavailable or already/);
  await rejects(() => endorseEquipmentRequest(student, { request: id, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  await endorseEquipmentRequest(faculty, { request: id, decision: "approved", reason: "I will supervise in Lab 2" });
  await rejects(() => decideEquipmentRequest(faculty, { request: id, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  await decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Collect from the store" });
  // Approving twice is refused; withdrawing an approval before hand-over is covered in equipment-lab-safety.test.ts.
  await rejects(() => decideEquipmentRequest(admin, { request: id, decision: "approved", reason: "Twice" }), /already decided/);

  // An overlapping request cannot also be approved, and the office cannot lend the item over the approved dates.
  const overlap = await requestEquipment(faculty, { item: kit.meter, purpose: "Department demo", from: day(1), to: day(3) });
  await rejects(() => decideEquipmentRequest(admin, { request: overlap, decision: "approved", reason: "x" }), /Another approved request/);
  await decideEquipmentRequest(admin, { request: overlap, decision: "declined", reason: "Already reserved for a lab session" });
  assert.equal((await find(faculty, overlap))?.reason, "Already reserved for a lab session");
  await rejects(() => issueLoan(admin, { item: kit.meter, kind: "equipment", borrower: faculty.account, due: day(1) }), /approved request holds/);

  assert.equal((await find(admin, id))?.hand_over_today, true);
  await rejects(() => handOverEquipment(faculty, id), /unavailable|out of date|can do this/);
  const loan = await handOverEquipment(admin, id);
  await rejects(() => handOverEquipment(admin, id), /already handed over/);
  assert.equal((await find(student, id))?.state, "issued");
  assert.ok((await loans(student)).some(l => l.id === loan && l.due_on === day(2)), "custody is the requester's, due on the last day");
  assert.equal((await equipmentStatus(admin)).find(e => e.id === kit.meter)?.state, "on loan");
  await rejects(() => cancelEquipmentRequest(student, id), /no longer be cancelled/);
  await assert.rejects(owner.query("UPDATE equipment_request SET state='issued' WHERE institution_id=$1 AND id=$2", [i, overlap]), /equipment_request_loan/);

  await returnLoan(admin, { loan, condition: "damaged" });
  const done = (await find(student, id))!;
  assert.deepEqual([done.state, done.condition], ["returned", "damaged"], "the requester sees the inspected condition");
  const steps = (await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, id])).rows;
  assert.deepEqual(steps.map(s => [s.action, s.revision]), [["equipment_request.requested", 1], ["equipment_request.endorsed", 2], ["equipment_request.approved", 3],
    ["equipment_request.issued", 4], ["equipment_request.returned_damaged", 5]]);
  // AD-026: an item in no lab returned damaged goes under repair, so nobody can ask for it or borrow it until the office returns it to service.
  assert.equal((await equipmentStatus(admin)).find(e => e.id === kit.meter)?.state, "under repair");
  assert.ok(!(await requestableEquipment(student)).some(e => e.id === kit.meter));
  await rejects(() => requestEquipment(faculty, { item: kit.meter, purpose: "Demo", from: day(1), to: day(1) }), /not in service/);
  await rejects(() => issueLoan(admin, { item: kit.meter, kind: "equipment", borrower: faculty.account, due: day(1) }), /not in service/);
});

test("staff ask for themselves; open loans and dates are respected; the requester can cancel before the hand-over", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, hod = as.get("hod")!, student = as.get("student")!;
  const out = await issueLoan(admin, { item: kit.drone, kind: "equipment", borrower: hod.account, due: day(5) });
  const early = await requestEquipment(faculty, { item: kit.drone, purpose: "Field survey", from: day(3), to: day(4) });
  assert.equal((await find(faculty, early))?.awaiting_supervisor, false, "staff need no supervisor");
  await rejects(() => decideEquipmentRequest(admin, { request: early, decision: "approved", reason: "x" }), /not due back/);
  const later = await requestEquipment(faculty, { item: kit.drone, purpose: "Field survey", from: day(7), to: day(8) });
  await decideEquipmentRequest(admin, { request: later, decision: "approved", reason: "After the current loan" });
  await rejects(() => handOverEquipment(admin, later), /within the approved dates/);
  await rejects(() => cancelEquipmentRequest(student, later), /no longer be cancelled/);
  await cancelEquipmentRequest(faculty, later);
  assert.equal((await find(admin, later))?.state, "cancelled");
  await cancelEquipmentRequest(faculty, early);
  await returnLoan(admin, { loan: out, condition: "good" });
  // A teacher declining a student's request closes it without reaching the office.
  const declined = await requestEquipment(student, { item: kit.drone, purpose: "Club project", from: day(1), to: day(1), supervisor: faculty.account });
  await endorseEquipmentRequest(faculty, { request: declined, decision: "declined", reason: "Needs a safety briefing first" });
  assert.deepEqual([(await find(student, declined))?.state, (await find(student, declined))?.reason], ["declined", "Needs a safety briefing first"]);
  await rejects(() => decideEquipmentRequest(admin, { request: declined, decision: "approved", reason: "x" }), /already decided/);
});
