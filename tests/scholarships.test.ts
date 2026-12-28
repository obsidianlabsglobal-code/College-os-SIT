// covers: AD-014, AGST-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { advanceApplication, applyForScholarship, changeScheme, eligibility, scholarshipApplications, scholarshipSchemes } from "../lib/scholarships";
import { ownPublishedMarks } from "../lib/published-marks";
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
  for (const alias of ["student", "faculty", "hod", "principal", "tenant"]) await rejects(() => changeScheme(as.get(alias)!, post), /unavailable|out of date|can do this/);
  await rejects(() => changeScheme(admin, { ...post, closes_on: date(-1) }), /has not passed/);
  await rejects(() => changeScheme(admin, { ...post, min_semester: 6, max_semester: 3 }));
  const scheme = await changeScheme(admin, post);
  const narrow = await changeScheme(admin, { ...post, name: `Final year grant ${tag}`, min_semester: 8, max_semester: 8 });

  assert.ok((await scholarshipSchemes(student)).some(s => s.id === scheme));
  for (const alias of ["tenant", "faculty", "principal"]) assert.ok(!(await scholarshipSchemes(as.get(alias)!)).some(s => s.id === scheme), alias);

  for (const alias of ["admin", "faculty", "principal", "tenant"]) await rejects(() => applyForScholarship(as.get(alias)!, { scheme, statement: "Please" }), /unavailable|not open|out of date|can do this/);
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
  for (const alias of ["student", "faculty", "hod", "principal", "tenant"]) await rejects(() => advanceApplication(as.get(alias)!, { operation: "route", application, note: "Checked" }), /unavailable|out of date|can do this/);
  await rejects(() => advanceApplication(as.get("outsider")!, { operation: "withdraw", application }), /unavailable|out of date|can do this/);
  await owner.query("UPDATE person_detail SET semester=7 WHERE institution_id=$1 AND account_id=$2", [i, student.account]);
  await advanceApplication(admin, { operation: "route", application, note: "Statement and record checked." });
  const routed = (await scholarshipApplications(principal)).find(a => a.id === application)!;
  assert.equal(routed.state, "routed");
  assert.equal(routed.eligible, false, "the check is re-run when routed, against the corrected record");
  assert.ok(routed.checks.some(c => !c.passed && c.label.startsWith("In semesters")));
  await rejects(() => advanceApplication(admin, { operation: "route", application, note: "Again" }), /moved on/);
  for (const alias of ["admin", "student", "hod", "tenant"]) await rejects(() => advanceApplication(as.get(alias)!, { operation: "decide", application, decision: "awarded", reason: "Yes" }), /unavailable|out of date|can do this/);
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

test("a marks minimum is compared exactly with published marks and names what was counted", () => {
  const scheme = { min_semester: 3, max_semester: 6, min_marks_percent: 60 };
  const record = { usn: "4SI22EE001", semester: 5 };
  assert.equal(eligibility(record, { min_semester: 3, max_semester: 6, min_marks_percent: null }).length, 3, "no minimum means no marks check");
  const exactly = eligibility(record, scheme, { results: 4, courses: ["A", "B"], marks: 120, max: 200 });
  assert.deepEqual(exactly[3], { label: "Published marks of at least 60% (60.0%, 120 of 200 marks from 4 published results in 2 current courses)", passed: true });
  const below = eligibility(record, scheme, { results: 4, courses: ["A", "B"], marks: 119, max: 200 })[3];
  assert.deepEqual(below, { label: "Published marks of at least 60% (59.5%, 119 of 200 marks from 4 published results in 2 current courses)", passed: false });
  // 2 of 3 is 66.66...%: shown rounded down, and it meets 66% but not 67%.
  assert.equal(eligibility(record, { ...scheme, min_marks_percent: 66 }, { results: 1, courses: ["A"], marks: 2, max: 3 })[3].passed, true);
  const close = eligibility(record, { ...scheme, min_marks_percent: 67 }, { results: 1, courses: ["A"], marks: 2, max: 3 })[3];
  assert.deepEqual(close, { label: "Published marks of at least 67% (66.6%, 2 of 3 marks from 1 published result in 1 current course)", passed: false });
  assert.deepEqual(eligibility(record, scheme)[3], { label: "Published marks of at least 60% (no published marks on current courses yet)", passed: false });
});

