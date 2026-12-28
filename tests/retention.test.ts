// covers: ID-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { databaseConnection } from "../lib/database-target";
import { lastRetention, runRetention } from "../lib/retention";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: databaseConnection("worker") });
let student = "", admin = "";
before(async () => {
  student = (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0].id;
  admin = (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
});
after(async () => { await Promise.all([db.end(), owner.end(), worker.end()]); });

test("the worker deletes expired short-lived personal data and keeps recent rows", async () => {
  const tag = randomUUID().slice(0, 8), email = (n: string) => `${n}-${tag}@nexus.example.invalid`;
  // Old and fresh rows of each kind.
  await owner.query("INSERT INTO sign_in_failure (email,method,failed_at) VALUES ($1,'code',now()-interval '31 days'),($2,'code',now())", [email("old"), email("new")]);
  await owner.query("INSERT INTO sign_in_code_request (email,requested_at) VALUES ($1,now()-interval '8 days'),($2,now())", [email("old"), email("new")]);
  await owner.query("INSERT INTO sign_in_lock (email,tries,last_at) VALUES ($1,3,now()-interval '3 days'),($2,3,now())", [email("old"), email("new")]);
  await owner.query("INSERT INTO dev_mailbox (to_email,subject,body,created_at) VALUES ($1,'x','x',now()-interval '2 days'),($2,'x','x',now())", [email("old"), email("new")]);
  await owner.query("INSERT INTO search_recent (institution_id,account_id,query,searched_at) VALUES ($1,$2,$3,now()-interval '91 days'),($1,$2,$4,now())",
    [f.institution, student, `old ${tag}`, `new ${tag}`]);
  await owner.query("INSERT INTO push_message (institution_id,account_id,title,body,url,created_at) VALUES ($1,$2,$3,'','/',now()-interval '8 days'),($1,$2,$4,'','/',now())",
    [f.institution, student, `old ${tag}`, `new ${tag}`]);
  try {
    await assert.rejects(db.query("DELETE FROM push_message WHERE account_id=$1 AND title=$2", [student, `new ${tag}`]), /permission denied/, "the web app cannot delete phone alerts; only the worker cleans them up");
    const deleted = await runRetention(worker);
    for (const table of ["sign_in_failure", "sign_in_code_request", "sign_in_lock", "dev_mailbox", "search_recent", "push_message"]) assert.ok(deleted[table] >= 1, table);
    const left = async (sql: string, args: unknown[]) => (await owner.query<{ n: number }>(sql, args)).rows[0].n;
    assert.equal(await left("SELECT count(*)::int AS n FROM sign_in_failure WHERE email IN ($1,$2)", [email("old"), email("new")]), 1);
    assert.equal(await left("SELECT count(*)::int AS n FROM sign_in_code_request WHERE email IN ($1,$2)", [email("old"), email("new")]), 1);
    assert.equal(await left("SELECT count(*)::int AS n FROM sign_in_lock WHERE email IN ($1,$2)", [email("old"), email("new")]), 1);
    assert.equal(await left("SELECT count(*)::int AS n FROM dev_mailbox WHERE to_email IN ($1,$2)", [email("old"), email("new")]), 1);
    assert.equal(await left("SELECT count(*)::int AS n FROM search_recent WHERE account_id=$1 AND query LIKE $2", [student, `% ${tag}`]), 1);
    assert.equal(await left("SELECT count(*)::int AS n FROM push_message WHERE account_id=$1 AND title LIKE $2", [student, `% ${tag}`]), 1);
    const shown = (await lastRetention({ institution: f.institution, account: admin, role: "admin" }))!;
    assert.ok(shown.ran_at && shown.deleted.sign_in_failure >= 1, "the office sees the last run");
    assert.equal(await lastRetention({ institution: f.institution, account: student, role: "student" }), null);
  } finally {
    await owner.query("DELETE FROM sign_in_failure WHERE email LIKE $1", [`%-${tag}@nexus.example.invalid`]);
    await owner.query("DELETE FROM sign_in_code_request WHERE email LIKE $1", [`%-${tag}@nexus.example.invalid`]);
    await owner.query("DELETE FROM sign_in_lock WHERE email LIKE $1", [`%-${tag}@nexus.example.invalid`]);
    await owner.query("DELETE FROM dev_mailbox WHERE to_email LIKE $1", [`%-${tag}@nexus.example.invalid`]);
    await owner.query("DELETE FROM search_recent WHERE account_id=$1 AND query LIKE $2", [student, `% ${tag}`]);
    await owner.query("DELETE FROM push_message WHERE account_id=$1 AND title LIKE $2", [student, `% ${tag}`]);
  }
});
