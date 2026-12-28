// covers: FC-003
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { changeBatch, classBatches, sectionBatches } from "../lib/lab-batches";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const accounts = new Map<string, string>();
const actor = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ account: accounts.get(alias)!, role, institution });
const tag = randomUUID().slice(0, 8);
const batches: string[] = [randomUUID(), randomUUID()];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["admin", "faculty", "student", "outsider", "tenant", "replacement", "hod"]) {
    const { rows: [user] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    accounts.set(alias, user.id);
  }
  for (const [n, id] of batches.entries()) await owner.query("INSERT INTO lab_batch (institution_id,id,section_id,number,name,created_by) VALUES ($1,$2,$3,$4,$5,$6)",
    [f.institution, id, f.section, 8 + n, `Group ${8 + n} ${tag}`, accounts.get("admin")]);
});

after(async () => {
  try {
    await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, batches]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, batches]);
    await owner.query("DELETE FROM lab_batch_member WHERE institution_id=$1 AND batch_id=ANY($2)", [f.institution, batches]);
    await owner.query("DELETE FROM lab_batch WHERE institution_id=$1 AND id=ANY($2)", [f.institution, batches]);
  } finally {
    await Promise.all([db.end(), owner.end()]);
  }
});

test("a teacher moves their own students between the section's lab batches; the office still creates batches", async () => {
  const teacher = actor("faculty", "faculty"), student = accounts.get("student")!;
  const before = (await owner.query("SELECT batch_id FROM lab_batch_member WHERE institution_id=$1 AND section_id=$2 AND student_id=$3", [f.institution, f.section, student])).rows[0]?.batch_id;
  try {
    const view = (await classBatches(teacher, f.offering))!;
    assert.equal(view.section, f.section);
    assert.deepEqual(view.batches.filter(b => batches.includes(b.id)).map(b => b.number), [8, 9]);

    await changeBatch(teacher, { operation: "assign", batch: batches[0], student });
    assert.equal((await classBatches(teacher, f.offering))!.placed[student], batches[0]);
    await changeBatch(teacher, { operation: "assign", batch: batches[1], student });
    assert.equal((await classBatches(teacher, f.offering))!.placed[student], batches[1], "a move replaces the earlier batch");
    const office = (await sectionBatches(actor("admin", "admin"))).find(s => s.id === f.section)!;
    assert.equal(office.students.find(s => s.id === student)!.batch_id, batches[1], "the office sees the teacher's change");
    const { rows: [event] } = await owner.query(`SELECT actor_id,action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND subject_id=$3
      ORDER BY occurred_at DESC LIMIT 1`, [f.institution, batches[1], student]);
    assert.deepEqual([event.actor_id, event.action], [teacher.account, "lab_batch.assigned"]);

    await changeBatch(teacher, { operation: "remove", section: f.section, student });
    assert.equal((await classBatches(teacher, f.offering))!.placed[student], undefined);

    // Denials: creating batches, a teacher not on the course, a student not on the teacher's course, other roles and colleges.
    await rejects(() => changeBatch(teacher, { operation: "create", section: f.section, number: 7, name: `Extra ${tag}` }), /unavailable|out of date|can do this/);
    await rejects(() => changeBatch(actor("replacement", "faculty"), { operation: "assign", batch: batches[0], student }), /course you teach/);
    await rejects(() => changeBatch(actor("replacement", "faculty"), { operation: "remove", section: f.section, student }), /course you teach/);
    await rejects(() => changeBatch(teacher, { operation: "assign", batch: batches[0], student: accounts.get("outsider")! }), /course you teach/);
    await rejects(() => changeBatch(actor("faculty", "faculty", f.otherInstitution), { operation: "assign", batch: batches[0], student }), /unavailable|out of date|can do this/);
    for (const [alias, role] of [["student", "student"], ["hod", "hod"], ["tenant", "student"]] as const)
      await rejects(() => changeBatch(actor(alias, role), { operation: "assign", batch: batches[0], student }), /unavailable|out of date|can do this/);
    await rejects(() => changeBatch(actor("student", "faculty"), { operation: "assign", batch: batches[0], student }), /unavailable|out of date|can do this/);
    assert.equal((await classBatches(teacher, f.offering))!.placed[student], undefined, "refused moves change nothing");

    assert.equal(await classBatches(actor("replacement", "faculty"), f.offering), null);
    assert.equal(await classBatches(actor("student", "student"), f.offering), null);
    assert.equal(await classBatches(actor("hod", "hod"), f.offering), null);
    assert.equal(await classBatches(actor("faculty", "faculty", f.otherInstitution), f.offering), null);
  } finally {
    if (before) await owner.query(`INSERT INTO lab_batch_member (institution_id,section_id,student_id,batch_id,assigned_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (institution_id,section_id,student_id) DO UPDATE SET batch_id=EXCLUDED.batch_id`, [f.institution, f.section, student, before, accounts.get("admin")]);
  }
});
