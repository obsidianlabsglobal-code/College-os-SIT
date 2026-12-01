// covers: SA-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { attendanceEligibility, decidePolicy, draftPolicy, policyVersions, publishedPolicies } from "../lib/policies";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
// The title sorts first so this policy sorts first among attendance policies for the student.
const title = `AAA attendance ${tag}`;
const ids = { room: randomUUID(), session: randomUUID(), otherScheme: randomUUID(), foreignScheme: randomUUID() };
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const faculty = as.get("faculty")!.account;
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,$3)", [i, ids.otherScheme, `Older scheme ${tag}`]);
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,$3)", [fixtures.otherInstitution, ids.foreignScheme, `Other college scheme ${tag}`]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [i, ids.room, `Scheme room ${tag}`]);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange(now()-interval '7 hours',now()-interval '6 hours'),'conducted',$4,now()
    FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, ids.session, fixtures.offering, faculty, ids.room]);
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, ids.session, faculty]);
  await owner.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,'present')", [i, ids.session, as.get("student")!.account]);
});

after(async () => {
  const policies = (await owner.query("SELECT id FROM policy WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, policies]);
  await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=ANY($2)", [i, policies]);
  await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=ANY($2)", [i, policies]);
  await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [i, ids.session]);
  await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [i, ids.session]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, ids.session]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, ids.room]);
  await owner.query("DELETE FROM academic_scheme WHERE id IN ($1,$2)", [ids.otherScheme, ids.foreignScheme]);
  await Promise.all([db.end(), owner.end()]);
});

test("an approved attendance version applies its scheme minimum to courses of that scheme, and the general minimum elsewhere", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, student = as.get("student")!;
  const draft = { kind: "attendance", title, audience: "students", body: "75% overall; 85% for the current scheme.", threshold: 75,
    schemes: [{ scheme: fixtures.scheme, threshold: 85 }] };
  for (const alias of ["faculty", "hod", "principal", "student", "tenant"]) await rejects(() => draftPolicy(as.get(alias)!, draft));
  await rejects(() => draftPolicy(admin, { ...draft, schemes: [{ scheme: fixtures.scheme, threshold: 85 }, { scheme: fixtures.scheme, threshold: 90 }] }), /each scheme once/);
  await rejects(() => draftPolicy(admin, { ...draft, schemes: [{ scheme: fixtures.scheme, threshold: 101 }] }));
  await rejects(() => draftPolicy(admin, { ...draft, kind: "general", title: `General ${tag}` }), /Only an attendance policy/);
  await rejects(() => draftPolicy(admin, { ...draft, schemes: [{ scheme: ids.foreignScheme, threshold: 85 }] }), /scheme of this institution/);
  assert.equal((await owner.query("SELECT 1 FROM policy WHERE institution_id=$1 AND title=$2", [i, title])).rowCount, 0, "a rejected draft leaves nothing");

  const { policy } = await draftPolicy(admin, draft);
  const pending = (await policyVersions(principal)).find(v => v.policy_id === policy)!;
  assert.deepEqual(pending.scheme_rules.map(r => [r.scheme_id, r.threshold]), [[fixtures.scheme, 85]], "the principal sees the scheme rule before deciding");
  assert.notEqual((await attendanceEligibility(student))?.policy.id, policy, "a draft rule never applies");
  await decidePolicy(principal, { policy, version: 1, decision: "approve", reason: "Matches the scheme regulations" });

  const first = (await attendanceEligibility(student))!;
  assert.equal(first.policy.id, policy);
  const row = first.rows.find(r => r.offering_id === fixtures.offering)!;
  assert.deepEqual([row.threshold, row.scheme_rule, row.eligible], [85, true, Number(row.percent) >= 85]);
  assert.equal(row.scheme, "Fictional Engineering Scheme");
  assert.deepEqual((await publishedPolicies(student)).find(p => p.id === policy)!.scheme_rules.map(r => r.threshold), [85]);

  // Version 2 only sets a rule for another scheme, so this course falls back to the general minimum.
  await draftPolicy(admin, { policy, body: "Only the older scheme has its own rule.", threshold: 60, schemes: [{ scheme: ids.otherScheme, threshold: 95 }] });
  assert.equal((await attendanceEligibility(student))!.rows.find(r => r.offering_id === fixtures.offering)!.threshold, 85, "the approved version stays in force until a decision");
  await decidePolicy(principal, { policy, version: 2, decision: "approve", reason: "Board decision" });
  const second = (await attendanceEligibility(student))!.rows.find(r => r.offering_id === fixtures.offering)!;
  assert.deepEqual([second.threshold, second.scheme_rule], [60, false]);

  assert.equal(await attendanceEligibility(as.get("faculty")!), null, "eligibility is the student's own");
  assert.equal((await attendanceEligibility(as.get("tenant")!))?.policy.id === policy, false, "another college never sees this policy");
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='policy.drafted'", [i, policy])).rows[0].n, 2);
});
