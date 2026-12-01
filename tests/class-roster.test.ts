// covers: FC-003
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { classRoster } from "../lib/class-roster";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"]): Scope => ({ institution: f.institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["faculty", "replacement", "hod", "student", "admin"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("only a teacher of the course sees its class list, with each student's latest-record attendance and session activity", async () => {
  const riya = as("faculty", "faculty"), session = randomUUID(), room = randomUUID();
  const before = (await classRoster(riya, f.offering))!;
  const asha = before.members.find(m => m.id === id.get("student"))!;
  assert.ok(asha, "rostered students are listed");
  try {
    await owner.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Roster room ${room.slice(0, 6)}`]);
    await owner.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()-interval '9 days 3 hours',now()-interval '9 days 2 hours','[)'),'conducted',2,$5,now())`,
      [f.institution, session, f.offering, f.section, riya.account, room]);
    // A correction: revision 1 marked her absent, revision 2 present. Only the latest counts.
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id,reason) VALUES ($1,$2,1,$3,NULL),($1,$2,2,$3,'Marked present after checking the lab register')", [f.institution, session, riya.account]);
    await owner.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,'absent'),($1,$2,2,$3,'present')", [f.institution, session, asha.id]);
    const after = (await classRoster(riya, f.offering))!;
    const now = after.members.find(m => m.id === asha.id)!;
    assert.deepEqual([now.present - asha.present, now.recorded - asha.recorded], [1, 1]);
    assert.equal(after.activity.conducted, before.activity.conducted + 1);
    for (const who of [as("replacement", "faculty"), as("hod", "hod"), as("student", "student"), as("admin", "admin"), { ...riya, institution: f.otherInstitution }])
      assert.equal(await classRoster(who, f.offering), null);
  } finally {
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [f.institution, session]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [f.institution, session]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, session]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
  }
});
