// covers: OP-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { recordHistories, recordHistory } from "../lib/record-history";
import { decideBooking, endorseBooking, issueLoan, moveEquipment, requestBooking, returnLoan } from "../lib/operations";
import { changeLifecycle, decideEquipmentRequest, endorseEquipmentRequest, requestEquipment } from "../lib/equipment";
import { assignRequest, createRequest } from "../lib/connected";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const lab = randomUUID(), kit = randomUUID();
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));
const steps = (rows: { action: string; actor: string | null }[] | null) => rows?.map(r => [r.action, r.actor]) ?? null;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','History block'),($1,$4,$5,'equipment','History store')",
    [i, lab, `History lab ${tag}`, kit, `History meter ${tag}`]);
});
after(async () => {
  const requests = (await owner.query("SELECT id FROM service_request WHERE institution_id=$1 AND description LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [i, requests]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, requests]);
  await owner.query("DELETE FROM service_request WHERE institution_id=$1 AND id=ANY($2)", [i, requests]);
  for (const table of ["equipment_request", "custody_loan", "equipment_lifecycle_change", "equipment_move"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND resource_id=$2`, [i, kit]);
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2", [i, lab]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id IN ($2,$3)", [i, lab, kit]);
  await Promise.all([db.end(), owner.end()]);
});

test("a room booking's history shows each decision to the people on it, and to nobody else", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const start = `${day(6)}T16:00`;
  const booking = await requestBooking(student, { room: lab, purpose: `Project demo ${tag}`, supervisor: faculty.account, start, minutes: 60 });
  await endorseBooking(faculty, { booking, decision: "endorsed", reason: "I will attend" });
  await decideBooking(admin, { booking, decision: "approved", reason: "Free" });
  assert.deepEqual(steps(await recordHistory(admin, "booking", booking)), [["booking.requested", "Asha Sen"], ["booking.endorsed", "Riya Rao"], ["booking.approved", "Mira Bose"]]);
  assert.deepEqual(steps(await recordHistory(faculty, "booking", booking))?.map(s => s[0]), ["booking.requested", "booking.endorsed", "booking.approved"], "the supervising teacher reads it");
  assert.deepEqual(steps(await recordHistory(student, "booking", booking)), [["booking.requested", "Asha Sen"], ["booking.endorsed", null], ["booking.approved", null]],
    "the student sees their own steps by name and staff steps without names");
  assert.equal((await recordHistory(admin, "booking", booking))?.[2].label, "Approved");
  for (const other of [as.get("outsider")!, as.get("replacement")!, as.get("hod")!, as.get("principal")!, { ...as.get("tenant")!, role: "admin" as const }, { ...faculty, role: "hod" as const }])
    assert.equal(await recordHistory(other, "booking", booking), null, `${other.role} cannot read it`);
  assert.equal(await recordHistory(admin, "service_request", booking), null, "a record is read only as its own kind");
  assert.equal((await recordHistories(admin, "booking", ["not-an-id", booking])).size, 1);
});

test("equipment shows its loans, moves and state changes to the office and principal; a request and a loan show theirs to the people on them", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const loan = await issueLoan(admin, { item: kit, kind: "equipment", borrower: faculty.account, due: day(1) });
  await returnLoan(admin, { loan, condition: "good" });
  await moveEquipment(admin, { item: kit, location: `History bench ${tag}`, reason: "Calibration" });
  await changeLifecycle(admin, { item: kit, to: "under_repair", reason: "Display flickers" });
  await changeLifecycle(admin, { item: kit, to: "in_service", reason: "Display replaced" });
  const ask = await requestEquipment(student, { item: kit, purpose: "Lab practice", from: day(2), to: day(3), supervisor: faculty.account });
  await endorseEquipmentRequest(faculty, { request: ask, decision: "approved", reason: "Supervised" });
  await decideEquipmentRequest(admin, { request: ask, decision: "approved", reason: "Collect on the day" });

  const item = (await recordHistory(principal, "equipment", kit))!;
  assert.deepEqual(item.map(s => s.action), ["loan.issued_equipment", "loan.returned_good", "equipment.moved", "equipment.under_repair", "equipment.in_service",
    "equipment_request.requested", "equipment_request.endorsed", "equipment_request.approved"]);
  assert.deepEqual(item.map(s => s.label).slice(0, 5), ["Lent", "Returned in good condition", "Moved", "Sent for repair", "Returned to service"]);
  assert.deepEqual(steps(await recordHistory(admin, "equipment", kit)), steps(item));
  for (const other of [faculty, student, as.get("hod")!, { ...as.get("tenant")!, role: "admin" as const }]) assert.equal(await recordHistory(other, "equipment", kit), null);
  assert.equal(await recordHistory(admin, "equipment", lab), null, "rooms are not equipment");

  assert.deepEqual(steps(await recordHistory(student, "equipment_request", ask)), [["equipment_request.requested", "Asha Sen"], ["equipment_request.endorsed", null],
    ["equipment_request.approved", null]]);
  assert.equal((await recordHistory(faculty, "equipment_request", ask))?.length, 3);
  assert.equal(await recordHistory(as.get("outsider")!, "equipment_request", ask), null);
  assert.deepEqual(steps(await recordHistory(faculty, "loan", loan)), [["loan.issued_equipment", "Mira Bose"], ["loan.returned_good", "Mira Bose"]]);
  assert.equal(await recordHistory(student, "loan", loan), null, "someone else's loan");
});

test("a service request's history is the student's and the office's alone, and ends with the person who left", async () => {
  const admin = as.get("admin")!, student = as.get("student")!;
  await createRequest(student, `History letter ${tag}`);
  const { rows: [{ id }] } = await owner.query("SELECT id FROM service_request WHERE institution_id=$1 AND description=$2", [i, `History letter ${tag}`]);
  await assignRequest(admin, id, admin.account);
  assert.deepEqual(steps(await recordHistory(admin, "service_request", id)), [["service_request.submitted", "Asha Sen"], ["service_request.assigned", "Mira Bose"]]);
  assert.deepEqual(steps(await recordHistory(student, "service_request", id)), [["service_request.submitted", "Asha Sen"], ["service_request.assigned", null]]);
  assert.equal((await recordHistory(student, "service_request", id))?.[1].label, "Owner assigned");
  for (const other of [as.get("outsider")!, as.get("faculty")!, as.get("principal")!, { ...as.get("tenant")!, role: "admin" as const }])
    assert.equal(await recordHistory(other, "service_request", id), null);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, student.account]);
  try {
    assert.equal(await recordHistory(student, "service_request", id), null, "access is checked when the history is read");
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, student.account]);
  }
  const content = await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND (ref LIKE '%History letter%')", [i, id]);
  assert.equal(content.rows[0].n, 0, "the history holds metadata only");
});
