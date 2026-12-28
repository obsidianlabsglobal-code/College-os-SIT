// covers: ID-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { databaseConnection } from "../lib/database-target";
import { retentionPeriods, runRetention, setRetentionPeriod } from "../lib/retention";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// ID-010 per-college retention periods, within a floor and a ceiling, used by the worker's clean-up. Fictional data only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: databaseConnection("worker") });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
let outsideAdmin = "";
before(async () => {
  for (const alias of ["admin", "faculty", "hod", "principal", "student", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  outsideAdmin = randomUUID();
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [outsideAdmin, "Fictional Westhaven office", `${outsideAdmin}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'admin')", [f.otherInstitution, outsideAdmin]);
});
after(async () => {
  await owner.query("DELETE FROM retention_setting WHERE institution_id IN ($1,$2)", [f.institution, f.otherInstitution]);
  await owner.query("DELETE FROM audit_event WHERE action='retention.period_set' AND institution_id IN ($1,$2)", [f.institution, f.otherInstitution]);
  await owner.query("DELETE FROM membership WHERE account_id=$1", [outsideAdmin]);
  await owner.query('DELETE FROM "user" WHERE id=$1', [outsideAdmin]);
  await Promise.all([db.end(), owner.end(), worker.end()]);
});

test("the office sets this college's keep period within bounds, audited; other roles and colleges are refused", async () => {
  const admin = as("admin", "admin");
  const before = (await retentionPeriods(admin))!;
  assert.deepEqual(before.map(p => [p.table, p.days, p.perCollege]), [["dev_mailbox", 1, false], ["sign_in_code_request", 7, false],
    ["push_message", 7, true], ["sign_in_failure", 30, false], ["sign_in_lock", 2, false], ["search_recent", 90, true], ["record_access", 365, false], ["record_watch", 365, false]]);
  for (const who of [as("faculty", "faculty"), as("hod", "hod"), as("principal", "principal"), as("student", "student")]) {
    await assert.rejects(setRetentionPeriod(who, { recordClass: "search_recent", days: 30, reason: "Shorter" }), /unavailable|out of date|can do this/);
    assert.equal(await retentionPeriods(who), null);
  }
  // Posing as an admin of this college without the post is refused.
  await assert.rejects(setRetentionPeriod({ institution: f.institution, account: outsideAdmin, role: "admin" }, { recordClass: "search_recent", days: 30, reason: "x" }), /unavailable|out of date|can do this/);
  assert.equal(await retentionPeriods({ institution: f.institution, account: outsideAdmin, role: "admin" }), null);
  // Bounds: never shorter than the floor, never longer than the ceiling; email-keyed records cannot be set per college.
  await assert.rejects(setRetentionPeriod(admin, { recordClass: "search_recent", days: 6, reason: "Too short" }), /7 to 180 days/);
  await assert.rejects(setRetentionPeriod(admin, { recordClass: "search_recent", days: 181, reason: "Too long" }), /7 to 180 days/);
  await assert.rejects(setRetentionPeriod(admin, { recordClass: "push_message", days: 31, reason: "Too long" }), /1 to 30 days/);
  await assert.rejects(setRetentionPeriod(admin, { recordClass: "sign_in_failure", days: 10, reason: "x" }));
  await assert.rejects(setRetentionPeriod(admin, { recordClass: "search_recent", days: 30, reason: " " }), /reason/i);
  await assert.rejects(owner.query("INSERT INTO retention_setting (institution_id,record_class,keep_days,reason,set_by) VALUES ($1,'search_recent',400,'x',$2)",
    [f.institution, admin.account]), /check constraint/, "the database holds the same bounds");

  await setRetentionPeriod(admin, { recordClass: "search_recent", days: 30, reason: "College policy: one month of search history" });
  await setRetentionPeriod({ institution: f.otherInstitution, account: outsideAdmin, role: "admin" }, { recordClass: "search_recent", days: 180, reason: "Keep longer" });
  const mine = (await retentionPeriods(admin))!.find(p => p.table === "search_recent")!;
  assert.equal(mine.days, 30);
  assert.equal(mine.reason, "College policy: one month of search history");
  assert.equal(mine.setBy, "Mira Bose");
  assert.equal((await retentionPeriods({ institution: f.otherInstitution, account: outsideAdmin, role: "admin" }))!.find(p => p.table === "search_recent")!.days, 180,
    "each college keeps its own period");
  const { rows: [event] } = await owner.query<{ actor_id: string; revision: number; ref: string }>(
    "SELECT actor_id,revision,ref FROM audit_event WHERE institution_id=$1 AND action='retention.period_set' ORDER BY id DESC LIMIT 1", [f.institution]);
  assert.deepEqual([event.actor_id, event.revision, event.ref], [admin.account, 30, "search_recent"]);
  await assert.rejects(worker.query("UPDATE retention_setting SET keep_days=1"), /permission denied/, "the worker only reads periods");
});

test("the worker uses each college's period, or the default", async () => {
  const admin = as("admin", "admin"), tag = randomUUID().slice(0, 8);
  await setRetentionPeriod(admin, { recordClass: "search_recent", days: 30, reason: "One month" });
  await owner.query("DELETE FROM retention_setting WHERE institution_id=$1", [f.otherInstitution]);
  const [student, tenant] = [id.get("student")!, id.get("tenant")!];
  // 45 days old: past this college's 30 days, inside the other college's default 90 days.
  await owner.query("INSERT INTO search_recent (institution_id,account_id,query,searched_at) VALUES ($1,$2,$3,now()-interval '45 days'),($1,$2,$4,now()-interval '10 days'),($5,$6,$3,now()-interval '45 days')",
    [f.institution, student, `old ${tag}`, `new ${tag}`, f.otherInstitution, tenant]);
  try {
    await runRetention(worker);
    const left = async (institution: string) => (await owner.query<{ query: string }>("SELECT query FROM search_recent WHERE institution_id=$1 AND query LIKE $2 ORDER BY query",
      [institution, `% ${tag}`])).rows.map(r => r.query);
    assert.deepEqual(await left(f.institution), [`new ${tag}`], "this college's 30 days applied");
    assert.deepEqual(await left(f.otherInstitution), [`old ${tag}`], "the other college keeps the default 90 days");
  } finally {
    await owner.query("DELETE FROM search_recent WHERE query LIKE $1", [`% ${tag}`]);
  }
});
