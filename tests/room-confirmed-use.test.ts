// covers: OP-001
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { campusChangeAlternatives, changeClass, sessionDetail } from "../lib/academic-day";
import { decideBooking } from "../lib/operations";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// OP-001: sections are assigned to rooms only where the room, teacher and section are free and no confirmed use (an approved room
// or lab booking, or a confirmed event booking) overlaps the class, at publication, when a class moves time, and when it moves room.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const accounts = new Map<string, string>();
const actor = (alias: string, role: Scope["role"]): Scope => ({ account: accounts.get(alias)!, role, institution: f.institution });
const room = randomUUID(), spare = randomUUID();
const wall = (instant: Date) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(instant).replace(" ", "T");
const day = wall(new Date(Date.now() + 9 * 86400000)).slice(0, 10);
const at = (hm: string) => `${day}T${hm}`;
const instant = (hm: string) => new Date(`${day}T${hm}:00+05:30`).toISOString();
const draft = (start: string, end: string, where = room) => ({ operation: "draft", room: where, offering: f.offering, faculty: accounts.get("faculty"), start, end, weeks: 1 });

async function approvedBooking(where: string, from: string, to: string) {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,state,decided_by,reason)
    VALUES ($1,$2,$3,'Robotics club practice',tstzrange($4::timestamptz,$5::timestamptz),'approved',$6,'Approved for the club') RETURNING id`,
  [f.institution, where, accounts.get("faculty"), instant(from), instant(to), accounts.get("admin")]);
  return row.id;
}

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["admin", "faculty", "replacement"]) {
    const { rows: [user] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    accounts.set(alias, user.id);
  }
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Use test block',200),($1,$4,$5,'room','Use test block',200)`,
    [f.institution, room, `Use room ${room}`, spare, `Use spare ${spare}`]);
  await owner.query("INSERT INTO teaching_room_alternative (institution_id,source_room_id,replacement_room_id) VALUES ($1,$2,$3)", [f.institution, room, spare]);
});
after(async () => {
  try {
    const rooms = [room, spare];
    await owner.query("DELETE FROM class_room_change WHERE institution_id=$1 AND (from_room_id=ANY($2) OR to_room_id=ANY($2))", [f.institution, rooms]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND room_id=ANY($2)", [f.institution, rooms]);
    await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=ANY($2)", [f.institution, rooms]);
    await owner.query("DELETE FROM teaching_room_alternative WHERE institution_id=$1 AND source_room_id=$2", [f.institution, room]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [f.institution, rooms]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

test("a class cannot be published over an approved room booking, and stays a draft to be re-planned", async () => {
  const admin = actor("admin", "admin");
  const booking = await approvedBooking(room, "09:00", "10:00");
  const clash = await changeClass(admin, draft(at("09:30"), at("10:30")));
  await assert.rejects(changeClass(admin, { operation: "publish", session: clash, revision: 0 }), /confirmed booking overlaps/);
  assert.equal((await sessionDetail(admin, clash))?.row.state, "draft");
  const adjacent = await changeClass(admin, draft(at("10:00"), at("11:00")));
  await changeClass(admin, { operation: "publish", session: adjacent, revision: 0 });
  assert.equal((await sessionDetail(admin, adjacent))?.row.state, "published", "a class may start when the booking ends");
  // Once the booking is cancelled the room is free again for the draft.
  await owner.query("UPDATE facility_booking SET state='cancelled' WHERE institution_id=$1 AND id=$2", [f.institution, booking]);
  await assert.rejects(changeClass(admin, { operation: "publish", session: clash, revision: 0 }), /already has a class/, "now the published class at 10:00 clashes");
});

test("a published class cannot move into a booked time or to a booked room; a class and a booking cannot both win the room", async () => {
  const admin = actor("admin", "admin");
  const session = await changeClass(admin, draft(at("14:00"), at("15:00")));
  await changeClass(admin, { operation: "publish", session, revision: 0 });
  await approvedBooking(room, "16:00", "17:00");
  await assert.rejects(changeClass(admin, { operation: "move", session, revision: 1, start: at("16:30"), end: at("17:30"), reason: "Guest lecture" }), /confirmed booking overlaps/);
  assert.equal((await sessionDetail(admin, session))?.row.revision, 1, "the class did not move");
  await approvedBooking(spare, "14:00", "15:00");
  assert.deepEqual((await campusChangeAlternatives(admin, session)).map(r => r.id), [], "a booked room is not offered as an alternative");
  await assert.rejects(changeClass(admin, { operation: "move-room", session, revision: 1, room: spare, reason: "Projector broken" }), /no longer an approved, available alternative/);
  // The office cannot approve a booking over the published class either.
  const { rows: [{ id: request }] } = await owner.query<{ id: string }>(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot)
    VALUES ($1,$2,$3,'Department meeting',tstzrange($4::timestamptz,$5::timestamptz)) RETURNING id`, [f.institution, room, accounts.get("faculty"), instant("14:30"), instant("15:30")]);
  await assert.rejects(decideBooking(admin, { booking: request, decision: "approved", reason: "Room is free" }), /class is scheduled/);
});

test("the teacher and the section cannot be in two rooms at once", async () => {
  const admin = actor("admin", "admin");
  const first = await changeClass(admin, draft(at("11:30"), at("12:30")));
  await changeClass(admin, { operation: "publish", session: first, revision: 0 });
  const sameTeacherAndSection = await changeClass(admin, draft(at("12:00"), at("13:00"), spare));
  await assert.rejects(changeClass(admin, { operation: "publish", session: sameTeacherAndSection, revision: 0 }), /(faculty member|section or lab batch) already has a class/);
  assert.equal((await sessionDetail(admin, sameTeacherAndSection))?.row.state, "draft");
  // A different section with a different teacher may use the other room at the same time.
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT DO NOTHING", [f.institution, f.otherOffering, accounts.get("replacement")]);
  try {
    const other = await changeClass(admin, { operation: "draft", room: spare, offering: f.otherOffering, faculty: accounts.get("replacement"), start: at("12:00"), end: at("13:00"), weeks: 1 });
    await changeClass(admin, { operation: "publish", session: other, revision: 0 });
    assert.equal((await sessionDetail(admin, other))?.row.state, "published");
  } finally {
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'", [f.institution, f.otherOffering, accounts.get("replacement")]);
  }
});
