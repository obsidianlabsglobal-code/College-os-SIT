// covers: AD-005, ID-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { adminCatalog, ROSTER_SHOWN } from "../lib/academics";
import { consentStatus } from "../lib/consent";
import { db } from "../lib/db";
import { guardianStudentOptions } from "../lib/guardian";
import { deskBorrowers } from "../lib/lab-desk";
import type { Scope } from "../lib/scope";
import { DECIDED_SHOWN, pendingStudentCount, sectionRequests } from "../lib/student-admission";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// Lists that stopped at 300, 500 or 1,000 people without saying so. A fictional intake of 1,050 students, 700 of them still waiting.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = f.institution, tag = randomUUID().slice(0, 8), like = `big-${tag}-%`, total = 1050, waiting = 700;
let admin: Scope;
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  admin = { institution: i, role: "admin", account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id };
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT 'big-'||$1||'-'||n,'Fictional intake '||n,'big-'||$1||'-'||n||'@nexus.example.invalid',true FROM generate_series(1,$2::int) n`, [tag, total]);
  await owner.query(`INSERT INTO membership (institution_id,account_id,role) SELECT $1,id,'student' FROM "user" WHERE id LIKE $2`, [i, like]);
  await owner.query(`INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id,state,decided_by,decided_at)
    SELECT $1,'big-'||$2||'-'||n,'Fictional intake '||n,'BG'||upper($2)||lpad(n::text,4,'0'),1,$3,$4,CASE WHEN n<=$5 THEN 'pending' ELSE 'approved' END,CASE WHEN n>$5 THEN $6 END,CASE WHEN n>$5 THEN now()-make_interval(mins=>n) END
    FROM generate_series(1,$7::int) n`, [i, tag, f.section, f.term, waiting, admin.account, total]);
});
after(async () => {
  for (const table of ["roster", "signup_request", "membership"]) await owner.query(`DELETE FROM ${table} WHERE account_id LIKE $1`, [like]);
  await owner.query('DELETE FROM "user" WHERE id LIKE $1', [like]);
  await Promise.all([db.end(), owner.end()]);
});
const ours = <T extends { name: string }>(rows: readonly T[]) => rows.filter(r => r.name.startsWith("Fictional intake"));

test("student approvals list everyone who is waiting, and the newest decisions first", async () => {
  const requests = await sectionRequests(admin), pending = requests.filter(r => r.state === "pending"), decided = requests.filter(r => r.state !== "pending");
  assert.equal(ours(pending).length, waiting);
  assert.equal(pending.length, await pendingStudentCount(admin), "the page and the menu badge say the same number");
  assert.equal(decided.length, DECIDED_SHOWN);
  assert.ok(decided.some(r => r.name === `Fictional intake ${waiting + 1}`), "the latest decision is there");
});

test("the library desk, guardian and data notice lists hold every student", async () => {
  assert.equal(ours(await deskBorrowers(admin)).length, total);
  assert.equal(ours(await guardianStudentOptions(admin)).length, total);
  assert.equal(ours((await consentStatus(admin))!.missing).length, total);
});

test("a large college's setup page reads one roster at a time; a small one still reads them all", async () => {
  const size = async () => (await owner.query("SELECT count(*)::int AS n FROM roster WHERE institution_id=$1", [i])).rows[0].n as number;
  const small = await size();
  if (small <= ROSTER_SHOWN) assert.equal((await adminCatalog(admin, { limit: ROSTER_SHOWN })).roster.length, small);
  await owner.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,id,'student' FROM "user" WHERE id LIKE $3`, [i, f.offering, like]);
  assert.equal((await adminCatalog(admin, { limit: ROSTER_SHOWN })).roster.length, 0);
  const one = (await adminCatalog(admin, { limit: ROSTER_SHOWN, roster: f.offering })).roster;
  assert.ok(one.length >= total && one.every(r => r.offering_id === f.offering));
  assert.deepEqual((await adminCatalog(admin, { limit: ROSTER_SHOWN, roster: "not-an-id" })).roster, []);
  assert.equal((await adminCatalog(admin)).roster.length, await size());
});
