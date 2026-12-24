// covers: ID-012
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { officeExport } from "../lib/exports";
import { decideNameCorrection, requestNameCorrection } from "../lib/student-records";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution: string = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["admin", "principal", "faculty", "hod", "student", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("only the office exports students and attendance, within its own college, and each download is audited", async () => {
  const admin = as("admin", "admin");
  const before = (await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND action LIKE 'export.%'", [f.institution])).rows[0].n;
  const students = (await officeExport(admin, "students"))!;
  const [header, ...lines] = students.trim().split("\r\n");
  assert.equal(header, "Name,Email,USN,Semester,Sections");
  assert.ok(lines.some(l => l.startsWith("Asha Sen,")));
  assert.equal(lines.some(l => l.includes(demoEmail("tenant"))), false, "another college's student is not exported");
  const attendance = (await officeExport(admin, "attendance"))!;
  assert.equal(attendance.split("\r\n")[0], "Name,USN,Course,Section,Term,Present,Recorded classes,Percent");
  for (const who of [as("faculty", "faculty"), as("hod", "hod"), as("student", "student"), { ...admin, institution: f.otherInstitution }])
    assert.equal(await officeExport(who, "students"), null);
  const after = (await owner.query<{ n: number; who: string }>("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND action LIKE 'export.%'", [f.institution])).rows[0].n;
  assert.equal(after, before + 2);
});

test("both exports use the student's corrected name once a correction is approved", async () => {
  const admin = as("admin", "admin"), student = as("student", "student").account;
  const request = await requestNameCorrection(admin, { account: student, name: "Zoya Menon", reason: "Spelling on the admission order" });
  await decideNameCorrection(as("principal", "principal"), { correction: request, decision: "approve", reason: "Checked" });
  try {
    for (const kind of ["students", "attendance"] as const) assert.ok(!/^Asha Sen,/m.test((await officeExport(admin, kind))!), kind);
    assert.match((await officeExport(admin, "students"))!, new RegExp(`^Zoya Menon,${demoEmail("student")}`, "m"));
  } finally {
    await owner.query("DELETE FROM record_name WHERE institution_id=$1 AND account_id=$2", [f.institution, student]);
    await owner.query("DELETE FROM name_correction WHERE institution_id=$1 AND account_id=$2", [f.institution, student]);
  }
});
