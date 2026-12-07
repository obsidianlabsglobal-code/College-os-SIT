import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { canReadCourseFile, courseFile, courseFileOfferings, signCourseFile } from "../lib/course-file";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const offerings = [fixtures.offering, fixtures.otherOffering, fixtures.otherDepartmentOffering];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

const clean = () => owner.query("DELETE FROM course_file_signoff WHERE institution_id=$1 AND offering_id=ANY($2)", [i, offerings]);
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await clean();
});
after(async () => { await clean(); await Promise.all([db.end(), owner.end()]); });

async function ended<T>(alias: string, run: () => Promise<T>) {
  const { account, role } = as.get(alias)!;
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role=$3", [i, account, role]);
  try { return await run(); } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role=$3", [i, account, role]);
  }
}

test("the course file opens for the offering's teacher and its department head only", async () => {
  const file = await courseFile(as.get("faculty")!, fixtures.offering);
  assert.equal(file?.course.offering_id, fixtures.offering);
  assert.ok(file?.course.teachers.length);
  assert.equal(file?.can_sign, false);
  assert.equal((await courseFile(as.get("hod")!, fixtures.offering))?.can_sign, true);
  for (const alias of ["student", "replacement", "admin", "principal", "outsider", "tenant"])
    assert.equal(await courseFile(as.get(alias)!, fixtures.offering), null, alias);
  assert.equal(await canReadCourseFile(as.get("hod")!, fixtures.otherDepartmentOffering), false);
  assert.equal(await canReadCourseFile(as.get("faculty")!, "not-a-uuid"), false);
  await ended("faculty", async () => assert.equal(await courseFile(as.get("faculty")!, fixtures.offering), null));
  await ended("hod", async () => assert.equal(await courseFile(as.get("hod")!, fixtures.offering), null));
  assert.ok((await courseFileOfferings(as.get("hod")!)).some(o => o.offering_id === fixtures.offering));
  assert.ok(!(await courseFileOfferings(as.get("hod")!)).some(o => o.offering_id === fixtures.otherDepartmentOffering));
  assert.deepEqual(await courseFileOfferings(as.get("student")!), []);
});

test("only the department head signs off; notes are dated, kept and audited without their text", async () => {
  const note = { offering: fixtures.offering, note: "Plan, delivery and marks checked." };
  for (const alias of ["faculty", "student", "replacement", "admin", "principal", "tenant"]) await rejects(() => signCourseFile(as.get(alias)!, note));
  await rejects(() => signCourseFile(as.get("hod")!, { ...note, offering: fixtures.otherDepartmentOffering }));
  await rejects(() => signCourseFile(as.get("hod")!, { ...note, note: "  " }));
  await ended("hod", () => rejects(() => signCourseFile(as.get("hod")!, note)));
  const id = await signCourseFile(as.get("hod")!, note);
  await signCourseFile(as.get("hod")!, { ...note, note: "Attainment reviewed." });
  const file = await courseFile(as.get("faculty")!, fixtures.offering);
  assert.deepEqual(file?.signoffs.map(s => s.note), ["Attainment reviewed.", "Plan, delivery and marks checked."]);
  assert.ok(file?.signoffs[0].at instanceof Date);
  const { rows: [event] } = await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, id]);
  assert.deepEqual(event, { action: "course_file.signed_off", subject_id: null });
});
