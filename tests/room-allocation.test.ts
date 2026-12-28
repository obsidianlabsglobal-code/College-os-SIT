// covers: OP-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { allocationOptions, bookings, decideBooking, requestBooking, roomUse, setRoomDetails } from "../lib/operations";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const room = { small: randomUUID(), mid: randomUUID(), large: randomUUID(), hall: randomUUID(), unknown: randomUUID() };
const mine = new Set<string>(Object.values(room));
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const start = `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 4 * 86400000))}T10:00`;
const options = async (booking: string) => (await allocationOptions(as.get("admin")!)).filter(o => o.booking === booking && mine.has(o.id)).map(o => o.id);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity,room_type) VALUES
    ($1,$2,$3,'room','Allocation block',20,'lab'),($1,$4,$5,'room','Allocation block',40,'lab'),($1,$6,$7,'room','Allocation block',60,'lab'),
    ($1,$8,$9,'room','Allocation block',80,'classroom'),($1,$10,$11,'room','Allocation block',NULL,'lab')`,
  [i, room.small, `Small lab ${tag}`, room.mid, `Mid lab ${tag}`, room.large, `Large lab ${tag}`, room.hall, `Classroom ${tag}`, room.unknown, `Unmeasured lab ${tag}`]);
  await owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,gen_random_uuid(),$2,o.section_id,$3,$4,tstzrange(($5||':00+05:30')::timestamptz,($5||':00+05:30')::timestamptz+interval '1 hour'),'published',$3,now()
    FROM offering o WHERE o.institution_id=$1 AND o.id=$2`, [i, fixtures.offering, as.get("faculty")!.account, room.mid, start]);
});
after(async () => {
  const ids = [...mine];
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND (resource_id=ANY($2) OR requested_resource_id=ANY($2))", [i, ids]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND room_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, ids]);
  await Promise.all([db.end(), owner.end()]);
});

test("the office sees the rooms that fit a request and can approve into one of them, never into one that breaks the policy", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!;
  await rejects(() => requestBooking(faculty, { room: room.small, purpose: "x", start, minutes: 60, attendance: 0 }));
  const big = await requestBooking(faculty, { room: room.small, purpose: `Robotics workshop ${tag}`, start, minutes: 60, attendance: 35 });
  // Small lab seats 20; Mid lab has a class then; the classroom is the wrong type; the unmeasured lab has no recorded seats.
  assert.deepEqual(await options(big), [room.large]);
  for (const other of ["faculty", "student", "hod", "principal"]) assert.deepEqual(await allocationOptions(as.get(other)!), [], other);
  assert.deepEqual(await allocationOptions({ ...as.get("tenant")!, role: "admin" }), []);
  await rejects(() => decideBooking(admin, { booking: big, decision: "approved", reason: "Fine" }), /recorded seats for everyone/);
  await rejects(() => decideBooking(admin, { booking: big, decision: "approved", reason: "Fine", room: room.hall }), /same type/);
  await rejects(() => decideBooking(admin, { booking: big, decision: "approved", reason: "Fine", room: room.mid }), /class is scheduled/);
  await rejects(() => decideBooking(admin, { booking: big, decision: "approved", reason: "Fine", room: room.unknown }), /recorded seats/);
  await rejects(() => decideBooking(admin, { booking: big, decision: "approved", reason: "Fine", room: fixtures.department }), /room or lab of this college/);
  await decideBooking(admin, { booking: big, decision: "approved", reason: "Moved to a lab that seats everyone", room: room.large });
  const seen = (await bookings(faculty)).find(b => b.id === big)!;
  assert.deepEqual([seen.room, seen.requested_room, seen.expected_attendance, seen.state], [`Large lab ${tag}`, `Small lab ${tag}`, 35, "approved"]);
  const steps = (await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, big])).rows.map(r => r.action);
  assert.deepEqual(steps, ["booking.requested", "booking.approved", "booking.room_assigned"]);

  // A second request for the same hour: the large lab is now taken, and the small lab fits ten people.
  const small = await requestBooking(faculty, { room: room.small, purpose: `Tutorial ${tag}`, start, minutes: 60, attendance: 10 });
  assert.deepEqual(await options(small), [room.small]);
  await rejects(() => decideBooking(admin, { booking: small, decision: "approved", reason: "x", room: room.large }), /Another approved booking/);
  await decideBooking(admin, { booking: small, decision: "approved", reason: "As asked" });
  assert.equal((await bookings(faculty)).find(b => b.id === small)?.requested_room, null, "approved into the room asked for");
  // A request that states no attendance keeps the earlier rule: no seat count is needed.
  const open = await requestBooking(faculty, { room: room.unknown, purpose: `Club meet ${tag}`, start, minutes: 60 });
  await decideBooking(admin, { booking: open, decision: "approved", reason: "Free" });
  await assert.rejects(owner.query("UPDATE facility_booking SET requested_resource_id=resource_id WHERE institution_id=$1 AND id=$2", [i, open]), /facility_booking_reallocated/);
});

test("the office records seats and type that the policy uses; nobody else can", async () => {
  const admin = as.get("admin")!;
  for (const other of ["faculty", "student", "hod", "principal"]) await rejects(() => setRoomDetails(as.get(other)!, { room: room.unknown, capacity: 30, type: "lab" }), /unavailable|out of date|can do this/);
  await rejects(() => setRoomDetails({ ...as.get("tenant")!, role: "admin" }, { room: room.unknown, capacity: 30, type: "lab" }), /unavailable|out of date|can do this/);
  await rejects(() => setRoomDetails(admin, { room: room.unknown, capacity: 30, type: "garage" }));
  await setRoomDetails(admin, { room: room.unknown, capacity: 30, type: "lab" });
  const row = (await roomUse(admin)).find(r => r.room === `Unmeasured lab ${tag}`)!;
  assert.deepEqual([row.seats, row.room_type], [30, "lab"]);
  const later = await requestBooking(as.get("faculty")!, { room: room.small, purpose: `Evening lab ${tag}`, start: start.replace("T10:00", "T15:00"), minutes: 60, attendance: 25 });
  assert.deepEqual(await options(later), [room.unknown, room.mid, room.large], "now measured, the smallest lab that seats everyone comes first");
});
