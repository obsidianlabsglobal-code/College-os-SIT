import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { pendingStudentCount, sectionRequests } from "../lib/student-admission";
import { fixtures as f, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// The waiting-approvals count on Today and on the menu badge uses the same rule as the approvals list: a teacher counts only
// sections they teach or mentor, the HOD their department's sections, the office the whole college; other roles, another college and an ended membership count 0.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const people = [randomUUID(), randomUUID()];
const tag = randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, "X");

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  for (const id of people) await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `Waiting ${tag}`, `${id}@nexus.example.invalid`]);
  const signup = "INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,$4,3,$5,$6)";
  await owner.query(signup, [f.institution, people[0], `Waiting ${tag}`, `PC${tag}1`, f.section, f.term]);
  await owner.query(signup, [f.institution, people[1], `Waiting ${tag}`, `PC${tag}2`, f.section, f.term]);
});

after(async () => {
  await owner.query("DELETE FROM signup_request WHERE account_id=ANY($1)", [people]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [people]);
  await owner.end();
  await db.end();
});

test("pending student count matches the approvals list and is denied outside the approver's scope", async () => {
  for (const alias of ["faculty", "hod", "admin"]) {
    const scope = as.get(alias)!;
    const listed = (await sectionRequests(scope)).filter(r => r.state === "pending").length;
    assert.equal(await pendingStudentCount(scope), listed, `${alias} count equals the list`);
    assert.ok(listed >= 2, `${alias} sees the new requests`);
  }
  assert.equal(await pendingStudentCount(as.get("principal")!), 0, "principal does not approve students");
  assert.equal(await pendingStudentCount(as.get("student")!), 0, "students do not approve");
  assert.equal(await pendingStudentCount({ ...as.get("hod")!, institution: f.otherInstitution }), 0, "another college");
  const hod = as.get("hod")!;
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL", [f.institution, hod.account]);
  try {
    assert.equal(await pendingStudentCount(hod), 0, "ended membership counts nothing");
  } finally {
    await owner.query(`UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='hod'
      AND ended_at=(SELECT max(ended_at) FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod')`, [f.institution, hod.account]);
  }
});

test("a teacher's count covers only sections they teach or mentor, and stops with their membership", async () => {
  const replacement = as.get("replacement")!;
  const taught = (await owner.query(`SELECT EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND o.section_id=$3)
    OR EXISTS (SELECT 1 FROM section_mentor WHERE institution_id=$1 AND account_id=$2 AND section_id=$3 AND ended_at IS NULL) AS yes`,
  [f.institution, replacement.account, f.section])).rows[0].yes;
  assert.equal(await pendingStudentCount(replacement), (await sectionRequests(replacement)).filter(r => r.state === "pending").length, "the other teacher's count equals their list");
  if (!taught) assert.ok(!(await sectionRequests(replacement)).some(r => r.typed_name === `Waiting ${tag}`), "a teacher of other sections does not count these requests");
  const faculty = as.get("faculty")!;
  assert.equal(await pendingStudentCount({ ...faculty, institution: f.otherInstitution }), 0, "another college");
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL", [f.institution, faculty.account]);
  try {
    assert.equal(await pendingStudentCount(faculty), 0, "ended membership counts nothing");
  } finally {
    await owner.query(`UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty'
      AND ended_at=(SELECT max(ended_at) FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty')`, [f.institution, faculty.account]);
  }
});
