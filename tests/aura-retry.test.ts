// covers: AI-020
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { auraAttention, decideEventPlan, eventPlans, prepareEventPlan, retryEventPlan } from "../lib/aura/tasks";
import { changeClub } from "../lib/clubverse";
import { db } from "../lib/db";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let faculty: Scope, student: Scope, admin: Scope;

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) {
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  }
  const actor = async (role: "faculty" | "student" | "admin"): Promise<Scope> => {
    const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(role)]);
    return { role, account: row.id, institution: fixtures.institution };
  };
  [faculty, student, admin] = await Promise.all([actor("faculty"), actor("student"), actor("admin")]);
});
const clubs: string[] = [];
// Remove this file's previews so they do not count against the hourly preview limit of later tests.
after(async () => {
  const mine = "SELECT id FROM aura_task WHERE institution_id=$1 AND club_id=ANY($2::uuid[])";
  for (const table of ["aura_invocation", "aura_approval"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND task_id IN (${mine})`, [fixtures.institution, clubs]);
  await owner.query("DELETE FROM aura_task WHERE institution_id=$1 AND club_id=ANY($2::uuid[])", [fixtures.institution, clubs]);
  await Promise.all([owner.end(), db.end()]);
});

async function plan() {
  const club = await changeClub(faculty, { operation: "draft", name: `Retry club ${randomUUID()}`, purpose: "Plan campus activities.",
    rules: "Attend orientation.", joining: "open", category: "technical", audience: "campus" });
  clubs.push(club);
  await changeClub(faculty, { operation: "proposal", id: club, revision: 0, next: "submitted" });
  await changeClub(admin, { operation: "proposal", id: club, revision: 1, next: "under_review" });
  await changeClub(admin, { operation: "proposal", id: club, revision: 2, next: "approved" });
  const at = (offset: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
    .format(new Date(Date.now() + offset)).replace(" ", "T");
  return { club, title: "Circuits evening", location: "EEE lab", requirements: "Bring a breadboard.", starts: at(86400000), ends: at(90000000), audience: "eligible", capacity: 30 };
}
const task = async (id: string) => (await owner.query("SELECT state,retry_of,payload FROM aura_task WHERE institution_id=$1 AND id=$2", [fixtures.institution, id])).rows[0];

test("a cancelled preview can be prepared again once, with the same plan, by its owner only", async () => {
  const input = await plan();
  const first = await prepareEventPlan(faculty, input);
  await assert.rejects(retryEventPlan(faculty, first), /unavailable/, "an open preview is not retried");
  const before = await auraAttention(faculty);
  await decideEventPlan(faculty, first, "cancelled");
  const closed = await auraAttention(faculty);
  assert.equal(closed.awaiting, before.awaiting - 1);
  assert.equal(closed.retryable, before.retryable + 1);

  await assert.rejects(retryEventPlan(student, first), /unavailable/);
  await assert.rejects(retryEventPlan(admin, first), /unavailable/);
  await assert.rejects(retryEventPlan({ ...faculty, institution: fixtures.otherInstitution }, first), /unavailable/);

  const [a, b] = await Promise.all([retryEventPlan(faculty, first), retryEventPlan(faculty, first)]);
  assert.equal(a, b, "a double submit returns one preview");
  assert.equal(await retryEventPlan(faculty, first), a);
  const retried = await task(a);
  assert.equal(retried.state, "awaiting_approval");
  assert.equal(retried.retry_of, first);
  assert.deepEqual(retried.payload, (await task(first)).payload);
  assert.equal((await owner.query("SELECT 1 FROM aura_task WHERE institution_id=$1 AND retry_of=$2", [fixtures.institution, first])).rowCount, 1);
  assert.equal((await eventPlans(faculty)).find(row => row.id === first)?.retried_by, a);
  const after = await auraAttention(faculty);
  assert.equal(after.retryable, before.retryable);
  assert.equal(after.awaiting, before.awaiting);
  const audits = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [fixtures.institution, a]);
  assert.deepEqual(audits.rows, [{ action: "aura.event_preview_created", actor_id: faculty.account }]);
  // The retried preview still needs explicit confirmation to save a draft.
  assert.ok(await decideEventPlan(faculty, a, "confirmed"));
  await assert.rejects(retryEventPlan(faculty, a), /unavailable/, "a saved draft is not retried");
});

test("an expired preview is retried only while the officer grant and schedule still hold", async () => {
  const input = await plan();
  await changeClub(student, { operation: "join", club: input.club });
  await changeClub(faculty, { operation: "grant", club: input.club, person: student.account, kind: "officer" });
  const expired = await prepareEventPlan(student, input);
  await owner.query("UPDATE aura_task SET expires_at=clock_timestamp()-interval '1 minute' WHERE institution_id=$1 AND id=$2", [fixtures.institution, expired]);
  assert.ok((await auraAttention(student)).retryable >= 1);
  const { rows: [grant] } = await owner.query("SELECT id FROM club_grant WHERE institution_id=$1 AND club_id=$2 AND account_id=$3", [fixtures.institution, input.club, student.account]);
  await changeClub(faculty, { operation: "revoke", club: input.club, grant: grant.id });
  await assert.rejects(retryEventPlan(student, expired), /unavailable/, "a revoked officer cannot prepare again");
  assert.equal((await owner.query("SELECT 1 FROM aura_task WHERE institution_id=$1 AND retry_of=$2", [fixtures.institution, expired])).rowCount, 0);

  const stale = await prepareEventPlan(faculty, input);
  await owner.query(`UPDATE aura_task SET expires_at=clock_timestamp()-interval '1 minute',
    payload=payload || jsonb_build_object('starts','2020-01-01T10:00','ends','2020-01-01T11:00') WHERE institution_id=$1 AND id=$2`, [fixtures.institution, stale]);
  await assert.rejects(retryEventPlan(faculty, stale), /future event start/, "a plan whose time has passed is rechecked");
  const fresh = await prepareEventPlan(faculty, input);
  await owner.query("UPDATE aura_task SET expires_at=clock_timestamp()-interval '1 minute' WHERE institution_id=$1 AND id=$2", [fixtures.institution, fresh]);
  const again = await retryEventPlan(faculty, fresh);
  assert.equal((await task(again)).retry_of, fresh);
});

test("failed requests are counted for their owner only", async () => {
  const { rows: [row] } = await owner.query<{ id: string }>(
    `INSERT INTO aura_request (institution_id,actor_id,actor_role,nonce,message,state,failure,finished_at)
     VALUES ($1,$2,'student',gen_random_uuid(),'my timetable','failed','The model service did not answer.',clock_timestamp()) RETURNING id`,
    [student.institution, student.account]);
  try {
    const mine = await auraAttention(student);
    assert.ok(mine.failed >= 1);
    const { rows: [{ n }] } = await owner.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM aura_request WHERE institution_id=$1 AND actor_id=$2 AND actor_role='faculty' AND state='failed' AND created_at > clock_timestamp()-interval '30 days'",
      [faculty.institution, faculty.account]);
    assert.equal((await auraAttention(faculty)).failed, n);
    await assert.rejects(auraAttention(admin), /unavailable/);
  } finally {
    await owner.query("DELETE FROM aura_request WHERE institution_id=$1 AND id=$2", [student.institution, row.id]);
  }
});
