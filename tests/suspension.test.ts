// covers: ID-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { databaseConnection } from "../lib/database-target";
import { changeSuspension, mySuspensions, runSuspensionLifts, suspensions } from "../lib/lifecycle";
import { workspaces, type Scope } from "../lib/scope";
import { runSchedules } from "../lib/schedules";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// ID-009 temporary suspension: the office suspends and reinstates a member's access in its own institution. Fictional data only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: databaseConnection("worker") });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
const people: string[] = [];

async function person(name: string, memberships: [string, string][]) {
  const account = randomUUID();
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [account, name, `${account}@nexus.example.invalid`]);
  for (const [institution, role] of memberships) await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,$3)", [institution, account, role]);
  people.push(account);
  return account;
}

before(async () => {
  for (const alias of ["admin", "faculty", "hod", "student"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => {
  for (const account of people) {
    await owner.query("DELETE FROM account_suspension WHERE account_id=$1 OR suspended_by=$1", [account]);
    await owner.query("DELETE FROM audit_event WHERE subject_id=$1 OR actor_id=$1", [account]);
    await owner.query("DELETE FROM roster WHERE account_id=$1", [account]);
    await owner.query("DELETE FROM membership WHERE account_id=$1", [account]);
    await owner.query('DELETE FROM "user" WHERE id=$1', [account]);
  }
  await Promise.all([db.end(), owner.end(), worker.end()]);
});

test("the office suspends a member: workspaces there stop at once, records and grants are kept, reinstatement is audited", async () => {
  const admin = as("admin", "admin");
  const lecturer = await person("Fictional suspended lecturer", [[f.institution, "faculty"], [f.otherInstitution, "faculty"]]);
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'faculty')", [f.institution, f.offering, lecturer]);
  assert.deepEqual((await workspaces(lecturer)).map(w => w.id).sort(), [f.institution, f.otherInstitution].sort());

  // Only the office may suspend; never yourself.
  for (const who of [as("faculty", "faculty"), as("hod", "hod"), as("student", "student")])
    await assert.rejects(changeSuspension(who, { operation: "suspend", account: lecturer, reason: "Inquiry" }), /unavailable|out of date|can do this/);
  await assert.rejects(changeSuspension(admin, { operation: "suspend", account: admin.account, reason: "x" }), /your own access/);
  await assert.rejects(changeSuspension(admin, { operation: "suspend", account: randomUUID(), reason: "x" }), /no current post/);
  await assert.rejects(changeSuspension(admin, { operation: "suspend", account: lecturer, reason: "x", until: ist(0) }), /after today/);

  await changeSuspension(admin, { operation: "suspend", account: lecturer, reason: "Pending an inquiry" });
  await assert.rejects(changeSuspension(admin, { operation: "suspend", account: lecturer, reason: "Again" }), /already suspended/);
  // The very next request with the existing session finds no workspace in this institution; the other college is untouched.
  assert.deepEqual((await workspaces(lecturer)).map(w => w.id), [f.otherInstitution]);
  assert.deepEqual(await mySuspensions(lecturer), [{ institution: "Northfield Institute · Fictional demo", until: null }]);
  // Records and grants are kept as they were.
  assert.equal((await owner.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", [f.institution, lecturer])).rowCount, 1);
  assert.equal((await owner.query("SELECT 1 FROM roster WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", [f.institution, lecturer])).rowCount, 1);
  const shown = (await suspensions(admin)).find(s => s.account_id === lecturer);
  assert.equal(shown?.reason, "Pending an inquiry");
  assert.equal(shown?.lifted_at, null);
  assert.deepEqual(await suspensions(as("faculty", "faculty")), [], "only the office sees suspensions");

  await assert.rejects(changeSuspension(as("faculty", "faculty"), { operation: "reinstate", account: lecturer }), /unavailable|out of date|can do this/);
  await changeSuspension(admin, { operation: "reinstate", account: lecturer });
  await assert.rejects(changeSuspension(admin, { operation: "reinstate", account: lecturer }), /not suspended/);
  assert.equal((await workspaces(lecturer)).length, 2, "access is back at once");
  const { rows: events } = await owner.query<{ action: string; actor_id: string }>(
    "SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND subject_id=$2 ORDER BY id", [f.institution, lecturer]);
  assert.deepEqual(events.map(e => [e.action, e.actor_id]), [["account.suspended", admin.account], ["account.reinstated", admin.account]]);
  const { rows: [row] } = await owner.query<{ lifted_by: string }>("SELECT lifted_by FROM account_suspension WHERE institution_id=$1 AND account_id=$2", [f.institution, lecturer]);
  assert.equal(row.lifted_by, admin.account, "the history row is kept");
});

test("another institution's admin cannot suspend here, and a suspended admin cannot act or remove the last active admin", async () => {
  const outsideAdmin = await person("Fictional Westhaven office", [[f.otherInstitution, "admin"]]);
  const lecturer = await person("Fictional lecturer two", [[f.institution, "faculty"]]);
  // Its own institution has no post for this person, and posing as our admin fails the membership check.
  await assert.rejects(changeSuspension({ institution: f.otherInstitution, account: outsideAdmin, role: "admin" }, { operation: "suspend", account: lecturer, reason: "x" }), /no current post/);
  await assert.rejects(changeSuspension({ institution: f.institution, account: outsideAdmin, role: "admin" }, { operation: "suspend", account: lecturer, reason: "x" }), /unavailable|out of date|can do this/);
  assert.deepEqual(await suspensions({ institution: f.institution, account: outsideAdmin, role: "admin" }), []);

  // A second office member: the first may suspend them because an active admin remains.
  const deputy = await person("Fictional deputy office", [[f.institution, "admin"]]);
  const admin = as("admin", "admin"), deputyScope: Scope = { institution: f.institution, account: deputy, role: "admin" };
  await changeSuspension(admin, { operation: "suspend", account: deputy, reason: "Leave of absence", until: ist(10) });
  assert.equal((await suspensions(admin)).find(s => s.account_id === deputy)?.until, ist(10));
  // While suspended the deputy cannot act, and cannot suspend the last active admin.
  await assert.rejects(changeSuspension(deputyScope, { operation: "suspend", account: admin.account, reason: "x" }), /unavailable|out of date|can do this/);
  await assert.rejects(changeSuspension(deputyScope, { operation: "reinstate", account: deputy }), /your own access/);
  assert.equal((await workspaces(deputy)).length, 0);
  await changeSuspension(admin, { operation: "reinstate", account: deputy });
  // Reinstated, the deputy acts again.
  await changeSuspension(deputyScope, { operation: "suspend", account: lecturer, reason: "x" });
  await changeSuspension(deputyScope, { operation: "reinstate", account: lecturer });
});

test("a suspension with an end date is lifted by the worker on that date, once", async () => {
  const admin = as("admin", "admin");
  const tutor = await person("Fictional visiting tutor", [[f.institution, "faculty"]]);
  await changeSuspension(admin, { operation: "suspend", account: tutor, reason: "Short break", until: ist(3) });
  assert.equal(await runSuspensionLifts(worker) >= 0, true);
  assert.equal((await workspaces(tutor)).length, 0, "nothing is lifted before the day");
  await assert.rejects(worker.query("UPDATE account_suspension SET lifted_by=$1", [tutor]), /permission denied/, "the worker records only when it lifted");
  await assert.rejects(worker.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$1,'x')", [f.institution, tutor]), /permission denied/);
  // The day arrives; the hourly schedule that ends scheduled access also lifts the suspension.
  await owner.query("UPDATE account_suspension SET until=current_date-1 WHERE institution_id=$1 AND account_id=$2", [f.institution, tutor]);
  await owner.query("UPDATE worker_schedule SET next_run_at=clock_timestamp() WHERE key='scheduled-ends'");
  const ran = await runSchedules(worker);
  assert.ok(typeof ran["scheduled-ends"] === "number" && ran["scheduled-ends"] >= 1);
  assert.equal((await workspaces(tutor)).length, 1, "access is back");
  const { rows: [row] } = await owner.query<{ lifted_at: Date | null; lifted_by: string | null }>(
    "SELECT lifted_at,lifted_by FROM account_suspension WHERE institution_id=$1 AND account_id=$2", [f.institution, tutor]);
  assert.ok(row.lifted_at);
  assert.equal(row.lifted_by, null, "lifted by the worker, not by a person");
  assert.equal(await runSuspensionLifts(worker), 0, "runs once");
});
