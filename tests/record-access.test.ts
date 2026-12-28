// covers: ID-010 (who opened a student's private record: written once per opening, seen by the student and the office, kept a year)
import "../scripts/environment";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { dataCopy } from "../lib/data-copy";
import { db } from "../lib/db";
import { officeExport } from "../lib/exports";
import { accessFilter, accessLog, KEEP_DAYS, recordOpened, whoOpenedMine } from "../lib/record-access";
import { retentionRules, runRetention } from "../lib/retention";
import type { Scope } from "../lib/scope";
import { studentRecords } from "../lib/student-records";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const as = new Map<string, Scope>(), one = (alias: string) => as.get(alias)!;
const log = async () => (await owner.query<{ reader: string; subject: string; what: string; role: string }>("SELECT reader_id AS reader,subject_id AS subject,what,reader_role AS role FROM record_access ORDER BY id")).rows;
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  await owner.query("DELETE FROM record_access");
});
after(async () => { await owner.query("DELETE FROM audit_event WHERE action='privacy.data_copied' AND actor_id=$1", [one("student").account]); await owner.query("DELETE FROM record_access"); await Promise.all([db.end(), owner.end(), worker.end()]); });

test("an opening is written once, never for the person's own record, and seen by the student and the office only", async () => {
  const office = one("admin"), student = one("student"), other = one("outsider");
  assert.equal((await studentRecords(office, [student.account])).length, 1);
  await Promise.all([studentRecords(office, [student.account]), recordOpened(student, "details", [student.account])]);
  assert.deepEqual(await log(), [{ reader: office.account, subject: student.account, what: "details", role: "admin" }], "a refresh is the same opening; one's own record is none");
  // Nothing is written for somebody who gets nothing.
  assert.deepEqual(await studentRecords(one("faculty"), [student.account]), []);
  assert.equal((await log()).length, 1);
  await recordOpened(one("hod"), "support", [student.account]);
  await recordOpened({ institution: f.institution, account: one("faculty").account, role: "guardian" }, "marks", [student.account, student.account, null]);
  const mine = await whoOpenedMine(student);
  assert.deepEqual(mine.map(o => [o.reader, o.role, o.what]), [["Riya Rao", "guardian", "marks"], ["Mira Bose", "admin", "details"]], "a support case about the student stays with staff");
  assert.deepEqual(await whoOpenedMine(other), []);
  assert.deepEqual(await whoOpenedMine({ ...student, institution: f.otherInstitution }), []);
  assert.equal((await accessLog(office, accessFilter({})))!.rows.length, 3);
  assert.deepEqual((await accessLog(office, accessFilter({ name: "dev iyer" })))!.rows.map(r => [r.reader, r.subject, r.what]), [["Dev Iyer", "Asha Sen", "support"]]);
  assert.equal((await accessLog(office, accessFilter({ name: "asha", from: "2099-01-01", page: "x" })))!.rows.length, 0);
  for (const who of ["student", "faculty", "hod", "principal"]) assert.equal(await accessLog(one(who), accessFilter({})), null);
  assert.deepEqual((await accessLog({ ...office, institution: f.otherInstitution }, accessFilter({})))!.rows, []);
  const copy = (await dataCopy(student)).parts.find(p => p.title === "Who opened your records")!;
  assert.deepEqual(copy.rows.map(r => [r.Role, r.What]), [["guardian", "marks"], ["admin", "details"]], "the copy names roles, not other people");
});

test("the office's download of the student list is an opening for every student in it", async () => {
  await owner.query("DELETE FROM record_access");
  const file = await officeExport(one("admin"), "students");
  const lines = await log();
  assert.equal(lines.length, file!.trim().split(/\r?\n/).length - 1);
  assert.ok(lines.every(l => l.what === "list"));
});

test("the app can add a line but never change or remove one, and the worker removes it after the stated time", async () => {
  for (const change of ["UPDATE record_access SET what='marks'", "DELETE FROM record_access"]) await assert.rejects(db.query(change), /permission denied/);
  await assert.rejects(worker.query("UPDATE record_access SET what='marks'"), /permission denied/);
  await owner.query("DELETE FROM record_access");
  for (const age of [KEEP_DAYS - 1, KEEP_DAYS + 1]) await owner.query("INSERT INTO record_access (institution_id,subject_id,reader_id,reader_role,what,opened_at) VALUES ($1,$2,$3,'admin','fees',now()-make_interval(days=>$4))",
    [f.institution, one("student").account, one("admin").account, age]);
  assert.equal(retentionRules.find(r => r.table === "record_access")!.days, KEEP_DAYS);
  await runRetention(worker);
  assert.equal((await log()).length, 1);
});

test("every page and download that opens one person's private record writes the line", () => {
  // The readers of such a record. One of them in a page or a route without recordOpened beside it is a record opened without a trace.
  const readers = /\b(studentRecord|proctorRecords?|entryProof|caseEvidenceFile|printableCertificate|feeRecords|attendanceExceptions|scholarshipApplications|cases|guardianProgress|guardianAttendance)\(/;
  const without: Record<string, string> = {
    "app/profile/page.tsx": "a student's own record",
    "app/leadership/boards.tsx": "counts what is waiting, shows nobody",
    "app/records/export/route.ts": "a student's own record; the office's lists are written in lib/exports.ts",
  };
  const files = globSync("app/**/*.{ts,tsx}").map(p => p.replace(/\\/g, "/")).filter(p => !p.startsWith("app/actions/") && readers.test(readFileSync(p, "utf8")));
  assert.ok(files.length > 8, "the source was read");
  assert.deepEqual(files.filter(p => !readFileSync(p, "utf8").includes("recordOpened(") && !(p in without)), [], "Call recordOpened (lib/record-access.ts) where the record is shown");
  assert.deepEqual(Object.keys(without).filter(p => !files.includes(p)), []);
});
