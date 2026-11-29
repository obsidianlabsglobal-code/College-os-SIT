// covers: AD-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { advanceApplication, applyForScholarship, changeScheme, eligibility, scholarshipApplications, scholarshipSchemes } from "../lib/scholarships";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
let savedDetail: { usn: string | null; semester: number | null } | undefined;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  savedDetail = (await owner.query("SELECT usn,semester FROM person_detail WHERE institution_id=$1 AND account_id=$2", [i, as.get("student")!.account])).rows[0];
  await owner.query(`INSERT INTO person_detail (institution_id,account_id,usn,semester) VALUES ($1,$2,$3,5)
    ON CONFLICT (institution_id,account_id) DO UPDATE SET usn=EXCLUDED.usn,semester=EXCLUDED.semester`, [i, as.get("student")!.account, `4SI${tag.toUpperCase().replace(/[^A-Z0-9]/g, "0").slice(0, 7)}`]);
});

after(async () => {
  const schemes = (await owner.query("SELECT id FROM scholarship_scheme WHERE institution_id=$1 AND name LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  const apps = (await owner.query("SELECT id FROM scholarship_application WHERE institution_id=$1 AND scheme_id=ANY($2)", [i, schemes])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, [...schemes, ...apps]]);
  await owner.query("DELETE FROM scholarship_application WHERE institution_id=$1 AND id=ANY($2)", [i, apps]);
  await owner.query("DELETE FROM scholarship_scheme WHERE institution_id=$1 AND id=ANY($2)", [i, schemes]);
  if (savedDetail) await owner.query("UPDATE person_detail SET usn=$3,semester=$4 WHERE institution_id=$1 AND account_id=$2", [i, as.get("student")!.account, savedDetail.usn, savedDetail.semester]);
  else await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [i, as.get("student")!.account]);
  await Promise.all([db.end(), owner.end()]);
});

test("eligibility checks are deterministic and every one must pass", () => {
  const scheme = { min_semester: 3, max_semester: 6 };
  assert.ok(eligibility({ usn: "4SI22EE001", semester: 5 }, scheme).every(c => c.passed));
  assert.deepEqual(eligibility({ usn: null, semester: 7 }, scheme).map(c => c.passed), [false, true, false]);
  assert.deepEqual(eligibility({ usn: "X", semester: null }, scheme).map(c => c.passed), [true, false, false]);
});

test("the office posts a scheme, a student applies with a recorded check, the office routes it and only the principal decides", async () => {
  const admin = as.get("admin")!, student = as.get("student")!, principal = as.get("principal")!;
  const post = { operation: "post", name: `Merit support ${tag}`, sponsor: "Fictional Education Trust", summary: "Tuition support for strong results.",
    min_semester: 3, max_semester: 6, closes_on: date(20) };
  for (const alias of ["student", "faculty", "hod", "principal", "tenant"]) await rejects(() => changeScheme(as.get(alias)!, post), /unavailable/);
  await rejects(() => changeScheme(admin, { ...post, closes_on: date(-1) }), /has not passed/);
  await rejects(() => changeScheme(admin, { ...post, min_semester: 6, max_semester: 3 }));
  const scheme = await changeScheme(admin, post);
  const narrow = await changeScheme(admin, { ...post, name: `Final year grant ${tag}`, min_semester: 8, max_semester: 8 });

  assert.ok((await scholarshipSchemes(student)).some(s => s.id === scheme));
  for (const alias of ["tenant", "faculty", "principal"]) assert.ok(!(await scholarshipSchemes(as.get(alias)!)).some(s => s.id === scheme), alias);

  for (const alias of ["admin", "faculty", "principal", "tenant"]) await rejects(() => applyForScholarship(as.get(alias)!, { scheme, statement: "Please" }), /unavailable|not open/);
  const application = await applyForScholarship(student, { scheme, statement: "First in my class last semester." });
  await rejects(() => applyForScholarship(student, { scheme, statement: "Again" }), /already applied/);
  const ineligible = await applyForScholarship(student, { scheme: narrow, statement: "Applying early." });
  const mine = await scholarshipApplications(student);
  assert.equal(mine.find(a => a.id === application)!.eligible, true);
  assert.equal(mine.find(a => a.id === ineligible)!.eligible, false, "an out-of-range semester is recorded, not silently rejected");
  assert.ok(!(await scholarshipApplications(as.get("outsider")!)).some(a => a.id === application), "other students see nothing");
  assert.ok(!(await scholarshipApplications(as.get("tenant")!)).some(a => a.id === application));
  assert.ok(!(await scholarshipApplications(principal)).some(a => a.id === application), "the principal sees only routed applications");

  // Nobody but the principal decides, and only after the office routes it.
  await rejects(() => advanceApplication(principal, { operation: "decide", application, decision: "awarded", reason: "Strong" }), /moved on/);
  for (const alias of ["student", "faculty", "hod", "principal", "tenant"]) await rejects(() => advanceApplication(as.get(alias)!, { operation: "route", application, note: "Checked" }), /unavailable/);
  await rejects(() => advanceApplication(as.get("outsider")!, { operation: "withdraw", application }), /unavailable/);
  await owner.query("UPDATE person_detail SET semester=7 WHERE institution_id=$1 AND account_id=$2", [i, student.account]);
  await advanceApplication(admin, { operation: "route", application, note: "Statement and record checked." });
  const routed = (await scholarshipApplications(principal)).find(a => a.id === application)!;
  assert.equal(routed.state, "routed");
  assert.equal(routed.eligible, false, "the check is re-run when routed, against the corrected record");
  assert.ok(routed.checks.some(c => !c.passed && c.label.startsWith("In semesters")));
  await rejects(() => advanceApplication(admin, { operation: "route", application, note: "Again" }), /moved on/);
  for (const alias of ["admin", "student", "hod", "tenant"]) await rejects(() => advanceApplication(as.get(alias)!, { operation: "decide", application, decision: "awarded", reason: "Yes" }), /unavailable/);
  await rejects(() => advanceApplication(principal, { operation: "decide", application, decision: "awarded", reason: " " }));
  await advanceApplication(principal, { operation: "decide", application, decision: "declined", reason: "Outside the semester range after correction." });
  await rejects(() => advanceApplication(principal, { operation: "decide", application, decision: "awarded", reason: "Changed mind" }), /moved on/);
  await rejects(() => advanceApplication(student, { operation: "withdraw", application }), /moved on/);

  const decided = (await scholarshipApplications(student)).find(a => a.id === application)!;
  assert.equal(decided.state, "declined");
  assert.equal(decided.decided_by, "Leela Varma");
  assert.equal(decided.decision_reason, "Outside the semester range after correction.");
  await advanceApplication(student, { operation: "withdraw", application: ineligible });
  assert.equal((await scholarshipApplications(admin)).find(a => a.id === ineligible)!.state, "withdrawn");

  const { rows } = await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [i, application]);
  assert.deepEqual(rows.map(r => r.action), ["scholarship_application.submitted", "scholarship_application.routed", "scholarship_application.declined"]);
  assert.equal(rows[2].subject_id, student.account);

  await changeScheme(admin, { operation: "withdraw", scheme });
  assert.ok(!(await scholarshipSchemes(student)).some(s => s.id === scheme), "withdrawn schemes close to students");
  await rejects(() => applyForScholarship(as.get("outsider")!, { scheme, statement: "Late" }), /not open/);
});
