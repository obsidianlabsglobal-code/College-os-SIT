// covers: ID-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeInstitution, institutionProfile } from "../lib/institution-profile";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution: string = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["admin", "faculty", "student", "principal"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("the office keeps the college's short name, academic year and campuses; every member reads them", async () => {
  const admin = as("admin", "admin"), name = `Fictional North Campus ${randomUUID().slice(0, 6)}`;
  const { rows: [saved] } = await owner.query("SELECT short_name,academic_year FROM institution_profile WHERE institution_id=$1", [f.institution]);
  let campus = "";
  try {
    for (const who of [as("faculty", "faculty"), as("student", "student"), as("principal", "principal"), { ...admin, institution: f.otherInstitution }])
      await assert.rejects(changeInstitution(who, { operation: "profile", academicYear: "2026-27" }), /unavailable|out of date|can do this/);
    await assert.rejects(changeInstitution(admin, { operation: "profile", academicYear: "2026-2027" }));
    await assert.rejects(changeInstitution(admin, { operation: "profile", academicYear: "2026-28" }), /must follow/);
    await changeInstitution(admin, { operation: "profile", shortName: "Northfield", academicYear: "2026-27" });
    campus = await changeInstitution(admin, { operation: "campus-add", name, address: "Fictional Road 1" });
    await assert.rejects(changeInstitution(admin, { operation: "campus-add", name: name.toUpperCase() }), /already exists/);
    const read = (await institutionProfile(as("student", "student")))!;
    assert.deepEqual([read.short_name, read.academic_year], ["Northfield", "2026-27"]);
    assert.ok(read.campuses.some(c => c.id === campus && c.address === "Fictional Road 1"));
    assert.equal(await institutionProfile({ ...as("student", "student"), institution: f.otherInstitution }), null, "no membership, no read");
    await assert.rejects(changeInstitution(as("faculty", "faculty"), { operation: "campus-retire", campus }), /unavailable|out of date|can do this/);
    await changeInstitution(admin, { operation: "campus-retire", campus });
    await assert.rejects(changeInstitution(admin, { operation: "campus-retire", campus }), /unavailable|out of date|can do this/);
    assert.ok(!(await institutionProfile(admin))!.campuses.some(c => c.id === campus));
    const { rows } = await owner.query<{ action: string }>("SELECT DISTINCT action FROM audit_event WHERE institution_id=$1 AND action IN ('institution.profile','institution.campus-add','institution.campus-retire') ORDER BY action", [f.institution]);
    assert.deepEqual(rows.map(r => r.action), ["institution.campus-add", "institution.campus-retire", "institution.profile"]);
  } finally {
    if (campus) await owner.query("DELETE FROM campus WHERE institution_id=$1 AND id=$2", [f.institution, campus]);
    if (saved) await owner.query("UPDATE institution_profile SET short_name=$2,academic_year=$3 WHERE institution_id=$1", [f.institution, saved.short_name, saved.academic_year]);
    else await owner.query("DELETE FROM institution_profile WHERE institution_id=$1", [f.institution]);
  }
});
