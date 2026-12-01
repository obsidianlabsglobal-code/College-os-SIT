// covers: SL-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeMentorshipRequest, mentorshipRequests } from "../lib/mentorship-requests";
import { mentorships } from "../lib/mentoring";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "hod", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

const i = f.institution;
async function snapshot(students: string[]) {
  return (await owner.query("SELECT id FROM mentor_assignment WHERE institution_id=$1 AND student_id=ANY($2) AND ended_at IS NULL", [i, students])).rows.map(r => r.id as string);
}
async function cleanup(students: string[], before: string[]) {
  const made = (await owner.query("SELECT id FROM mentorship_request WHERE institution_id=$1 AND student_id=ANY($2)", [i, students])).rows.map(r => r.id);
  const pairs = (await owner.query("SELECT id FROM mentor_assignment WHERE institution_id=$1 AND student_id=ANY($2) AND id<>ALL($3::uuid[])", [i, students, before])).rows.map(r => r.id);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, [...made, ...pairs, ...before]]);
  await owner.query("DELETE FROM mentorship_request WHERE institution_id=$1 AND student_id=ANY($2)", [i, students]);
  await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, pairs]);
  await owner.query("UPDATE mentor_assignment SET ended_at=NULL WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, before]);
  await owner.query("DELETE FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2", [i, id.get("replacement")]);
}

test("a student asks the named mentor, who approves; the pairing starts and the decision is kept", async () => {
  const asha = as("student", "student"), rohan = as("replacement", "faculty"), riya = as("faculty", "faculty");
  const students = [asha.account], before = await snapshot(students);
  try {
    await assert.rejects(changeMentorshipRequest(asha, { operation: "request", mentor: rohan.account, reason: "Help with my project plan" }), /published list/);
    await owner.query("INSERT INTO mentor_listing (institution_id,faculty_id,expertise,state) VALUES ($1,$2,'Power systems','published')", [i, rohan.account]);
    for (const who of [riya, as("admin", "admin"), as("hod", "hod"), as("student", "student", f.otherInstitution)])
      await assert.rejects(changeMentorshipRequest(who, { operation: "request", reason: "x" }), /unavailable/);
    await assert.rejects(changeMentorshipRequest(asha, { operation: "request", reason: " " }));

    const request = await changeMentorshipRequest(asha, { operation: "request", mentor: rohan.account, reason: "Help with my project plan" });
    await assert.rejects(changeMentorshipRequest(asha, { operation: "request", reason: "Again" }), /already have/);
    assert.equal((await mentorshipRequests(riya)).some(r => r.id === request), false, "a mentor the student did not name");
    assert.equal((await mentorshipRequests(as("outsider", "student"))).some(r => r.id === request), false);
    assert.equal((await mentorshipRequests(as("admin", "admin", f.otherInstitution))).some(r => r.id === request), false);
    assert.equal((await mentorshipRequests(as("admin", "admin"))).find(r => r.id === request)?.decidable, true);
    assert.equal((await mentorshipRequests(rohan)).find(r => r.id === request)?.decidable, true);

    for (const who of [riya, as("outsider", "student"), as("hod", "hod"), as("replacement", "faculty", f.otherInstitution)])
      await assert.rejects(changeMentorshipRequest(who, { operation: "decide", request, decision: "approve", note: "Yes" }), /unavailable/);
    await assert.rejects(changeMentorshipRequest(rohan, { operation: "decide", request, decision: "approve", note: "Yes", mentor: riya.account }), /unavailable/,
      "a mentor cannot hand the request to someone else");
    await assert.rejects(changeMentorshipRequest(as("outsider", "student"), { operation: "withdraw", request }), /unavailable/);

    await changeMentorshipRequest(rohan, { operation: "decide", request, decision: "approve", note: "Happy to help; first meeting Monday" });
    await assert.rejects(changeMentorshipRequest(as("admin", "admin"), { operation: "decide", request, decision: "decline", note: "No" }), /already been decided/);
    const pair = (await mentorships(asha))[0];
    assert.equal(pair.mentor, "Rohan Roy");
    const mine = (await mentorshipRequests(asha)).find(r => r.id === request)!;
    assert.deepEqual([mine.state, mine.decided_by, mine.decision_note, mine.decidable], ["approved", "Rohan Roy", "Happy to help; first meeting Monday", false]);
    const audits = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [i, request]);
    assert.deepEqual(audits.rows.map(r => r.action), ["mentorship.requested", "mentorship.approved"]);
    if (before.length) assert.equal((await owner.query("SELECT ended_at FROM mentor_assignment WHERE id=$1", [before[0]])).rows[0].ended_at !== null, true, "earlier pairing ended");
  } finally {
    await cleanup(students, before);
  }
});

test("the office decides a request with no mentor named, choosing one or declining; a student can withdraw", async () => {
  const neel = as("outsider", "student"), admin = as("admin", "admin"), riya = as("faculty", "faculty");
  const students = [neel.account], before = await snapshot(students);
  try {
    const first = await changeMentorshipRequest(neel, { operation: "request", reason: "First year, unsure of electives" });
    assert.equal((await mentorshipRequests(riya)).some(r => r.id === first), false);
    await assert.rejects(changeMentorshipRequest(riya, { operation: "decide", request: first, decision: "approve", note: "I can" }), /unavailable/);
    await assert.rejects(changeMentorshipRequest(admin, { operation: "decide", request: first, decision: "approve", note: "Assigned" }), /Choose the faculty mentor/);
    await assert.rejects(changeMentorshipRequest(admin, { operation: "decide", request: first, decision: "approve", note: "Assigned", mentor: neel.account }), /current faculty/);
    await changeMentorshipRequest(admin, { operation: "decide", request: first, decision: "decline", note: "Mentors are assigned in the second week" });
    assert.equal((await mentorships(neel)).length, before.length);

    const second = await changeMentorshipRequest(neel, { operation: "request", reason: "Still looking" });
    await changeMentorshipRequest(neel, { operation: "withdraw", request: second });
    await assert.rejects(changeMentorshipRequest(neel, { operation: "withdraw", request: second }), /already been decided/);

    const third = await changeMentorshipRequest(neel, { operation: "request", reason: "Ready now" });
    // An ended student membership closes the request to decisions.
    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, neel.account]);
    try {
      await assert.rejects(changeMentorshipRequest(admin, { operation: "decide", request: third, decision: "approve", note: "Ok", mentor: riya.account }), /unavailable/);
      assert.equal((await mentorshipRequests(admin)).some(r => r.id === third), false);
    } finally {
      await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='student'", [i, neel.account]);
    }
    await changeMentorshipRequest(admin, { operation: "decide", request: third, decision: "approve", note: "Riya mentors first years", mentor: riya.account });
    assert.equal((await mentorships(neel))[0].mentor, "Riya Rao");
    assert.deepEqual((await mentorshipRequests(neel)).map(r => r.state), ["approved", "withdrawn", "declined"]);
  } finally {
    await cleanup(students, before);
  }
});
