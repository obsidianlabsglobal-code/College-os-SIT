// covers: ID-010 (who opened a student's private record: written once per opening, seen by the student and the office, kept a year)
import "../scripts/environment";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { notifications } from "../lib/automation";
import { dataCopy } from "../lib/data-copy";
import { db } from "../lib/db";
import { officeExport } from "../lib/exports";
import { accessFilter, accessLog, KEEP_DAYS, recordOpened, recordWatch, usual, whoOpenedMine } from "../lib/record-access";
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

test("opening far more people's records than usual tells the office once a day, names no student, and shows what was opened", async t => {
  const people = Array.from({ length: 170 }, (_, n) => `watch-${n}`), teacher = one("faculty"), office = one("admin"), principal = one("principal");
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") SELECT x,'Fictional Student '||x,x||'@nexus.example.invalid',true,now(),now() FROM unnest($1::text[]) x`, [people]);
  const clean = async () => {
    await owner.query("DELETE FROM notification WHERE kind='record_watch'"); await owner.query("DELETE FROM record_watch"); await owner.query("DELETE FROM record_access");
  };
  t.after(async () => { await clean(); await owner.query("DELETE FROM audit_event WHERE action='privacy.many_records_opened'"); await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [people]); });
  const told = async (who: Scope) => (await notifications(who)).filter(n => n.kind === "record_watch");
  const open = async (who: Scope, from: number, to: number) => { for (const p of people.slice(from, to)) await recordOpened(who, "details", [p]); };
  const [hour, day] = usual.other;

  // A normal day: a page and a file that list everybody, one's mentees one by one, and the same people again and again.
  await clean();
  await recordOpened(teacher, "attendance", people);
  await recordOpened(teacher, "list", people);
  await open(teacher, 0, hour);
  await owner.query("UPDATE record_access SET opened_at=opened_at-interval '20 minutes' WHERE alone");
  await open(teacher, 0, hour);
  assert.deepEqual([(await told(office)).length, (await owner.query("SELECT 1 FROM record_watch")).rowCount], [0, 0], "a full page, a list and a normal round are no alert");

  // One more different person within the hour is.
  await open(teacher, hour, hour + 1);
  const [alert, ...more] = await told(office);
  assert.ok(alert && !more.length);
  assert.equal(alert.title, `Riya Rao opened the private records of ${hour + 1} different people within an hour. See what was opened.`);
  await open(teacher, hour + 1, hour + 30);
  assert.equal((await told(office)).length, 1, "one alert for a person and a day");
  assert.equal((await told(principal)).length, 0, "the principal hears only about the office itself");
  assert.equal((await told(teacher)).length, 0);
  const watch = (await recordWatch(office, alert.entity_id))!;
  assert.deepEqual([watch.reader, watch.role, new Set(watch.opened.map(o => o.subject)).size], ["Riya Rao", "faculty", hour + 30]);
  for (const who of ["faculty", "hod", "student"]) assert.equal(await recordWatch(one(who), alert.entity_id), null, `${who} does not see it`);
  assert.equal(await recordWatch({ ...office, institution: f.otherInstitution }, alert.entity_id), null);

  // Those the reader answers for are not counted: a mentor's mentees, the students of a class, the students of a head's department. The others still are.
  await clean();
  const hod = one("hod"), [{ department }] = (await owner.query<{ department: string }>("SELECT department_id AS department FROM membership WHERE account_id=$1 AND role='hod' AND institution_id=$2", [hod.account, f.institution])).rows;
  const course = (await owner.query("INSERT INTO course (institution_id,department_id,name) VALUES ($1,$2,'Watch course') RETURNING id", [f.institution, department])).rows[0].id;
  const offering = (await owner.query(`INSERT INTO offering (institution_id,course_id,section_id,term_id) SELECT $1,$2,section_id,term_id FROM offering WHERE id=$3 AND institution_id=$1 RETURNING id`, [f.institution, course, f.offering])).rows[0].id;
  try {
    await owner.query("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) SELECT $1,$2,x,$3 FROM unnest($4::text[]) x", [f.institution, teacher.account, office.account, people.slice(0, 60)]);
    await open(teacher, 0, 60);
    assert.equal((await told(office)).length, 0, "sixty mentees in one evening");
    await open(teacher, 60, 60 + hour);
    assert.equal((await told(office)).length, 0, "the others are counted from one, not from sixty");
    await open(teacher, 60 + hour, 61 + hour);
    assert.match((await told(office))[0].title, new RegExp(`of ${hour + 1} different people within an hour`));
    await clean();
    await owner.query("DELETE FROM mentor_assignment WHERE student_id=ANY($1)", [people]);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) SELECT $1,x,'student' FROM unnest($2::text[]) x", [f.institution, people]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1::uuid,$2::uuid,x,'student' FROM unnest($3::text[]) x UNION ALL SELECT $1::uuid,$2::uuid,$4,'faculty'", [f.institution, offering, people.slice(0, 100), teacher.account]);
    for (const who of [teacher, hod]) await open(who, 0, 100);
    assert.equal((await told(office)).length, 0, "the students of one's class, and of the head's department");
    await open(hod, 100, 100 + hour + 1);
    assert.equal((await told(office)).length, 1, "students of nobody's department count for a head too");
  } finally {
    await owner.query("DELETE FROM mentor_assignment WHERE student_id=ANY($1)", [people]); await owner.query("DELETE FROM roster WHERE offering_id=$1", [offering]); await owner.query("DELETE FROM offering WHERE id=$1", [offering]);
    await owner.query("DELETE FROM course WHERE id=$1", [course]); await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [people]);
  }

  // Slowly over a day counts too.
  await clean();
  await open(teacher, 0, day);
  await owner.query("DELETE FROM notification WHERE kind='record_watch'"); await owner.query("DELETE FROM record_watch");
  await owner.query("UPDATE record_access SET opened_at=opened_at-interval '5 hours'");
  await open(teacher, day, day + 1);
  assert.match((await told(office))[0].title, new RegExp(`of ${day + 1} different people in a day`));

  // A role that opens many every day gets room for it: the busiest ordinary day in the last month was 60, so 100 in a day is nothing new.
  await clean();
  await owner.query(`INSERT INTO record_access (institution_id,subject_id,reader_id,reader_role,what,alone,opened_at) SELECT $1,x,$2,'faculty','details',true,now()-interval '9 days' FROM unnest($3::text[]) x`, [f.institution, one("replacement").account, people.slice(0, 60)]);
  await open(teacher, 0, hour + 15);
  assert.equal((await told(office)).length, 0);
  await open(teacher, hour + 15, hour + 25);
  assert.equal((await told(office)).length, 1, "but not without end");

  // What the office itself opened goes to the principal, not to the person.
  await clean();
  await open(office, 0, usual.admin![0] + 1);
  assert.deepEqual([(await told(office)).length, (await told(principal)).length], [0, 1]);
  assert.equal(await recordWatch(office, (await told(principal))[0].entity_id), null, "nobody reads the page about themselves");
  assert.equal((await recordWatch(principal, (await told(principal))[0].entity_id))!.reader, "Mira Bose");
  for (const change of ["UPDATE record_watch SET hour_people=0", "DELETE FROM record_watch"]) await assert.rejects(db.query(change), /permission denied/);
});

test("every page and download that opens one person's private record writes the line", () => {
  // The readers of such a record. One of them in a page or a route without recordOpened beside it is a record opened without a trace.
  const readers = /\b(studentRecord|proctorRecords?|entryProof|caseEvidenceFile|printableCertificate|feeRecords|attendanceExceptions|scholarshipApplications|cases|guardianProgress|guardianAttendance|studentRecordPage)\(/;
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
