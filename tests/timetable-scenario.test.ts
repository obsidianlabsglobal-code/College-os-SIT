// covers: LE-018
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { timetableAssumptions, timetableScenario, timetableScenarioOptions } from "../lib/timetable-scenario";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const room = { a: randomUUID(), b: randomUUID(), c: randomUUID() };
const cls = { c1: randomUUID(), c2: randomUUID(), past: randomUUID() };
// Far ahead, on whole hours, so nothing else the suite schedules overlaps.
const base = new Date(Math.floor(Date.now() / 3600000) * 3600000 + (400 + Math.floor(Math.random() * 300)) * 86400000);
const at = (day: number, hour: number) => new Date(base.getTime() + day * 86400000 + hour * 3600000);
const slot = (day: number, hour: number) => `[${at(day, hour).toISOString()},${at(day, hour + 1).toISOString()})`;
let addedOutsider = false;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  for (const [id, cap, name] of [[room.a, 60, "Current"], [room.b, 1, "Small"], [room.c, 40, "Busy"]] as const)
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',$4)", [i, id, `${name} room ${id.slice(0, 6)}`, cap]);
  // A second student on the course, who also takes Section B's class.
  addedOutsider = !!(await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student') ON CONFLICT DO NOTHING",
    [i, fixtures.offering, as.get("outsider")!.account])).rowCount;
  const [riya, rohan, mira] = [as.get("faculty")!.account, as.get("replacement")!.account, as.get("admin")!.account];
  const add = (id: string, offering: string, section: string, faculty: string, r: string, s: string, state = "published") => owner.query(`INSERT INTO class_session
    (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at) VALUES ($1,$2,gen_random_uuid(),$3,$4,$5,$6,$7::tstzrange,$8,$9,now())`,
  [i, id, offering, section, faculty, r, s, state, mira]);
  await add(cls.c1, fixtures.offering, fixtures.section, riya, room.a, slot(0, 10));
  await add(cls.c2, fixtures.offering, fixtures.section, riya, room.a, slot(1, 10));
  await add(cls.past, fixtures.offering, fixtures.section, riya, room.a, `[${new Date(Date.now() - 400 * 86400000).toISOString()},${new Date(Date.now() - 400 * 86400000 + 3600000).toISOString()})`, "conducted");
  // Section B's class in the small room at 11:00 on day 0; another Section A course taught by the same teacher at 11:00 on day 1.
  await add(randomUUID(), fixtures.otherOffering, fixtures.otherSection, rohan, room.b, slot(0, 11));
  await add(randomUUID(), fixtures.otherDepartmentOffering, fixtures.section, riya, room.c, slot(1, 11));
  // The busy room has a sitting at 11:00 on day 0 (for Section B) and an approved booking at 10:00 on day 2.
  await owner.query(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,published_at,created_by)
    VALUES ($1,$2,$3,'internal','Fictional sitting',$4::tstzrange,$5,$6,'published',now(),$7)`, [i, fixtures.otherOffering, fixtures.otherSection, slot(0, 11), room.c, rohan, mira]);
  await owner.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,state,decided_by)
    VALUES ($1,$2,$3,'Fictional seminar',$4::tstzrange,'approved',$5)`, [i, room.c, rohan, slot(2, 10), mira]);
});
after(async () => {
  const rooms = Object.values(room);
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=ANY($2)", [i, rooms]);
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND room_id=ANY($2)", [i, rooms]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND room_id=ANY($2)", [i, rooms]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, rooms]);
  if (addedOutsider) await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='student'", [i, fixtures.offering, as.get("outsider")!.account]);
  await Promise.all([db.end(), owner.end()]);
});

const enrolled = async () => (await owner.query(`SELECT count(*)::int AS n FROM roster r JOIN membership m USING (institution_id,account_id,role)
  WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL`, [i, fixtures.offering])).rows[0].n as number;
const ours = <T extends { id: string }>(rows: T[]) => rows.filter(r => r.id === cls.c1 || r.id === cls.c2);