test("only the student's own published marks on current courses count, at submission and again when routed", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, faculty = as.get("faculty")!;
  const temp = randomUUID(), student: Scope = { account: temp, role: "student", institution: i };
  const assignments: string[] = [], submissions: string[] = [];
  // Creates a published assignment with a submission from the temporary student and the given grade revisions.
  const graded = async (offering: string, max: number, revisions: { marks: number; published: boolean }[]) => {
    const { rows: [a] } = await owner.query(`INSERT INTO assignment (institution_id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,'Fictional task.',now()-interval '1 day',$4,now()-interval '3 days') RETURNING id`, [i, offering, `Marks task ${tag}`, max]);
    assignments.push(a.id);
    const { rows: [s] } = await owner.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
      VALUES ($1,$2,$3,'Fictional answer.',now()-interval '2 days',gen_random_uuid()) RETURNING id`, [i, a.id, temp]);
    submissions.push(s.id);
    for (const [n, r] of revisions.entries()) await owner.query(`INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,reason,published_at)
      VALUES ($1,$2,$3,$4,'Fictional feedback.',$5,$6)`, [i, s.id, n + 1, r.marks, n ? "Fictional correction." : null, r.published ? new Date(Date.now() - (10 - n) * 60000) : null]);
    return s.id;
  };
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [temp, `Fictional scholar ${tag}`, `${temp}@nexus.example.invalid`]);
  try {
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [i, temp]);
    await owner.query("INSERT INTO person_detail (institution_id,account_id,usn,semester) VALUES ($1,$2,$3,4)", [i, temp, `4SM${tag.toUpperCase().replace(/[^A-Z0-9]/g, "0").slice(0, 7)}`]);
    await owner.query(`INSERT INTO roster(institution_id,offering_id,account_id,role,ended_at) VALUES($1,$2,$4,'student',NULL),($1,$3,$4,'student',NULL),($1,$5,$4,'student',now())`,
      [i, fixtures.offering, fixtures.otherDepartmentOffering, temp, fixtures.otherOffering]);
    assert.deepEqual(await ownPublishedMarks(student), { results: 0, courses: [], marks: 0, max: 0 });

    // Counted: the latest published revision (14 of 20, not the earlier 10 or the unpublished 20), 21 of 30 and 25 of 50.
    await graded(fixtures.offering, 20, [{ marks: 10, published: true }, { marks: 14, published: true }, { marks: 20, published: false }]);
    await graded(fixtures.offering, 30, [{ marks: 21, published: true }]);
    await graded(fixtures.otherDepartmentOffering, 50, [{ marks: 25, published: true }]);
    // Not counted: a draft that is not yet published, and a published result on a course the student has left.
    const draft = await graded(fixtures.offering, 100, [{ marks: 100, published: false }]);
    await graded(fixtures.otherOffering, 100, [{ marks: 0, published: true }]);
    assert.deepEqual(await ownPublishedMarks(student), { results: 3, courses: ["Engineering Mechanics", "Introduction to Programming"], marks: 60, max: 100 });
    for (const who of [faculty, admin, principal, { ...student, institution: fixtures.otherInstitution }, as.get("tenant")!])
      assert.ok((await ownPublishedMarks(who))?.results !== 3, "nobody else reads these marks, and another college sees none");

    const post = { operation: "post", name: `Marks sixty m${tag}`, sponsor: "Fictional Merit Trust", summary: "Support for steady results.", min_semester: 3, max_semester: 6, closes_on: date(20) };
    for (const bad of [0, 101, 50.5, "many"]) await rejects(() => changeScheme(admin, { ...post, min_marks_percent: bad }));
    const blank = await changeScheme(admin, { ...post, name: `No marks rule m${tag}`, min_marks_percent: "" });
    const sixty = await changeScheme(admin, { ...post, min_marks_percent: "60" });
    const higher = await changeScheme(admin, { ...post, name: `Marks sixty-one m${tag}`, min_marks_percent: 61 });
    const listed = await scholarshipSchemes(student);
    assert.equal(listed.find(s => s.id === blank)!.min_marks_percent, null);
    assert.equal(listed.find(s => s.id === sixty)!.min_marks_percent, 60);
    for (const alias of ["tenant", "outsider"]) await rejects(() => applyForScholarship({ ...as.get(alias)!, institution: fixtures.otherInstitution }, { scheme: sixty, statement: "Please" }), /unavailable|not open|out of date|can do this/);

    const a60 = await applyForScholarship(student, { scheme: sixty, statement: "Steady results." });
    const a61 = await applyForScholarship(student, { scheme: higher, statement: "Steady results." });
    const aNone = await applyForScholarship(student, { scheme: blank, statement: "Steady results." });
    const mine = await scholarshipApplications(student);
    const at60 = mine.find(a => a.id === a60)!, at61 = mine.find(a => a.id === a61)!;
    assert.equal(at60.eligible, true, "exactly 60% meets a 60% minimum");
    assert.deepEqual(at60.checks.at(-1), { label: "Published marks of at least 60% (60.0%, 60 of 100 marks from 3 published results in 2 current courses)", passed: true });
    assert.equal(at61.eligible, false, "the unpublished 100 of 100 is not counted");
    assert.deepEqual(at61.checks.at(-1), { label: "Published marks of at least 61% (60.0%, 60 of 100 marks from 3 published results in 2 current courses)", passed: false });
    assert.equal(mine.find(a => a.id === aNone)!.checks.length, 3, "a scheme without a minimum has no marks check");
    assert.ok(!(await scholarshipApplications(as.get("student")!)).some(a => a.id === a60), "other students do not see these checks");

    // The teacher publishes the draft; the office's routing re-runs the check and now counts it: 160 of 200 is 80%.
    await owner.query("UPDATE grade SET published_at=now() WHERE institution_id=$1 AND submission_id=$2 AND published_at IS NULL", [i, draft]);
    await advanceApplication(admin, { operation: "route", application: a61, note: "Checked." });
    const routed = (await scholarshipApplications(principal)).find(a => a.id === a61)!;
    assert.equal(routed.eligible, true);
    assert.deepEqual(routed.checks.at(-1), { label: "Published marks of at least 61% (80.0%, 160 of 200 marks from 4 published results in 2 current courses)", passed: true });
    // Leaving a course drops its marks at the next check.
    await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, fixtures.offering, temp]);
    await advanceApplication(admin, { operation: "route", application: a60, note: "Checked." });
    const dropped = (await scholarshipApplications(principal)).find(a => a.id === a60)!;
    assert.equal(dropped.eligible, false);
    assert.deepEqual(dropped.checks.at(-1), { label: "Published marks of at least 60% (50.0%, 25 of 50 marks from 1 published result in 1 current course)", passed: false });
  } finally {
    const schemes = (await owner.query("SELECT id FROM scholarship_scheme WHERE institution_id=$1 AND name LIKE $2", [i, `% m${tag}`])).rows.map(r => r.id);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (actor_id=$2 OR subject_id=$2 OR entity_id IN (SELECT id FROM scholarship_application WHERE student_id=$2))", [i, temp]);
    await owner.query("DELETE FROM scholarship_application WHERE institution_id=$1 AND student_id=$2", [i, temp]);
    await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, schemes]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [i, schemes]);
    await owner.query("DELETE FROM scholarship_scheme WHERE institution_id=$1 AND id=ANY($2)", [i, schemes]);
    await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id=ANY($2)", [i, submissions]);
    await owner.query("DELETE FROM submission WHERE institution_id=$1 AND id=ANY($2)", [i, submissions]);
    await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2)", [i, assignments]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2", [i, temp]);
    await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [i, temp]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [i, temp]);
    await owner.query('DELETE FROM "user" WHERE id=$1', [temp]);
  }
});
