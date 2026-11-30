// covers: AGHD-002
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { departmentFaculty } from "../lib/department";
import { setTeachingLimit, teachingLimits } from "../lib/teaching-limits";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { fixtures as f } from "../scripts/fixtures";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional records only. The office records a weekly teaching-hour limit; workload planning compares scheduled hours with it.
after(async () => { await Promise.all([owner.end(), db.end()]); });
const i = f.institution;

test("the office records a teaching-hour limit and workload planning compares each teacher's scheduled hours with it", async () => {
  const [admin, faculty, student, hod, tenantAdmin] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("student", "student"),
    actor("hod", "hod"), actor("admin", "admin", f.otherInstitution)]);
  await clearRuns([hod]);
  const room = randomUUID(), session = randomUUID();
  const section = async (heading: string) => {
    const run = await agentRun(hod, await runAgent(hod, "workload-planning", {}));
    assert.equal(run?.state, "answered");
    return run!.preview!.sections.find(part => part.heading === heading)!;
  };
  try {
    await owner.query("DELETE FROM teaching_hour_limit WHERE institution_id=$1 AND account_id=$2", [i, faculty.account]);
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Limit room','room','Fictional block')", [i, room]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(now()+interval '2 days 3 hours',now()+interval '2 days 5 hours'),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, session, f.offering, faculty.account, room]);
    const load = (await departmentFaculty(hod)).find(row => row.account === faculty.account)!;
    assert.ok(load.upcoming_hours >= 2);
    assert.equal(load.hour_limit, null);
    assert.match((await section("At or over the teaching-hour limit")).empty!, /has not recorded/);

    for (const scope of [faculty, hod, student, tenantAdmin, { ...admin, role: "faculty" as const }])
      await assert.rejects(() => setTeachingLimit(scope, { faculty: faculty.account, hours: 10 }), /unavailable/, `${scope.role} cannot set a limit`);
    await assert.rejects(() => setTeachingLimit(admin, { faculty: student.account, hours: 10 }), /current teacher/, "only a current teacher gets a limit");
    for (const hours of [0, 41, 2.3]) await assert.rejects(() => setTeachingLimit(admin, { faculty: faculty.account, hours }));
    assert.deepEqual(await teachingLimits(hod), []);
    assert.deepEqual(await teachingLimits(tenantAdmin), []);

    const id = await setTeachingLimit(admin, { faculty: faculty.account, hours: 1 });
    assert.equal((await teachingLimits(admin)).find(row => row.account === faculty.account)?.weekly_hours, "1.0");
    const over = (await section("At or over the teaching-hour limit")).items.find(item => item.title === "Riya Rao");
    assert.match(over!.detail, /of a 1 h weekly limit, .* h over/);
    assert.match((await section("Current teaching load")).items.find(item => item.title === "Riya Rao")!.detail, /of a 1 h weekly limit/);

    assert.equal(await setTeachingLimit(admin, { faculty: faculty.account, hours: 30 }), id, "one current limit per teacher");
    assert.ok(!(await section("At or over the teaching-hour limit")).items.some(item => item.title === "Riya Rao"));
    const { rows: events } = await owner.query("SELECT action,revision,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, id]);
    assert.deepEqual(events, [{ action: "teaching_limit.set", revision: 1, subject_id: faculty.account }, { action: "teaching_limit.set", revision: 2, subject_id: faculty.account }]);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (SELECT id FROM teaching_hour_limit WHERE institution_id=$1 AND account_id=$2)", [i, faculty.account]);
    await owner.query("DELETE FROM teaching_hour_limit WHERE institution_id=$1 AND account_id=$2", [i, faculty.account]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, session]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
    await clearRuns([hod]);
  }
});
