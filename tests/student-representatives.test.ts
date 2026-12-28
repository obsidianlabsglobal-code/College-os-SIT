// covers: SL-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeRepresentative, representatives } from "../lib/student-representatives";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "admin", "hod", "principal", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("the office records an elected representative with a reason and ends the term with one; everyone current reads it", async () => {
  const i = f.institution, admin = as("admin", "admin"), asha = as("student", "student"), position = `Class representative ${randomUUID().slice(0, 6)}`;
  const made: string[] = [];
  const record = { operation: "record", student: asha.account, position, department: f.department, basis: "elected", reason: "Elected in the class vote on 12 November" };
  try {
    for (const who of [asha, as("faculty", "faculty"), as("hod", "hod"), as("principal", "principal"), as("admin", "admin", f.otherInstitution)])
      await assert.rejects(changeRepresentative(who, record), /unavailable|out of date|can do this/);
    await assert.rejects(changeRepresentative(admin, { ...record, reason: " " }));
    await assert.rejects(changeRepresentative(admin, { ...record, basis: "self" }));
    await assert.rejects(changeRepresentative(admin, { ...record, student: id.get("faculty") }), /current student/);
    await assert.rejects(changeRepresentative(admin, { ...record, student: id.get("tenant") }), /current student/, "a student of another college");

    const rep = await changeRepresentative(admin, record);
    made.push(rep);
    await assert.rejects(changeRepresentative(admin, record), /already holds/);
    // A department that is not this college's is refused by the composite key.
    await assert.rejects(changeRepresentative(admin, { ...record, position: `${position} b`, department: randomUUID() }), /department of this college/);

    for (const who of [asha, as("outsider", "student"), as("faculty", "faculty"), as("hod", "hod"), as("principal", "principal"), admin]) {
      const row = (await representatives(who)).find(r => r.id === rep);
      assert.deepEqual(row && [row.student, row.position, row.basis, row.reason, row.department !== null], ["Asha Sen", position, "elected", record.reason, true]);
    }
    assert.equal((await representatives(as("tenant", "student", f.otherInstitution))).some(r => r.id === rep), false);
    assert.equal((await representatives(as("student", "admin"))).some(r => r.id === rep), false, "a role the account does not hold");

    await assert.rejects(changeRepresentative(asha, { operation: "end", representative: rep, reason: "Stepping down" }), /unavailable|out of date|can do this/);
    await assert.rejects(changeRepresentative(admin, { operation: "end", representative: rep, reason: "" }));
    await changeRepresentative(admin, { operation: "end", representative: rep, reason: "Stepped down at the end of semester" });
    await assert.rejects(changeRepresentative(admin, { operation: "end", representative: rep, reason: "Again" }), /already ended/);
    assert.equal((await representatives(asha)).some(r => r.id === rep), false);
    assert.equal((await representatives(admin)).find(r => r.id === rep)?.end_reason, "Stepped down at the end of semester");

    const audits = await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [i, rep]);
    assert.deepEqual(audits.rows, [{ action: "representative.recorded", subject_id: asha.account }, { action: "representative.ended", subject_id: asha.account }]);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM student_representative WHERE institution_id=$1 AND position LIKE $2", [i, `${position}%`]);
  }
});
