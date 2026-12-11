// covers: DH-009, LE-018
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { sectionCompliance, supportCurves, supportCutoffScenario, thresholdCurves, thresholdScenario } from "../lib/department";
import { attendanceEligibility, decidePolicy, draftPolicy } from "../lib/policies";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const ids = { room: randomUUID(), absent: randomUUID(), present: randomUUID(), otherScheme: randomUUID(), exception: randomUUID() };

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const faculty = as.get("faculty")!.account, student = as.get("student")!.account;
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,$3)", [i, ids.otherScheme, `Older scheme ${tag}`]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [i, ids.room, `Report room ${tag}`]);
  // One absence three days ago and one presence two days ago, so the demo student is at 50% here before any exception.
  for (const [id, days, status] of [[ids.absent, 3, "absent"], [ids.present, 2, "present"]] as const) {
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange(now()-make_interval(days=>$6)-interval '1 hour',now()-make_interval(days=>$6)),'conducted',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, id, fixtures.offering, faculty, ids.room, days]);
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, id, faculty]);
    await owner.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,$4)", [i, id, student, status]);
  }
});

after(async () => {
  const policies = (await owner.query("SELECT id FROM policy WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, policies]);
  await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=ANY($2)", [i, policies]);
  await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=ANY($2)", [i, policies]);
  await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id=$2", [i, ids.exception]);
  await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2)", [i, [ids.absent, ids.present]]);
  await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2)", [i, [ids.absent, ids.present]]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.absent, ids.present]]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, ids.room]);
  await owner.query("DELETE FROM academic_scheme WHERE id=$1", [ids.otherScheme]);
  await Promise.all([db.end(), owner.end()]);
});

/** Every enrolled student's own eligibility for the course: how many have a counted rate, and how many of those are not eligible. */
async function eligibilityCounts(offering: string) {
  const { rows } = await owner.query<{ account_id: string }>(`SELECT r.account_id FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL`, [i, offering]);
  let measured = 0, below = 0, threshold: number | undefined;
  for (const { account_id } of rows) {
    const row = (await attendanceEligibility({ account: account_id, role: "student", institution: i }))?.rows.find(r => r.offering_id === offering);
    if (!row) continue;
    measured++; threshold = row.threshold;
    if (row.percent !== null && !row.eligible) below++;
  }
  return { measured, below, threshold };
}

test("DH-009: the department report uses the scheme minimum, exceptions and policy in force exactly as student eligibility does", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!;
  const { policy } = await draftPolicy(admin, { kind: "attendance", title: `Report rule ${tag}`, audience: "students", body: "Fictional", threshold: 10,
    schemes: [{ scheme: fixtures.scheme, threshold: 60 }] });
  await decidePolicy(principal, { policy, version: 1, decision: "approve", reason: "Adopted" });

  const row = (await sectionCompliance(hod)).find(c => c.offering === fixtures.offering)!;
  assert.deepEqual([row.policy, row.version, row.threshold, row.scheme_rule, row.scheme], [`Report rule ${tag}`, 1, 60, true, "Fictional Engineering Scheme"]);
  const own = await eligibilityCounts(fixtures.offering);
  assert.deepEqual([row.measured, row.below, row.threshold], [own.measured, own.below, own.threshold], "the HOD count equals the students' own eligibility");
  const student = (await attendanceEligibility(as.get("student")!))!.rows.find(r => r.offering_id === fixtures.offering)!;

  // An approved exception covering the absence leaves it out of both counts.
  const date = (await owner.query<{ d: string }>("SELECT to_char((lower(slot) AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d FROM class_session WHERE institution_id=$1 AND id=$2", [i, ids.absent])).rows[0].d;
  await owner.query(`INSERT INTO attendance_exception (institution_id,id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3,$4,$4,'medical','Fictional','approved',$5,now(),'Fictional')`, [i, ids.exception, as.get("student")!.account, date, hod.account]);
  const excused = (await attendanceEligibility(as.get("student")!))!.rows.find(r => r.offering_id === fixtures.offering)!;
  assert.equal(excused.excused, student.excused + 1);
  const after = (await sectionCompliance(hod)).find(c => c.offering === fixtures.offering)!;
  const ownAfter = await eligibilityCounts(fixtures.offering);
  assert.deepEqual([after.measured, after.below], [ownAfter.measured, ownAfter.below]);
  await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id=$2", [i, ids.exception]);

  // Version 2 sets a rule only for another scheme, so the course falls back to the general minimum in both places.
  await draftPolicy(admin, { policy, body: "Only the older scheme has its own rule.", threshold: 100, schemes: [{ scheme: ids.otherScheme, threshold: 50 }] });
  await decidePolicy(principal, { policy, version: 2, decision: "approve", reason: "Board decision" });
  const fallback = (await sectionCompliance(hod)).find(c => c.offering === fixtures.offering)!;
  assert.deepEqual([fallback.version, fallback.threshold, fallback.scheme_rule], [2, 100, false]);
  const ownFallback = await eligibilityCounts(fixtures.offering);
  assert.deepEqual([fallback.measured, fallback.below, fallback.threshold], [ownFallback.measured, ownFallback.below, ownFallback.threshold]);

  // A more recently approved attendance policy takes over for both, whatever its title.
  const { policy: later } = await draftPolicy(admin, { kind: "attendance", title: `ZZZ later rule ${tag}`, audience: "students", body: "Fictional", threshold: 1 });
  await decidePolicy(principal, { policy: later, version: 1, decision: "approve", reason: "Adopted" });
  const latest = (await sectionCompliance(hod)).find(c => c.offering === fixtures.offering)!;
  assert.deepEqual([latest.policy, latest.threshold], [`ZZZ later rule ${tag}`, 1]);
  assert.equal((await attendanceEligibility(as.get("student")!))!.policy.id, later);

  for (const alias of ["faculty", "principal", "admin", "student"]) assert.deepEqual(await sectionCompliance(as.get(alias)!), []);
  assert.deepEqual(await sectionCompliance({ ...as.get("faculty")!, role: "hod" }), [], "an HOD role without a current HOD post sees nothing");
  assert.deepEqual(await sectionCompliance({ ...as.get("tenant")!, role: "hod" }), [], "another college sees nothing");
});

