// covers: SL-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeOfficeDirectory, officeDirectory } from "../lib/office-directory";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = fixtures.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "faculty", "admin", "hod", "principal", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

const office = { operation: "publish", name: "Examinations section", location: "First floor, Admin block", hours: "Mon–Sat, 10:00–16:00",
  requirements: "College ID card and the hall ticket number", channel: "counter", contact: "Counter 3" };

test("the office publishes and withdraws directory entries; every current member reads the current ones", async () => {
  const admin = as("admin", "admin");
  const made: string[] = [];
  try {
    for (const who of [as("student", "student"), as("faculty", "faculty"), as("hod", "hod"), as("principal", "principal"), as("admin", "admin", fixtures.otherInstitution)])
      await assert.rejects(changeOfficeDirectory(who, office), /unavailable|out of date|can do this/);
    await assert.rejects(changeOfficeDirectory(admin, { ...office, channel: "fax" }));
    await assert.rejects(changeOfficeDirectory(admin, { ...office, requirements: " " }));

    const entry = await changeOfficeDirectory(admin, office);
    made.push(entry);
    for (const who of [as("student", "student"), as("faculty", "faculty"), as("hod", "hod"), admin]) {
      const row = (await officeDirectory(who)).find(o => o.id === entry);
      assert.deepEqual(row && [row.name, row.channel, row.contact, row.requirements], [office.name, "counter", "Counter 3", office.requirements]);
    }
    assert.equal((await officeDirectory(as("tenant", "student", fixtures.otherInstitution))).some(o => o.id === entry), false, "another college");
    assert.equal((await officeDirectory(as("student", "faculty"))).some(o => o.id === entry), false, "a role the account does not hold");

    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [fixtures.institution, id.get("student")]);
    try { assert.deepEqual(await officeDirectory(as("student", "student")), []); }
    finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [fixtures.institution, id.get("student")]); }

    await assert.rejects(changeOfficeDirectory(as("student", "student"), { operation: "withdraw", entry }), /unavailable|out of date|can do this/);
    await changeOfficeDirectory(admin, { operation: "withdraw", entry });
    await assert.rejects(changeOfficeDirectory(admin, { operation: "withdraw", entry }), /already withdrawn/);
    assert.equal((await officeDirectory(as("student", "student"))).some(o => o.id === entry), false);

    const audits = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [fixtures.institution, entry]);
    assert.deepEqual(audits.rows.map(r => r.action), ["office_directory.publish", "office_directory.withdraw"]);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [fixtures.institution, made]);
    await owner.query("DELETE FROM office_directory_entry WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.institution, made]);
  }
});