test("moving a section's upcoming classes reports seats, room, section, teacher and student clashes; read-only and principal-only", async () => {
  const principal = as.get("principal")!;
  const moved = (await timetableScenario(principal, { offering: fixtures.offering, room: room.b, shift: 60 }))!;
  const n = await enrolled();
  assert.ok(n >= 2);
  assert.equal(moved.enrolled, n);
  assert.equal(moved.capacity, 1);
  assert.equal(moved.shortfall, n - 1);
  assert.equal(moved.students_affected, n);
  const [c1, c2] = ours(moved.classes);
  assert.ok(!moved.classes.some(r => r.id === cls.past), "classes already held do not move");
  assert.equal(c1.new_start.getTime(), at(0, 11).getTime());
  assert.equal(c1.room_clash, "Another class is in the room");
  assert.deepEqual([c1.section_clash, c1.teacher_clash, c1.students_clashing], [false, false, 1]);
  assert.equal(c2.room_clash, null);
  assert.deepEqual([c2.section_clash, c2.teacher_clash, c2.students_clashing], [true, true, 0]);
  assert.ok(moved.clashing_classes >= 2);

  const busy = (await timetableScenario(principal, { offering: fixtures.offering, room: room.c, shift: 60 }))!;
  assert.equal(ours(busy.classes)[0].room_clash, "An examination sitting is in the room");
  await assert.rejects(timetableScenario(principal, { offering: fixtures.offering, room: room.c, shift: 1620 }), "shifts beyond a day are refused");
  const later = ours((await timetableScenario(principal, { offering: fixtures.offering, room: room.c, shift: 1440 }))!.classes);
  assert.deepEqual(later.map(r => r.room_clash), [null, "The room is booked"]);
  const sameRoom = (await timetableScenario(principal, { offering: fixtures.offering, room: room.a, shift: 0 }))!;
  assert.ok(ours(sameRoom.classes).every(r => !r.room_clash && !r.section_clash && !r.teacher_clash && !r.students_clashing), "a class never clashes with its own course");
  assert.equal(sameRoom.shortfall, 0);
  const timeOnly = (await timetableScenario(principal, { offering: fixtures.offering, shift: -30 }))!;
  assert.deepEqual([timeOnly.room, timeOnly.capacity, timeOnly.shortfall], [null, null, null]);
  assert.ok(ours(timeOnly.classes).every(r => r.new_room === r.room));

  // Nothing changed in the records.
  const { rows } = await owner.query("SELECT room_id,lower(slot) AS start FROM class_session WHERE institution_id=$1 AND id=$2", [i, cls.c1]);
  assert.deepEqual([rows[0].room_id, rows[0].start.getTime()], [room.a, at(0, 10).getTime()]);
  assert.ok(timetableAssumptions.some(a => /Nothing is changed/.test(a)));
});

test("the scenario refuses other roles, other colleges and changes that change nothing", async () => {
  const principal = as.get("principal")!;
  for (const alias of ["admin", "hod", "faculty", "student", "tenant"])
    assert.equal(await timetableScenario(as.get(alias)!, { offering: fixtures.offering, room: room.b, shift: 60 }), null, alias);
  assert.equal(await timetableScenario({ ...principal, institution: fixtures.otherInstitution }, { offering: fixtures.offering, room: room.b, shift: 60 }), null);
  await assert.rejects(timetableScenario(principal, { offering: fixtures.offering, shift: 0 }), /different room/);
  await assert.rejects(timetableScenario(principal, { offering: fixtures.offering, shift: 7 }));
  assert.equal(await timetableScenario(principal, { offering: fixtures.offering, room: randomUUID(), shift: 0 }), null, "a room from the list only");
  assert.ok((await timetableScenarioOptions(principal)).rooms.some(r => r.id === room.b));
  assert.deepEqual(await timetableScenarioOptions(as.get("admin")!), { offerings: [], rooms: [] });
});
