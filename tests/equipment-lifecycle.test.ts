// covers: OP-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { cancelEquipmentRequest, changeLifecycle, decideDisposal, decideEquipmentRequest, equipmentLifecycle, requestableEquipment, requestEquipment } from "../lib/equipment";
import { equipmentStatus, issueLoan, moveEquipment, returnLoan } from "../lib/operations";
import { completeMaintenance, scheduleMaintenance } from "../lib/equipment-maintenance";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const kit = { projector: randomUUID(), printer: randomUUID() }, room = randomUUID();
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));
const item = async (scope: Scope, id: string) => (await equipmentLifecycle(scope)).find(e => e.id === id);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional AV room'),($1,$4,$5,'equipment','Fictional AV room'),($1,$6,$7,'room','Fictional block')",
    [i, kit.projector, `Projector ${tag}`, kit.printer, `3D printer ${tag}`, room, `Room ${tag}`]);
});
after(async () => {
  const items = Object.values(kit);
  for (const table of ["equipment_request", "custody_loan", "equipment_lifecycle_change", "equipment_move", "equipment_maintenance"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND resource_id=ANY($2)`, [i, items]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, [...items, room]]);
  await Promise.all([db.end(), owner.end()]);
});

test("equipment goes for repair, back into service, and is retired only when it is back and not reserved", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!;
  assert.equal((await item(admin, kit.projector))?.lifecycle, "in_service");
  for (const other of [faculty, student, as.get("hod")!]) {
    assert.deepEqual(await equipmentLifecycle(other), [], `${other.role} does not read the lifecycle register`);
    await rejects(() => changeLifecycle(other, { item: kit.projector, to: "under_repair", reason: "x" }), /unavailable|out of date|can do this/);
  }
  await rejects(() => changeLifecycle({ ...as.get("tenant")!, role: "admin" }, { item: kit.projector, to: "under_repair", reason: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => changeLifecycle(admin, { item: kit.projector, to: "disposed", reason: "x" }), /not available/);
  await rejects(() => changeLifecycle(admin, { item: kit.projector, to: "in_service", reason: "x" }), /not available/);

  await changeLifecycle(admin, { item: kit.projector, to: "under_repair", reason: "Lamp failed" });
  assert.equal((await equipmentStatus(admin)).find(e => e.id === kit.projector)?.state, "under repair");
  assert.ok(!(await requestableEquipment(faculty)).some(e => e.id === kit.projector), "equipment under repair is not offered");
  await rejects(() => requestEquipment(faculty, { item: kit.projector, purpose: "Seminar", from: day(1), to: day(1) }), /not in service/);
  await rejects(() => issueLoan(admin, { item: kit.projector, kind: "equipment", borrower: faculty.account, due: day(2) }), /not in service/);
  await moveEquipment(admin, { item: kit.projector, location: "Fictional repair bench", reason: "Sent for repair" });
  await changeLifecycle(admin, { item: kit.projector, to: "in_service", reason: "New lamp fitted" });

  const loan = await issueLoan(admin, { item: kit.projector, kind: "equipment", borrower: faculty.account, due: day(2) });
  await rejects(() => changeLifecycle(admin, { item: kit.projector, to: "retired", reason: "Too old" }), /out on loan/);
  assert.equal((await item(admin, kit.projector))?.custodian, "Riya Rao", "the register names the current custodian");
  await returnLoan(admin, { loan, condition: "good" });
  const reserved = await requestEquipment(faculty, { item: kit.projector, purpose: "Workshop", from: day(4), to: day(5) });
  await decideEquipmentRequest(admin, { request: reserved, decision: "approved", reason: "Free" });
  await rejects(() => changeLifecycle(admin, { item: kit.projector, to: "retired", reason: "Too old" }), /approved request/);
  await cancelEquipmentRequest(faculty, reserved);
  await changeLifecycle(admin, { item: kit.projector, to: "retired", reason: "Replaced by a newer model" });

  assert.equal((await equipmentStatus(admin)).find(e => e.id === kit.projector)?.state, "retired");
  assert.ok(!(await requestableEquipment(student)).some(e => e.id === kit.projector));
  await rejects(() => issueLoan(admin, { item: kit.projector, kind: "equipment", borrower: faculty.account, due: day(2) }), /not in service/);
  await rejects(() => moveEquipment(admin, { item: kit.projector, location: "Fictional store", reason: "Storage" }), /cannot be moved/);
  // The database refuses the same, whatever the caller.
  await assert.rejects(owner.query("INSERT INTO custody_loan (institution_id,resource_id,borrower_id,due_on,issued_by) VALUES ($1,$2,$3,current_date+1,$4)",
    [i, kit.projector, faculty.account, admin.account]), /not in service/);
  await assert.rejects(owner.query("INSERT INTO equipment_move (institution_id,resource_id,from_location,to_location,reason,moved_by) VALUES ($1,$2,'a','b','x',$3)",
    [i, kit.projector, admin.account]), /cannot be moved/);
  await assert.rejects(owner.query("UPDATE equipment_request SET state='approved' WHERE institution_id=$1 AND id=$2", [i, reserved]), /not in service/);
  await assert.rejects(owner.query("UPDATE campus_resource SET lifecycle='retired' WHERE institution_id=$1 AND id=$2", [i, room]),
    /campus_resource_lifecycle_kind/);

  const history = (await item(admin, kit.projector))!.history;
  assert.deepEqual(history.map(h => [h.from_state, h.to_state, h.reason, h.by]), [["in_service", "under_repair", "Lamp failed", "Mira Bose"],
    ["under_repair", "in_service", "New lamp fitted", "Mira Bose"], ["in_service", "retired", "Replaced by a newer model", "Mira Bose"]]);
  const audited = (await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action LIKE 'equipment.%' ORDER BY id", [i, kit.projector])).rows;
  assert.deepEqual(audited.map(a => a.action), ["equipment.under_repair", "equipment.moved", "equipment.in_service", "equipment.retired"]);
});

test("disposal of a retired item needs the principal; a disposed item is final", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!;
  await changeLifecycle(admin, { item: kit.printer, to: "retired", reason: "Nozzle assembly no longer made" });
  const first = await changeLifecycle(admin, { item: kit.printer, to: "disposed", reason: "Send to the e-waste recycler" });
  assert.equal((await item(admin, kit.printer))?.lifecycle, "retired", "a proposal changes nothing yet");
  assert.equal((await item(principal, kit.printer))?.proposal?.proposer, "Mira Bose");
  await rejects(() => changeLifecycle(admin, { item: kit.printer, to: "disposed", reason: "Again" }), /already waiting/);
  await rejects(() => changeLifecycle(admin, { item: kit.printer, to: "in_service", reason: "Changed my mind" }), /waiting for the principal/);
  await rejects(() => decideDisposal(admin, { change: first, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  await rejects(() => decideDisposal({ ...as.get("tenant")!, role: "principal" }, { change: first, decision: "approved", reason: "x" }), /unavailable|out of date|can do this/);
  await decideDisposal(principal, { change: first, decision: "declined", reason: "Offer it to the school first" });
  assert.equal((await item(admin, kit.printer))?.lifecycle, "retired");
  const second = await changeLifecycle(admin, { item: kit.printer, to: "disposed", reason: "No school wanted it" });
  await decideDisposal(principal, { change: second, decision: "approved", reason: "Recycle with a certificate" });
  await rejects(() => decideDisposal(principal, { change: second, decision: "approved", reason: "Twice" }), /already decided/);
  const gone = (await item(admin, kit.printer))!;
  assert.equal(gone.lifecycle, "disposed");
  assert.deepEqual(gone.history.slice(1).map(h => [h.to_state, h.state, h.decider, h.decision_reason]), [
    ["disposed", "declined", "Leela Varma", "Offer it to the school first"], ["disposed", "approved", "Leela Varma", "Recycle with a certificate"]]);
  for (const to of ["in_service", "under_repair", "retired", "disposed"] as const) await rejects(() => changeLifecycle(admin, { item: kit.printer, to, reason: "x" }), /not available/);
  await rejects(() => scheduleMaintenance(admin, { item: kit.printer, task: "Check", due: day(3) }), /Choose equipment/);
});

test("a service that retires an item retires it in the lifecycle", async () => {
  const admin = as.get("admin")!;
  await owner.query("UPDATE campus_resource SET lifecycle='in_service' WHERE institution_id=$1 AND id=$2", [i, kit.projector]);
  const service = await scheduleMaintenance(admin, { item: kit.projector, task: `Annual check ${tag}`, due: day(1) });
  await completeMaintenance(admin, { service, outcome: "retired", note: "Board burnt out" });
  const after = (await item(admin, kit.projector))!;
  assert.equal(after.lifecycle, "retired");
  assert.equal(after.history.at(-1)?.reason, "Retired at service: Board burnt out");
});
