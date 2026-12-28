// One mentor for a whole class (8 Dec sweep): the office pairs every approved student of a class in one step.
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { assignClassMentor, assignMentor } from "../lib/mentoring";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const i = f.institution;
const as = (alias: string, role: Scope["role"]): Scope => ({ institution: i, account: id.get(alias)!, role });
let students: string[] = [];
let saved: { id: string; ended_at: Date | null }[] = [];
let classMentors: { account_id: string; ended_at: Date | null }[] = [];

before(async () => {
  for (const alias of ["student", "faculty", "replacement", "admin"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  students = (await owner.query<{ id: string }>(`SELECT DISTINCT r.account_id AS id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL
    WHERE r.institution_id=$1 AND o.section_id=$2 AND r.role='student' AND r.ended_at IS NULL`, [i, f.section])).rows.map(r => r.id);
  saved = (await owner.query("SELECT id,ended_at FROM mentor_assignment WHERE institution_id=$1 AND student_id=ANY($2)", [i, students])).rows;
  classMentors = (await owner.query("SELECT account_id,ended_at FROM section_mentor WHERE institution_id=$1 AND section_id=$2", [i, f.section])).rows;
});
after(async () => {
  const keep = saved.map(s => s.id);
  const made = (await owner.query("SELECT id FROM mentor_assignment WHERE institution_id=$1 AND student_id=ANY($2) AND id<>ALL($3::uuid[])", [i, students, keep])).rows.map(r => r.id);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, [...made, ...keep]]);
  await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, made]);
  for (const s of saved) await owner.query("UPDATE mentor_assignment SET ended_at=$3 WHERE institution_id=$1 AND id=$2", [i, s.id, s.ended_at]);
  // Leave the fixture class's class mentors exactly as they were, so other suites can add their own.
  await owner.query("DELETE FROM section_mentor WHERE institution_id=$1 AND section_id=$2 AND account_id<>ALL($3::text[])", [i, f.section, classMentors.map(m => m.account_id)]);
  for (const m of classMentors) await owner.query("UPDATE section_mentor SET ended_at=$4 WHERE institution_id=$1 AND section_id=$2 AND account_id=$3", [i, f.section, m.account_id, m.ended_at]);
  await Promise.all([db.end(), owner.end()]);
});

const mentorOf = async (student: string) => (await owner.query<{ mentor_id: string }>(
  "SELECT mentor_id FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL", [i, student])).rows[0]?.mentor_id ?? null;

test("the office pairs a whole class with one mentor, keeps existing mentors unless asked, and is refused for others", async () => {
  assert.ok(students.length >= 1, "the fixture class has approved students");
  await owner.query("UPDATE mentor_assignment SET ended_at=clock_timestamp() WHERE institution_id=$1 AND student_id=ANY($2) AND ended_at IS NULL", [i, students]);
  await assignMentor(as("admin", "admin"), { student: students[0], mentor: id.get("replacement") });
  const paired = await assignClassMentor(as("admin", "admin"), { section: f.section, mentor: id.get("faculty"), replace: false });
  assert.equal(paired, students.length - 1, "the student who already has a mentor keeps them");
  assert.equal(await mentorOf(students[0]), id.get("replacement"));
  for (const s of students.slice(1)) assert.equal(await mentorOf(s), id.get("faculty"));
  assert.equal(await assignClassMentor(as("admin", "admin"), { section: f.section, mentor: id.get("faculty"), replace: true }), 1, "replace pairs the remaining one");
  assert.equal(await mentorOf(students[0]), id.get("faculty"));
  assert.equal(await assignClassMentor(as("admin", "admin"), { section: f.section, mentor: id.get("faculty"), replace: true }), 0, "repeating changes nothing");
  assert.equal((await owner.query("SELECT 1 FROM section_mentor WHERE institution_id=$1 AND section_id=$2 AND account_id=$3 AND ended_at IS NULL",
    [i, f.section, id.get("faculty")])).rowCount, 1, "the mentor also becomes the class mentor");
  await assert.rejects(async () => assignClassMentor(as("faculty", "faculty"), { section: f.section, mentor: id.get("faculty"), replace: false }), /unavailable|out of date|can do this/);
  await assert.rejects(async () => assignClassMentor(as("admin", "admin"), { section: f.section, mentor: students[0], replace: false }), /current faculty member/);
});