test("LE-018: the principal compares an attendance minimum and a support cut-off on the same records", async () => {
  const principal = as.get("principal")!;
  const section = async (n: number) => (await thresholdScenario(principal, n))!.find(r => r.section === "Section A")!;
  const strict = await section(100), lenient = await section(1);
  assert.ok(strict.below_proposed >= 1 && lenient.below_proposed <= strict.below_proposed);
  assert.equal(typeof strict.scheme_rule, "boolean");
  const hodRow = (await sectionCompliance(as.get("hod")!)).find(c => c.offering === fixtures.offering);
  if (hodRow) assert.equal(strict.below_current, hodRow.below, "the scenario's current count matches the department report");

  const support = await supportCutoffScenario(principal, 100);
  assert.ok(Array.isArray(support));
  for (const r of support!) assert.ok(r.below_proposed >= r.below_line && r.assessed >= r.below_proposed, "a 100% cut-off includes everyone below the 60% line");
  const low = await supportCutoffScenario(principal, 1);
  for (const r of low!) assert.ok(r.below_proposed <= r.below_line);

  for (const bad of [0, 101, 50.5]) {
    assert.equal(await thresholdScenario(principal, bad), null);
    assert.equal(await supportCutoffScenario(principal, bad), null);
  }
  for (const alias of ["admin", "faculty", "student"]) assert.equal(await supportCutoffScenario(as.get(alias)!, 50), null);
  assert.ok(Array.isArray(await supportCutoffScenario(as.get("hod")!, 50)), "the HOD gets their own department's rows");
  assert.deepEqual(await supportCutoffScenario({ ...as.get("tenant")!, role: "principal" }, 50), [], "another college's principal sees no rows");
  assert.deepEqual(await supportCutoffScenario({ ...as.get("faculty")!, role: "principal" }, 50), [], "no current principal post, no rows");

  // Design Bible row 134: the slider's sorted values count exactly what the scenario counts, for any proposed value.
  const [curves, points] = await Promise.all([thresholdCurves(principal), supportCurves(principal)]);
  for (const n of [1, 50, 75, 100]) {
    for (const r of (await thresholdScenario(principal, n))!) {
      const values = curves.find(c => c.course === r.course && c.section === r.section)?.values ?? [];
      assert.equal(values.filter(v => v < n).length, r.below_proposed, `${r.course} · ${r.section} at ${n}%`);
      assert.deepEqual(values, [...values].sort((a, b) => a - b));
    }
    for (const r of (await supportCutoffScenario(principal, n))!)
      assert.equal((points.find(c => c.course === r.course && c.section === r.section)?.values ?? []).filter(v => v < n).length, r.below_proposed);
  }
  for (const alias of ["admin", "faculty", "student"]) {
    assert.deepEqual(await thresholdCurves(as.get(alias)!), []);
    assert.deepEqual(await supportCurves(as.get(alias)!), []);
  }
  assert.deepEqual(await thresholdCurves({ ...as.get("tenant")!, role: "principal" }), [], "another college's principal sees no values");
});
