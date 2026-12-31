// covers: AI-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { automationOverview, cancelJob, runJobs } from "../lib/automation";
import { runSchedules } from "../lib/schedules";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { fixtures as f, demoEmail } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const people: Record<string, string> = {};
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ account: people[alias], role, institution });
let saved: Record<string, unknown>[] = [];
const auditCount = async () => Number((await owner.query("SELECT count(*) FROM audit_event")).rows[0].count);

before(async () => {
  const { rows } = await owner.query<{ id: string; email: string }>('SELECT id,email FROM "user" WHERE email LIKE $1', ["%@nexus.example.invalid"]);
  for (const alias of ["admin", "principal", "faculty"]) people[alias] = rows.find(row => row.email === demoEmail(alias))!.id;
  saved = (await owner.query("SELECT * FROM worker_schedule")).rows;
  await owner.query("INSERT INTO automation_rule (key,event_type,title,authority,workflow) VALUES ('test-cancel','test.cancel','Test only','L0','requests') ON CONFLICT DO NOTHING");
});
after(async () => {
  try {
    await owner.query("DELETE FROM job WHERE rule_key='test-cancel'");
    await owner.query("DELETE FROM automation_rule WHERE key='test-cancel'");
    await owner.query("DELETE FROM worker_schedule WHERE key LIKE 'test-%'");
    for (const row of saved) await owner.query(
      "UPDATE worker_schedule SET next_run_at=$2,last_started_at=$3,last_finished_at=$4,last_outcome=$5,last_count=$6 WHERE key=$1",
      [row.key, row.next_run_at, row.last_started_at, row.last_finished_at, row.last_outcome, row.last_count]);
  } finally {
    await Promise.all([owner.end(), worker.end(), db.end()]);
  }
});

test("due schedules run once per interval across concurrent workers, as the worker role, without audit writes", async () => {
  await owner.query("INSERT INTO worker_schedule (key,title,every) VALUES ('test-ok','Test','1 hour'),('test-fail','Test','1 hour')");
  await owner.query("UPDATE worker_schedule SET next_run_at=clock_timestamp()-interval '1 minute' WHERE key LIKE 'test-%'");
  let calls = 0;
  const handlers = {
    "test-ok": async () => { calls++; await new Promise(resolve => setTimeout(resolve, 50)); return 3; },
    "test-fail": async () => { throw new Error("boom"); },
  };
  const audits = await auditCount();
  const runs = await Promise.all([runSchedules(worker, handlers), runSchedules(worker, handlers), runSchedules(worker, handlers)]);
  assert.equal(calls, 1, "one claim per interval even with three workers");
  assert.equal(runs.filter(run => run["test-ok"] === 3).length, 1);
  assert.equal(runs.filter(run => run["test-fail"] === "failed").length, 1);
  assert.deepEqual(await runSchedules(worker, handlers), {}, "nothing is due again inside the interval");
  const { rows } = await owner.query<{ key: string; last_outcome: string; last_count: number | null; wait: number }>(
    "SELECT key,last_outcome,last_count,extract(epoch FROM next_run_at-clock_timestamp())::int AS wait FROM worker_schedule WHERE key LIKE 'test-%' ORDER BY key");
  assert.deepEqual(rows.map(row => [row.key, row.last_outcome, row.last_count]), [["test-fail", "failed", null], ["test-ok", "succeeded", 3]]);
  assert.ok(rows[0].wait <= 300, "a failed schedule retries within five minutes");
  assert.ok(rows[1].wait > 3000, "a successful schedule waits its full interval");
  assert.equal(await auditCount(), audits, "schedules never write audit_event");
  // The worker role may move a schedule but not create or re-time one.
  await assert.rejects(worker.query("INSERT INTO worker_schedule (key,title,every) VALUES ('test-x','x','1 hour')"), (error: { code?: string }) => error.code === "42501");
  await assert.rejects(worker.query("UPDATE worker_schedule SET every='1 minute'"), (error: { code?: string }) => error.code === "42501");
});

test("the real retention and access-end schedules run from the table and show in the Automation Centre", async () => {
  await owner.query("UPDATE worker_schedule SET next_run_at=clock_timestamp() WHERE key IN ('course-feedback','retention','scheduled-ends','attendance-shortage','fee-due-reminders','library-reminders','transport-trips','transport-upkeep')");
  const ran = await runSchedules(worker);
  assert.equal(typeof ran.retention, "number");
  assert.equal(typeof ran["scheduled-ends"], "number");
  assert.equal(typeof ran["attendance-shortage"], "number");
  assert.equal(typeof ran["fee-due-reminders"], "number");
  assert.equal(typeof ran["library-reminders"], "number");
  assert.equal(typeof ran["transport-upkeep"], "number");
  assert.equal(typeof ran["transport-trips"], "number");
  const overview = await automationOverview(as("admin", "admin"));
  assert.deepEqual(overview!.schedules.filter(s => !s.key.startsWith("test-")).map(s => [s.key, s.last_outcome, s.every_minutes]),
    [["attendance-shortage", "succeeded", 60], ["course-feedback", "succeeded", 60], ["fee-due-reminders", "succeeded", 60], ["library-reminders", "succeeded", 60], ["retention", "succeeded", 60],
      ["scheduled-ends", "succeeded", 60], ["transport-trips", "succeeded", 60], ["transport-upkeep", "succeeded", 60]]);
});

test("an admin cancels a running job; the worker is fenced and never re-claims it; others are denied", async () => {
  const { rows: [event] } = await owner.query<{ id: string }>("SELECT id::text FROM audit_event WHERE institution_id=$1 ORDER BY id DESC LIMIT 1", [f.institution]);
  const { rows: [job] } = await owner.query<{ id: string }>(
    `INSERT INTO job (institution_id,event_id,rule_key,status,attempt,lease_token,lease_until)
     VALUES ($1,$2,'test-cancel','running',1,gen_random_uuid(),clock_timestamp()-interval '1 second') RETURNING id::text`, [f.institution, event.id]);
  const { rows: [other] } = await owner.query<{ id: string }>("SELECT id::text FROM audit_event WHERE institution_id=$1 ORDER BY id DESC LIMIT 1", [f.otherInstitution]);
  const foreign = other && (await owner.query<{ id: string }>(
    "INSERT INTO job (institution_id,event_id,rule_key,run_after) VALUES ($1,$2,'test-cancel',clock_timestamp()+interval '1 day') RETURNING id::text", [f.otherInstitution, other.id])).rows[0];
  assert.ok((await automationOverview(as("admin", "admin")))!.active.some(row => row.id === job.id && row.status === "running"));
  await assert.rejects(cancelJob(as("principal", "principal"), job.id), /unavailable/);
  await assert.rejects(cancelJob(as("faculty", "faculty"), job.id), /unavailable/);
  if (foreign) await assert.rejects(cancelJob(as("admin", "admin"), foreign.id), /unavailable/, "another college's job is invisible");
  await cancelJob(as("admin", "admin"), job.id);
  // Its lease has expired, which would normally let any worker reclaim it. A cancelled job is never claimed.
  await runJobs({ worker: "test" });
  const { rows: [row] } = await owner.query("SELECT status,attempt FROM job WHERE id=$1", [job.id]);
  assert.deepEqual([row.status, row.attempt], ["cancelled", 1]);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE ref=$1 AND action='automation.job.cancelled'", [`job:${job.id}`])).rows[0].n, 1);
  await assert.rejects(cancelJob(as("admin", "admin"), job.id), /unavailable/, "cancelling twice is refused");
});
