// covers: OP-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { equipmentMoves, equipmentStatus, moveEquipment } from "../lib/operations";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const ids = { meter: randomUUID(), twin: randomUUID(), room: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'equipment','EEE store'),($1,$4,$3,'equipment','Machines lab'),
    ($1,$5,$6,'room','EEE block')`, [i, ids.meter, `Power analyser ${tag}`, ids.twin, ids.room, `Room ${tag}`]);
});
after(async () => {
  await owner.query("DELETE FROM equipment_move WHERE institution_id=$1 AND resource_id IN ($2,$3)", [i, ids.meter, ids.twin]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3)", [i, ids.meter, ids.twin]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id IN ($2,$3,$4)", [i, ids.meter, ids.twin, ids.room]);
  await Promise.all([db.end(), owner.end()]);
});

test("the office moves equipment with a reason and keeps where it was", async () => {
  const admin = as.get("admin")!;
  const move = { item: ids.meter, location: "High voltage lab", reason: "Needed for the transformer practical" };
  for (const alias of ["student", "faculty", "hod", "principal"]) await rejects(() => moveEquipment(as.get(alias)!, move));
  await rejects(() => moveEquipment({ ...as.get("tenant")!, role: "admin" }, move));
  await rejects(() => moveEquipment(admin, { ...move, item: ids.room }), /unavailable|out of date|can do this/);
  await rejects(() => moveEquipment(admin, { ...move, reason: " " }));
  await rejects(() => moveEquipment(admin, { ...move, location: "EEE store" }), /already there/);
  await rejects(() => moveEquipment(admin, { ...move, location: "Machines lab" }), /already at that location/);
  await moveEquipment(admin, move);
  await moveEquipment(admin, { ...move, location: "EEE store", reason: "Practical finished" });
  const history = (await equipmentMoves(admin)).filter(m => m.item === `Power analyser ${tag}`);
  assert.deepEqual(history.map(m => [m.from_location, m.to_location, m.moved_by]), [["High voltage lab", "EEE store", "Mira Bose"], ["EEE store", "High voltage lab", "Mira Bose"]]);
  assert.equal((await equipmentStatus(as.get("hod")!)).find(e => e.id === ids.meter)?.location, "EEE store", "department heads see the current place");
  for (const alias of ["student", "faculty", "hod", "principal"]) assert.deepEqual(await equipmentMoves(as.get(alias)!), []);
  assert.deepEqual(await equipmentMoves({ ...as.get("tenant")!, role: "admin" }), []);
  const { rows } = await owner.query("SELECT action,revision,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, ids.meter]);
  assert.deepEqual(rows.map(r => [r.action, r.subject_id]), [["equipment.moved", null], ["equipment.moved", null]]);
});
