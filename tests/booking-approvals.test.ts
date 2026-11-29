// covers: OP-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { bookings, decideBooking, endorseBooking, requestBooking } from "../lib/operations";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const lab = randomUUID();
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const local = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [i, lab, `Lab ${tag}`]);
});
after(async () => {
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (SELECT id FROM facility_booking WHERE institution_id=$1 AND resource_id=$2)", [i, lab]);
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2", [i, lab]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, lab]);
  await Promise.all([db.end(), owner.end()]);
});

test("a student's lab request needs the supervising teacher, then the office, each with a reason and a new revision", async () => {
  const student = as.get("student")!, faculty = as.get("faculty")!, admin = as.get("admin")!;
  const slot = { room: lab, purpose: `Inverter test ${tag}`, supervisor: faculty.account, start: local(40), minutes: 60 };
  const id = await requestBooking(student, slot);
  assert.equal((await bookings(admin)).find(b => b.id === id)?.awaiting_supervisor, true);
  await rejects(() => decideBooking(admin, { booking: id, decision: "approved", reason: "x" }), /not endorsed/);
  for (const alias of ["replacement", "student", "admin", "hod", "principal"]) await rejects(() => endorseBooking(as.get(alias)!, { booking: id, decision: "endorsed", reason: "x" }));
  await rejects(() => endorseBooking({ ...faculty, institution: fixtures.otherInstitution }, { booking: id, decision: "endorsed", reason: "x" }));
  await rejects(() => endorseBooking(faculty, { booking: id, decision: "endorsed", reason: " " }));
  await endorseBooking(faculty, { booking: id, decision: "endorsed", reason: "I will supervise" });
  await rejects(() => endorseBooking(faculty, { booking: id, decision: "declined", reason: "x" }), /already endorsed/);
  await decideBooking(admin, { booking: id, decision: "approved", reason: "Lab assistant on duty" });
  const done = (await bookings(student)).find(b => b.id === id)!;
  assert.deepEqual([done.state, done.endorse_reason, done.reason, done.revision], ["approved", "I will supervise", "Lab assistant on duty", 3]);
  const { rows } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, id]);
  assert.deepEqual(rows.map(r => [r.action, r.revision]), [["booking.requested", null], ["booking.endorsed", 2], ["booking.approved", 3]]);

  // The supervisor can stop a request before it reaches the office.
  const other = await requestBooking(student, { ...slot, purpose: `Late build ${tag}`, start: local(80) });
  await endorseBooking(faculty, { booking: other, decision: "declined", reason: "I am away that day" });
  assert.deepEqual((await bookings(student)).filter(b => b.id === other).map(b => [b.state, b.reason]), [["declined", "I am away that day"]]);
  await rejects(() => decideBooking(admin, { booking: other, decision: "approved", reason: "x" }), /already decided/);

  // Staff requests have no supervisor step.
  const staff = await requestBooking(faculty, { room: lab, purpose: `Calibration ${tag}`, start: local(100), minutes: 60 });
  assert.equal((await bookings(admin)).find(b => b.id === staff)?.awaiting_supervisor, false);
  await decideBooking(admin, { booking: staff, decision: "approved", reason: "Free slot" });
});
