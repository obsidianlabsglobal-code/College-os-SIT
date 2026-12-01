// covers: AI-019
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { ASK_READER_VERSION, askRuns, recordAsk } from "../lib/aura/ask";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const ids = { letters: randomUUID(), staff: randomUUID() };

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const admin = as.get("admin")!.account, principal = as.get("principal")!.account;
  // An approved student policy and a staff-only one, each with a word only this test uses.
  for (const [id, title, audience, body] of [[ids.letters, `Letters ${tag}`, "students", `Ask the office for a zq${tag} letter through a service request.`],
    [ids.staff, `Staff rules ${tag}`, "staff", `Staff zq${tag} leave goes through the HOD.`]]) {
    await owner.query("INSERT INTO policy (institution_id,id,kind,title,audience,created_by) VALUES ($1,$2,'service',$3,$4,$5)", [i, id, title, audience, admin]);
    await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at,decision_reason)
      VALUES ($1,$2,1,$3,'approved',$4,$5,now(),'Approved')`, [i, id, body, admin, principal]);
  }
});
after(async () => {
  const runs = "SELECT id FROM aura_ask_run WHERE institution_id=$1 AND question LIKE $2";
  await owner.query(`DELETE FROM aura_ask_citation WHERE institution_id=$1 AND run_id IN (${runs})`, [i, `%${tag}%`]);
  await owner.query("DELETE FROM aura_ask_run WHERE institution_id=$1 AND question LIKE $2", [i, `%${tag}%`]);
  await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=ANY($2)", [i, Object.values(ids)]);
  await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(ids)]);
  await Promise.all([db.end(), owner.end()]);
});

const citations = async (run: string) => (await owner.query("SELECT policy_id,version FROM aura_ask_citation WHERE institution_id=$1 AND run_id=$2 ORDER BY policy_id", [i, run])).rows;

test("an Ask AURA answer is stored as a run with the reader version and the policy versions it cited", async () => {
  const student = as.get("student")!, faculty = as.get("faculty")!;
  const question = `How do I get a zq${tag} letter?`;
  const first = await recordAsk(student, question);
  assert.equal(first.reader_version, ASK_READER_VERSION);
  assert.deepEqual(first.answers.filter(a => a.policy).map(a => a.policy), [{ id: ids.letters, version: 1 }], "the staff-only policy is not cited to a student");
  const stored = (await owner.query("SELECT actor_id,actor_role,question,reader_version,answers FROM aura_ask_run WHERE institution_id=$1 AND id=$2", [i, first.id])).rows[0];
  assert.deepEqual([stored.actor_id, stored.actor_role, stored.question, stored.reader_version], [student.account, "student", question, ASK_READER_VERSION]);
  assert.deepEqual(stored.answers, JSON.parse(JSON.stringify(first.answers)), "the answer is stored exactly as shown");
  assert.deepEqual(await citations(first.id), [{ policy_id: ids.letters, version: 1 }]);

  // A new approved version is cited by later runs; the earlier run keeps the version it quoted.
  await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,2,$3,'approved',$4,$5,now(),'Approved')`, [i, ids.letters, `Collect a zq${tag} letter from the academic office.`, as.get("admin")!.account, as.get("principal")!.account]);
  const second = await recordAsk(student, question);
  assert.deepEqual(await citations(second.id), [{ policy_id: ids.letters, version: 2 }]);
  assert.deepEqual(await citations(first.id), [{ policy_id: ids.letters, version: 1 }]);

  // Staff see the staff policy cited; each person reads back only their own runs in the role they asked in.
  const staff = await recordAsk(faculty, question);
  assert.ok((await citations(staff.id)).some(c => c.policy_id === ids.staff));
  const mine = (await askRuns(student)).map(r => r.id);
  assert.deepEqual(mine.slice(0, 2), [second.id, first.id]);
  assert.ok(!mine.includes(staff.id));
  for (const alias of ["faculty", "hod", "admin", "outsider", "tenant"]) assert.ok(!(await askRuns(as.get(alias)!)).some(r => r.id === first.id), alias);
  assert.ok(!(await askRuns({ ...student, role: "faculty" })).some(r => r.id === first.id), "not in another role");
});

test("a run is refused without an active membership and the question is validated", async () => {
  await assert.rejects(recordAsk({ ...as.get("student")!, role: "faculty" }, `zq${tag} letter`), /unavailable/, "a role the person does not hold");
  await assert.rejects(recordAsk({ ...as.get("student")!, institution: fixtures.otherInstitution }, `zq${tag} letter`), /unavailable/);
  await assert.rejects(recordAsk(as.get("student")!, "a"));
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM aura_ask_run WHERE institution_id=ANY($1) AND question LIKE $2 AND (actor_role='faculty' OR institution_id=$3) AND actor_id=$4",
    [[i, fixtures.otherInstitution], `%${tag}%`, fixtures.otherInstitution, as.get("student")!.account])).rows[0].n, 0);
});
