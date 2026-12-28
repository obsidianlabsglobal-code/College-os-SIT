// covers: SA-006, SA-007, SA-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { attendanceEligibility } from "../lib/policies";
import { attendanceExceptions, decideException, excusedAbsences, requestException } from "../lib/attendance-exceptions";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"]): Scope => ({ institution: f.institution, account: id.get(alias)!, role });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "hod", "replacement", "admin"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("an HOD excuses a student's absences for approved leave without changing the recorded marks", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), dev = as("hod", "hod");
  const session = randomUUID(), room = randomUUID();
  // Rohan is made HOD of the other department for this test only: he must not decide for Asha.
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3)", [f.institution, id.get("replacement"), f.otherDepartment]);
  const otherHod = as("replacement", "hod");
  const made: string[] = [];
  try {
    // A conducted class two days ago where Asha is marked absent.
    await owner.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Exception room ${session.slice(0, 6)}`]);
    await owner.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-interval '2 days',now()-interval '2 days'+interval '1 hour','[)'),'conducted',1,$5,now())`,
      [f.institution, session, f.offering, f.section, id.get("faculty"), room]);
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, session, id.get("faculty")]);
    await owner.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,'absent')", [f.institution, session, asha.account]);
    const before = (await excusedAbsences(asha)).get(f.offering) ?? 0;

    // Only students ask; dates are bounded and ordered.
    await assert.rejects(requestException(as("faculty", "faculty"), { from: ist(-2), to: ist(-2), kind: "medical", reason: "Fever" }), /unavailable|out of date|can do this/);
    await assert.rejects(requestException(asha, { from: ist(-1), to: ist(-3), kind: "medical", reason: "Fever" }));
    await assert.rejects(requestException(asha, { from: ist(-90), to: ist(-89), kind: "medical", reason: "Fever" }), /last 60 days/);
    await assert.rejects(requestException(asha, { from: ist(-40), to: ist(-2), kind: "medical", reason: "Fever" }), /31 days/);
    const leave = await requestException(asha, { from: ist(-3), to: ist(-1), kind: "medical", reason: "Fever with a doctor's note" });
    made.push(leave);
    assert.equal((await excusedAbsences(asha)).get(f.offering) ?? 0, before, "nothing is excused until approved");

    // Who sees it: the student and HODs of departments the student studies in.
    assert.equal((await attendanceExceptions(asha)).find(r => r.id === leave)?.state, "requested");
    assert.equal((await attendanceExceptions(neel)).some(r => r.id === leave), false);
    assert.equal((await attendanceExceptions(otherHod)).some(r => r.id === leave), false);
    assert.equal((await attendanceExceptions(dev)).find(r => r.id === leave)?.student, "Asha Sen");

    // Who decides: only that HOD, once, with a reason.
    for (const who of [asha, as("faculty", "faculty"), as("admin", "admin"), otherHod])
      await assert.rejects(decideException(who, { exception: leave, decision: "approve", reason: "OK" }), /unavailable|out of date|can do this/);
    await assert.rejects(decideException(dev, { exception: leave, decision: "approve", reason: " " }));
    await decideException(dev, { exception: leave, decision: "approve", reason: "Doctor's note seen" });
    await assert.rejects(decideException(dev, { exception: leave, decision: "decline", reason: "Changed mind" }), /unavailable|out of date|can do this/);
    assert.equal((await excusedAbsences(asha)).get(f.offering), before + 1, "the absence inside the range is excused");
    // Exams and timetable read the same standing: with a published attendance policy, the row carries the offering and the excused count.
    const policy = await attendanceEligibility(asha);
    if (policy) assert.equal(policy.rows.find(r => r.offering_id === f.offering)?.excused, before + 1);
    assert.equal((await excusedAbsences(neel)).get(f.offering) ?? 0, 0);
    const { rows: [mark] } = await owner.query<{ status: string }>("SELECT status FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [f.institution, session]);
    assert.equal(mark.status, "absent", "the recorded mark is unchanged");

    // A declined request excuses nothing.
    const other = await requestException(asha, { from: ist(-2), to: ist(-2), kind: "official_duty", reason: "College fest volunteer" });
    made.push(other);
    await decideException(dev, { exception: other, decision: "decline", reason: "Not an approved duty" });
    assert.equal((await excusedAbsences(asha)).get(f.offering), before + 1);
    const { rows } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id = ANY($2::uuid[]) ORDER BY action", [f.institution, made]);
    assert.deepEqual([...new Set(rows.map(r => r.action))], ["attendance_exception.approved", "attendance_exception.declined", "attendance_exception.requested"]);
  } finally {
    await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id = ANY($2::uuid[])", [f.institution, made]);
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [f.institution, session]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [f.institution, session]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, session]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod'", [f.institution, id.get("replacement")]);
  }
});
