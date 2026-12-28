// covers: DH-019
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { completeMaintenance, maintenanceSchedule, scheduleMaintenance } from "../lib/equipment-maintenance";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const [scope, room, other] = [randomUUID(), randomUUID(), randomUUID()];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional EEE lab'),($1,$4,$5,'room','Fictional EEE lab')`,
    [i, scope, `Test oscilloscope ${scope.slice(0, 6)}`, room, `Test room ${room.slice(0, 6)}`]);
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','Fictional lab')`,
    [fixtures.otherInstitution, other, `Test meter ${other.slice(0, 6)}`]);
});
after(async () => {
  await owner.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM equipment_maintenance WHERE resource_id=ANY($1))", [[scope, room, other]]);
  await owner.query("DELETE FROM equipment_maintenance WHERE resource_id=ANY($1)", [[scope, room, other]]);
  await owner.query("DELETE FROM campus_resource WHERE id=ANY($1)", [[scope, room, other]]);
  await owner.end(); await db.end();
});

test("the office schedules and records equipment services; department heads read the schedule", async () => {
  const admin = as.get("admin")!, hod = as.get("hod")!;
  const due = day(14);
  for (const alias of ["hod", "faculty", "principal", "student"]) await rejects(() => scheduleMaintenance(as.get(alias)!, { item: scope, task: "Calibrate", due }));
  await rejects(() => scheduleMaintenance({ ...admin, institution: fixtures.otherInstitution }, { item: other, task: "Calibrate", due }), /unavailable|out of date|can do this/);
  await rejects(() => scheduleMaintenance(admin, { item: other, task: "Other college item", due }), /this college/);
  await rejects(() => scheduleMaintenance(admin, { item: room, task: "A room is not equipment", due }), /this college/);
  await rejects(() => scheduleMaintenance(admin, { item: scope, task: "In the past", due: day(-1) }), /today/);
  await rejects(() => scheduleMaintenance(admin, { item: scope, task: " ", due }));

  const service = await scheduleMaintenance(admin, { item: scope, task: "Calibrate probes", due });
  await rejects(() => scheduleMaintenance(admin, { item: scope, task: "Second open service", due }), /already/);
  const seen = (await maintenanceSchedule(hod)).find(m => m.id === scope)!;
  assert.deepEqual([seen.task, seen.due_on, seen.overdue, seen.last_outcome], ["Calibrate probes", due, false, null]);
  for (const alias of ["faculty", "student", "principal"]) assert.deepEqual(await maintenanceSchedule(as.get(alias)!), []);
  assert.ok(!(await maintenanceSchedule({ ...hod, institution: fixtures.otherInstitution })).length, "no membership in the other college");

  await owner.query("UPDATE equipment_maintenance SET due_on=current_date-3 WHERE id=$1", [service]);
  assert.equal((await maintenanceSchedule(admin)).find(m => m.id === scope)?.overdue, true);
  await rejects(() => completeMaintenance(hod, { service, outcome: "serviced" }));
  await completeMaintenance(admin, { service, outcome: "needs_repair", note: "Channel 2 drifts" });
  await rejects(() => completeMaintenance(admin, { service, outcome: "serviced" }), /unavailable|out of date|can do this/);
  const after = (await maintenanceSchedule(hod)).find(m => m.id === scope)!;
  assert.deepEqual([after.service_id, after.overdue, after.last_outcome, after.last_done_on], [null, false, "needs_repair", day(0)]);
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE entity_id=$1 ORDER BY id", [service]);
  assert.deepEqual(rows.map(r => r.action), ["maintenance.scheduled", "maintenance.needs_repair"]);
  // A new service can be scheduled once the last one is closed.
  await scheduleMaintenance(admin, { item: scope, task: "Replace channel 2 board", due });
});
