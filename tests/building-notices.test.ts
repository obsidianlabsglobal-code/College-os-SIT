// covers: OP-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { draftNotice, noticeBuildings, notices, publishNotice } from "../lib/connected";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const building = `Block ${tag}`;
const ids = { room: randomUUID(), session: randomUUID(), booking: randomUUID() };
const titles = async (alias: string, filter: "all" | "published" | "draft" = "published") => (await notices(as.get(alias)!, filter)).map(n => n.title);
const idOf = async (title: string) => (await owner.query("SELECT id FROM notice WHERE title=$1", [title])).rows[0].id as string;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const faculty = as.get("faculty")!.account;
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room',$4)", [i, ids.room, `Room ${tag}`, building]);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,gen_random_uuid(),$3,o.section_id,$4,$5,tstzrange(now()+interval '2 days',now()+interval '2 days 1 hour'),'published',$4,now()
    FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, ids.session, fixtures.offering, faculty, ids.room]);
});
after(async () => {
  const noticeIds = (await owner.query("SELECT id FROM notice WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, noticeIds]);
  await owner.query("DELETE FROM notice WHERE institution_id=$1 AND id=ANY($2)", [i, noticeIds]);
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND id=$2", [i, ids.booking]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, ids.session]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, ids.room]);
  await Promise.all([db.end(), owner.end()]);
});

test("a building closure notice reaches only people with a class or an approved booking there, the office and the principal", async () => {
  const admin = as.get("admin")!, hod = as.get("hod")!;
  assert.ok((await noticeBuildings(admin)).includes(building));
  for (const alias of ["hod", "faculty", "student", "principal"]) assert.deepEqual(await noticeBuildings(as.get(alias)!), [], alias);
  assert.ok(!(await noticeBuildings({ ...as.get("tenant")!, role: "admin" })).includes(building));

  const title = `Water off in the block ${tag}`;
  await assert.rejects(draftNotice(admin, title, "x", undefined, { kind: "general", building }), /maintenance or closure/);
  await assert.rejects(draftNotice(hod, title, "x", fixtures.department, { kind: "operational", building }), /maintenance or closure/);
  await assert.rejects(draftNotice(admin, title, "x", undefined, { kind: "operational", building: `Nowhere ${tag}` }), /building from the list/);
  await assert.rejects(draftNotice({ ...as.get("tenant")!, role: "admin" }, title, "x", undefined, { kind: "operational", building }));
  await draftNotice(admin, title, "No water on Friday 10:00–13:00", undefined, { kind: "operational", building });
  assert.ok((await titles("admin", "draft")).includes(title));
  assert.ok(!(await titles("student", "all")).includes(title), "drafts stay with the author");
  await publishNotice(admin, await idOf(title));

  const row = (await notices(admin, "published")).find(n => n.title === title)!;
  assert.deepEqual([row.audience, row.kind], [building, "operational"]);
  for (const alias of ["admin", "principal", "student", "faculty", "hod"]) assert.ok((await titles(alias)).includes(title), `${alias} sees it`);
  for (const alias of ["outsider", "replacement", "tenant"]) assert.ok(!(await titles(alias)).includes(title), `${alias} has nothing in the building`);

  // An approved booking there brings its requester into the audience; a requested one does not.
  const outsider = as.get("outsider")!, faculty = as.get("faculty")!;
  await owner.query(`INSERT INTO facility_booking (institution_id,id,resource_id,requester_id,supervisor_id,purpose,slot)
    VALUES ($1,$2,$3,$4,$5,'Project build',tstzrange(now()+interval '3 days',now()+interval '3 days 2 hours'))`, [i, ids.booking, ids.room, outsider.account, faculty.account]);
  assert.ok(!(await titles("outsider")).includes(title), "a request is not yet a booking");
  await owner.query("UPDATE facility_booking SET state='approved',decided_by=$3,reason='Fine' WHERE institution_id=$1 AND id=$2", [i, ids.booking, admin.account]);
  assert.ok((await titles("outsider")).includes(title));

  // A class that has moved out of the window no longer counts.
  await owner.query("UPDATE class_session SET slot=tstzrange(now()+interval '20 days',now()+interval '20 days 1 hour') WHERE institution_id=$1 AND id=$2", [i, ids.session]);
  assert.ok(!(await titles("student")).includes(title), "no class there in the next 14 days");
  assert.ok((await titles("admin")).includes(title));

  // Institution-wide operational notices are unchanged.
  const wide = `Campus closed for the festival ${tag}`;
  await draftNotice(admin, wide, "Closed on Monday", undefined, { kind: "operational" });
  await publishNotice(admin, await idOf(wide));
  for (const alias of ["student", "outsider", "replacement"]) assert.ok((await titles(alias)).includes(wide), alias);
  await assert.rejects(owner.query("UPDATE notice SET kind='general' WHERE title=$1", [title]), /notice_building/, "only operational notices go to a building");
});
