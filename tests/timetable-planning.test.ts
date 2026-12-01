// covers: DH-008
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { departmentDrafts } from "../lib/timetable-planning";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"]): Scope => ({ institution: f.institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["faculty", "hod", "replacement", "admin", "student"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("the HOD sees the office's drafts for their department with the clashes publication would refuse", async () => {
  const room = randomUUID(), published = randomUUID(), clashing = randomUUID(), free = randomUUID();
  const at = (days: number, hour: string) => `(current_date + ${days})::timestamp + interval '${hour}'`;
  const insert = (sid: string, state: string, from: string, to: string) => owner.query(`INSERT INTO class_session
      (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange((${from}) AT TIME ZONE 'Asia/Kolkata',(${to}) AT TIME ZONE 'Asia/Kolkata','[)'),$7,$8,CASE WHEN $7='draft' THEN NULL ELSE now() END)`,
    [f.institution, sid, f.offering, f.section, id.get("faculty"), room, state, id.get("admin")]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3)", [f.institution, id.get("replacement"), f.otherDepartment]);
  try {
    await owner.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Planning room ${room.slice(0, 6)}`]);
    await insert(published, "published", at(40, "03:07"), at(40, "03:52"));
    await insert(clashing, "draft", at(40, "03:30"), at(40, "04:20"));
    await insert(free, "draft", at(41, "03:07"), at(41, "03:52"));
    const mine = (await departmentDrafts(as("hod", "hod"))).filter(d => ([clashing, free] as string[]).includes(d.id));
    assert.deepEqual(mine.map(d => [d.id, d.section_clash, d.teacher_clash, d.room_clash]), [[clashing, true, true, true], [free, false, false, false]]);
    assert.equal((await departmentDrafts(as("hod", "hod"))).some(d => d.id === published), false, "published classes are not drafts");
    for (const who of [as("replacement", "hod"), as("faculty", "faculty"), as("student", "student"), as("admin", "admin")])
      assert.equal((await departmentDrafts(who)).some(d => d.id === clashing), false);
  } finally {
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id = ANY($2::uuid[])", [f.institution, [published, clashing, free]]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod'", [f.institution, id.get("replacement")]);
  }
});
