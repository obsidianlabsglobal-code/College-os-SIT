// covers: SA-018, FC-020 (study materials hub, 10 Dec)
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { addResource, withdrawResource } from "../lib/course-delivery";
import { materialTargets, studyMaterials } from "../lib/study-materials";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution, offering = fixtures.offering;
const file = (text: string) => ({ filename: "unit1.pdf", mime: "application/pdf", bytes: Buffer.from(text) });
const prefix = `Materials test ${randomUUID().slice(0, 8)}`;

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const { rows: [p] } = await owner.query(`SELECT m.account_id FROM membership m WHERE m.institution_id=$1 AND m.role='principal' AND m.ended_at IS NULL LIMIT 1`, [i]);
  if (p) as.set("principal", { account: p.account_id, role: "principal", institution: i });
});
after(async () => {
  await owner.query(`DELETE FROM notification WHERE institution_id=$1 AND kind='material' AND entity_id IN (SELECT id FROM course_resource WHERE institution_id=$1 AND title LIKE $2)`, [i, `${prefix}%`]);
  await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id IN (SELECT id FROM course_resource WHERE institution_id=$1 AND title LIKE $2)", [i, `${prefix}%`]);
  await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND title LIKE $2", [i, `${prefix}%`]);
  await Promise.all([db.end(), owner.end()]);
});

test("any responsible staff member can share a file with a class's subject; its students see it and are told", async () => {
  const student = as.get("student")!;
  for (const alias of ["faculty", "hod", "admin", "principal"]) {
    assert.ok((await materialTargets(as.get(alias)!)).some(t => t.id === offering), `${alias} can pick the subject`);
  }
  assert.equal((await materialTargets(student)).length, 0, "students cannot share");
  assert.ok(!(await materialTargets(as.get("replacement")!)).some(t => t.id === offering), "another teacher cannot pick a subject they do not teach");

  const id = await addResource(as.get("hod")!, { offering, title: `${prefix} unit 1`, note: "Read before Monday" }, file("%PDF unit one"));
  const seen = await studyMaterials(student);
  const mine = seen.find(m => m.id === id);
  assert.ok(mine, "the subject's student sees it");
  assert.equal(mine.manage, false);
  assert.equal(mine.note, "Read before Monday");
  assert.ok((await studyMaterials(as.get("faculty")!)).find(m => m.id === id)?.manage, "the subject's teacher may replace or remove it");
  for (const alias of ["outsider", "tenant", "replacement"]) assert.ok(!(await studyMaterials(as.get(alias)!)).some(m => m.id === id), `${alias} cannot see it`);

  const told = await owner.query("SELECT recipient_id,title FROM notification WHERE institution_id=$1 AND kind='material' AND entity_id=$2", [i, id]);
  assert.ok(told.rows.some(r => r.recipient_id === student.account), "the student gets an inbox note");
  assert.ok(!told.rows.some(r => r.recipient_id === as.get("hod")!.account), "never the person who shared it");
  assert.match(told.rows[0].title, /^New study material: /);

  await assert.rejects(() => withdrawResource(student, id), (e: unknown) => e instanceof WorkflowError);
  await withdrawResource(as.get("admin")!, id);
  assert.ok(!(await studyMaterials(student)).some(m => m.id === id), "a removed file disappears for students");
});

// covers: SA-018, FC-020
test("Today reads only the newest four authorized materials and leaves the directory intact", async () => {
  const student = as.get("student")!;
  for (let n = 0; n < 5; n++) {
    await addResource(as.get("faculty")!, { offering, title: `${prefix} handout ${n}`, note: "" }, file("%PDF handout"));
  }
  const directory = await studyMaterials(student);
  assert.ok(directory.length >= 5);
  const latest = await studyMaterials(student, { limit: 4 });
  assert.deepEqual(latest, directory.slice(0, 4));
  assert.ok(!(await studyMaterials(as.get("tenant")!, { limit: 4 })).some(m => m.title.startsWith(prefix)));
});
