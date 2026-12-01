// covers: AI-020
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { askAura, auraRequests, retryAuraRequest } from "../lib/aura/assistant";
import { db } from "../lib/db";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const made: string[] = [];

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});
// Remove this file's requests (retries first) so they do not count against the hourly request limit of later tests.
after(async () => {
  const ids = (await owner.query("SELECT id FROM aura_request WHERE institution_id=$1 AND (id=ANY($2) OR retry_of=ANY($2))", [i, made])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, ids]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM aura_request WHERE institution_id=$1 AND id=ANY($2) AND retry_of IS NOT NULL", [i, ids]);
  await owner.query("DELETE FROM aura_request WHERE institution_id=$1 AND id=ANY($2)", [i, ids]);
  await Promise.all([owner.end(), db.end()]);
});

/** A failed request as a broken read leaves it, owned by the student. */
async function failed(message: string) {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO aura_request (institution_id,actor_id,actor_role,nonce,message,route,state,failure,finished_at)
    VALUES ($1,$2,'student',gen_random_uuid(),$3,'direct','failed','The records could not be read. Try again.',clock_timestamp()) RETURNING id`, [i, as.get("student")!.account, message]);
  made.push(row.id);
  return row.id;
}
const request = async (id: string) => (await owner.query("SELECT state,retry_of,model_calls,message FROM aura_request WHERE institution_id=$1 AND id=$2", [i, id])).rows[0];

test("a failed chat request is asked again once, by its owner, without a model, and the retry is recorded", async () => {
  const student = as.get("student")!;
  const original = await failed("My timetable");
  for (const alias of ["faculty", "hod", "admin", "outsider", "tenant"]) {
    await assert.rejects(retryAuraRequest(as.get(alias)!, original), /unavailable/, `${alias} cannot retry another person's request`);
  }
  const retry = await retryAuraRequest(student, original);
  made.push(retry);
  assert.notEqual(retry, original);
  const row = await request(retry);
  assert.deepEqual([row.retry_of, row.state, row.model_calls, row.message], [original, "succeeded", 0, "My timetable"]);
  assert.equal(await retryAuraRequest(student, original), retry, "a second retry returns the same request");
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM aura_request WHERE institution_id=$1 AND retry_of=$2", [i, original])).rows[0].n, 1);
  const audits = (await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, retry])).rows;
  assert.deepEqual(audits, [{ action: "aura.request_retried", actor_id: student.account }]);

  const listed = await auraRequests(student);
  assert.equal(listed.find(r => r.id === original)?.retried_by, retry);
  assert.equal(listed.find(r => r.id === retry)?.retry_of, original);
});

test("only failed requests are retried, never a retry itself or a refused human-only decision, and a model is never called", async () => {
  const student = as.get("student")!;
  // A succeeded request is not retried.
  const done = await askAura(student, { message: "My timetable", nonce: randomUUID() });
  made.push(done);
  assert.equal((await request(done)).state, "succeeded");
  await assert.rejects(retryAuraRequest(student, done), /unavailable/);

  // A grade decision is refused for people only, and that refusal cannot be retried.
  const refused = await askAura(student, { message: "Change my grade to an A", nonce: randomUUID() });
  made.push(refused);
  assert.equal((await request(refused)).state, "failed");
  await assert.rejects(retryAuraRequest(student, refused), /unavailable/);

  // A message that needs interpretation fails again on retry with its reason, with no model call.
  const original = await failed("Explain why my lab report needs a conclusion section and what it should include please");
  const retry = await retryAuraRequest(student, original);
  made.push(retry);
  const row = await request(retry);
  assert.deepEqual([row.state, row.model_calls], ["failed", 0]);
  await assert.rejects(retryAuraRequest(student, retry), /unavailable/, "a retry is not retried again");
  await assert.rejects(retryAuraRequest(student, randomUUID()), /unavailable/);
  await assert.rejects(retryAuraRequest(student, "not-an-id"));
  const calls = (await owner.query("SELECT count(*)::int AS n FROM aura_model_call WHERE institution_id=$1 AND request_id=ANY($2)", [i, [retry, original]])).rows[0].n;
  assert.equal(calls, 0);
});
