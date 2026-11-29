// covers: AD-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { adminCatalog, catalogRetirements, changeCatalog, retireCatalog } from "../lib/academics";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const ids = { course: randomUUID(), section: randomUUID(), offering: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, ids.course, fixtures.department, `Old Machines ${tag}`]);
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, ids.section, `Section Z ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, ids.offering, ids.course, ids.section, fixtures.term]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, ids.offering, as.get("student")!.account]);
});
after(async () => {
  await owner.query("DELETE FROM catalog_retirement WHERE institution_id=$1 AND entity_id IN ($2,$3)", [i, ids.course, ids.section]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3)", [i, ids.course, ids.section]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id IN (SELECT id FROM offering WHERE institution_id=$1 AND (course_id=$2 OR section_id=$3))", [i, ids.course, ids.section]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (SELECT id FROM offering WHERE institution_id=$1 AND (course_id=$2 OR section_id=$3))", [i, ids.course, ids.section]);
  await owner.query("DELETE FROM offering WHERE institution_id=$1 AND (course_id=$2 OR section_id=$3)", [i, ids.course, ids.section]);
  await owner.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [i, ids.course]);
  await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [i, ids.section]);
  await Promise.all([db.end(), owner.end()]);
});

test("the office retires a course with no current roster, blocks new offerings for it, and can restore it", async () => {
  const admin = as.get("admin")!;
  const retire = { entity: "course", id: ids.course, action: "retired", reason: "Replaced in the 2026 scheme" };
  for (const alias of ["hod", "faculty", "student", "principal"]) await rejects(() => retireCatalog(as.get(alias)!, retire));
  await rejects(() => retireCatalog({ ...as.get("tenant")!, role: "admin" }, retire));
  await rejects(() => retireCatalog(admin, { ...retire, reason: " " }));
  await rejects(() => retireCatalog(admin, retire), /End those rosters/);
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
  await rejects(() => retireCatalog(admin, { ...retire, action: "restored" }), /not retired/);
  await retireCatalog(admin, retire);
  await rejects(() => retireCatalog(admin, retire), /already retired/);
  await retireCatalog(admin, { entity: "section", id: ids.section, action: "retired", reason: "Section merged" });
  const catalog = await adminCatalog(admin);
  assert.ok(!catalog.courses.some(c => c.id === ids.course) && !catalog.sections.some(s => s.id === ids.section), "retired records leave the choices");
  assert.ok(catalog.offerings.some(o => o.id === ids.offering), "existing offerings stay");
  await rejects(() => changeCatalog(admin, { operation: "offering", course: ids.course, section: fixtures.section, term: fixtures.term }), /retired/);
  await rejects(() => changeCatalog(admin, { operation: "offering", course: fixtures.course, section: ids.section, term: fixtures.term }), /retired/);
  let state = await catalogRetirements(admin);
  assert.deepEqual(state.retired.filter(r => r.name.includes(tag)).map(r => r.entity).sort(), ["course", "section"]);
  await retireCatalog(admin, { ...retire, action: "restored", reason: "Still taught to repeaters" });
  state = await catalogRetirements(admin);
  assert.deepEqual(state.history.filter(h => h.name.includes(tag)).map(h => [h.entity, h.action, h.changed_by]),
    [["course", "restored", "Mira Bose"], ["section", "retired", "Mira Bose"], ["course", "retired", "Mira Bose"]]);
  assert.ok((await adminCatalog(admin)).courses.some(c => c.id === ids.course));
  await changeCatalog(admin, { operation: "offering", course: ids.course, section: fixtures.section, term: fixtures.term });
  for (const alias of ["hod", "principal"]) assert.deepEqual(await catalogRetirements(as.get(alias)!), { retired: [], history: [] });
  assert.ok(!(await catalogRetirements({ ...as.get("tenant")!, role: "admin" })).history.some(h => h.name?.includes(tag)));
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, ids.course]);
  assert.deepEqual(rows.map(r => r.action), ["academic.course_retired", "academic.course_restored"]);
});
