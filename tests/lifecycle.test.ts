// covers: ID-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { databaseConnection } from "../lib/database-target";
import { runScheduledEnds, scheduleAccess, scheduledEnds } from "../lib/lifecycle";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: databaseConnection("worker") });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"]): Scope => ({ institution: f.institution, account: id.get(alias)!, role });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
before(async () => {
  for (const alias of ["admin", "faculty", "hod"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end(), worker.end()]); });

test("the office schedules an end of access; on the day the worker ends posts, rosters and mentoring, audited as the office", async () => {
  const admin = as("admin", "admin"), person = randomUUID(), args = [f.institution, person];
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [person, "Fictional visiting lecturer", `${person}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'faculty')", args);
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$3,$2,'faculty')", [...args, f.offering]);
  await owner.query("INSERT INTO section_mentor(institution_id,section_id,account_id,assigned_by) VALUES($1,$3,$2,$4)", [...args, f.section, admin.account]);
  try {
    for (const who of [as("faculty", "faculty"), as("hod", "hod")])
      await assert.rejects(scheduleAccess(who, { operation: "schedule", account: person, endsOn: ist(5), reason: "Contract ends" }), /unavailable|out of date|can do this/);
    await assert.rejects(scheduleAccess(admin, { operation: "schedule", account: admin.account, endsOn: ist(5), reason: "x" }), /unavailable|out of date|can do this/, "not yourself");
    await assert.rejects(scheduleAccess(admin, { operation: "schedule", account: person, endsOn: ist(0), reason: "Today" }), /future date/);
    await assert.rejects(scheduleAccess(admin, { operation: "schedule", account: randomUUID(), endsOn: ist(5), reason: "x" }), /no current post/);
    await scheduleAccess(admin, { operation: "schedule", account: person, endsOn: ist(5), reason: "Contract ends" });
    assert.equal((await scheduledEnds(admin)).find(e => e.account_id === person)?.ends_on, ist(5));
    assert.deepEqual(await scheduledEnds(as("faculty", "faculty")), []);
    assert.equal(await runScheduledEnds(worker) >= 0, true);
    assert.equal((await owner.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", args)).rowCount, 1, "nothing ends before the day");
    // The day arrives.
    await owner.query("UPDATE account_expiry SET ends_on=current_date-1 WHERE institution_id=$1 AND account_id=$2", args);
    assert.ok(await runScheduledEnds(worker) >= 1);
    assert.equal((await owner.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", args)).rowCount, 0);
    assert.equal((await owner.query("SELECT 1 FROM roster WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", args)).rowCount, 0);
    assert.equal((await owner.query("SELECT 1 FROM section_mentor WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", args)).rowCount, 0, "the class mentor post ends too");
    const { rows: [event] } = await owner.query<{ actor_id: string }>("SELECT actor_id FROM audit_event WHERE institution_id=$1 AND subject_id=$2 AND action='account.expiry_scheduled'", args);
    assert.equal(event.actor_id, admin.account, "the schedule is audited as the admin who set it");
    const { rows: [done] } = await owner.query<{ done_at: Date }>("SELECT done_at FROM account_expiry WHERE institution_id=$1 AND account_id=$2", args);
    assert.ok(done.done_at, "the worker records when it ended access");
    assert.equal(await runScheduledEnds(worker), 0, "runs once");
    const listed = (await scheduledEnds(admin)).find(e => e.account_id === person);
    assert.deepEqual([listed?.done, listed?.coming_classes], [true, 0]);
    await assert.rejects(scheduleAccess(admin, { operation: "cancel", account: person }), /unavailable|out of date|can do this/, "a completed end cannot be cancelled");
  } finally {
    await owner.query("DELETE FROM account_expiry WHERE institution_id=$1 AND account_id=$2", args);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND subject_id=$2", args);
    await owner.query("DELETE FROM section_mentor WHERE institution_id=$1 AND account_id=$2", args);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2", args);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", args);
    await owner.query('DELETE FROM "user" WHERE id=$1', [person]);
  }
});
