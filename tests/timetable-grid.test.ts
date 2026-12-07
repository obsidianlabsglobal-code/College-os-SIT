import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { timetable } from "../lib/academic-day";
import { clearSlot, defaultPeriods, gridSections, periodPlan, placeSlot, publishSection, savePeriods, saveSlot, sectionGrid, type Period } from "../lib/timetable-grid";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
// Early-morning periods keep these weekly classes clear of every other test's classes.
const periods: Period[] = [
  { label: "P1", start: "06:00", end: "06:40", kind: "class" },
  { label: "P2", start: "06:40", end: "07:20", kind: "class" },
  { label: "Break", start: "07:20", end: "07:30", kind: "break" },
  { label: "P3", start: "07:30", end: "08:10", kind: "class" },
];
const typedRoom = `Grid test room ${Date.now()}`;
let before_: string[] = [];

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["faculty", "hod", "replacement", "admin", "student", "outsider"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  before_ = (await owner.query<{ id: string }>("SELECT id FROM class_session WHERE institution_id=$1 AND section_id=ANY($2::uuid[])",
    [f.institution, [f.section, f.otherSection]])).rows.map(r => r.id);
  await owner.query("DELETE FROM timetable_period_plan WHERE institution_id=$1", [f.institution]);
  // The fixture teacher also teaches Section B, so a clash across classes can be tried.
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT DO NOTHING",
    [f.institution, f.otherOffering, id.get("faculty")]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT DO NOTHING",
    [f.institution, f.offering, id.get("replacement")]);
});
after(async () => {
  try {
    await owner.query(`DELETE FROM class_session WHERE institution_id=$1 AND section_id=ANY($2::uuid[]) AND NOT (id=ANY($3::uuid[]))`,
      [f.institution, [f.section, f.otherSection], before_]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND name=$2", [f.institution, typedRoom]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'", [f.institution, f.otherOffering, id.get("faculty")]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role='faculty'", [f.institution, f.offering, id.get("replacement")]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod'", [f.institution, id.get("replacement")]);
    await owner.query("DELETE FROM timetable_period_plan WHERE institution_id=$1", [f.institution]);
  } finally {
    await Promise.all([db.end(), owner.end()]);
  }
});

test("placeSlot maps a class onto periods and refuses classes that cross a break", () => {
  assert.deepEqual(placeSlot(defaultPeriods, "09:00", "10:50"), { period: 0, span: 2 });
  assert.equal(placeSlot(defaultPeriods, "09:55", "12:00"), null);
  assert.equal(placeSlot(defaultPeriods, "09:10", "09:55"), null);
});

test("the HOD sets the college's periods; faculty, stale edits and bad orders are refused", async () => {
  const hod = as("hod", "hod");
  assert.equal((await periodPlan(hod)).saved, false);
  await assert.rejects(savePeriods(as("faculty", "faculty"), { revision: 0, periods }), /unavailable/);
  await assert.rejects(savePeriods(hod, { revision: 0, periods: [periods[1], periods[0]] }), /in order/);
  await savePeriods(hod, { revision: 0, periods });
  await assert.rejects(savePeriods(as("admin", "admin"), { revision: 0, periods }), /changed/);
  const plan = await periodPlan(as("student", "student"));
  assert.deepEqual([plan.revision, plan.periods.length, plan.saved], [1, 4, true]);
});

test("grid slots: authority, clashes, publish one section, and edits that change only future classes", async () => {
  const hod = as("hod", "hod"), teacher = id.get("faculty")!;
  const slot = (extra: object) => ({ section: f.section, day: 1, period: 0, span: 1, offering: f.offering, faculty: teacher, ...extra });

  assert.ok((await gridSections(hod)).some(s => s.id === f.section));
  // Faculty, another college, an ended HOD membership and the HOD of another department are all refused.
  await assert.rejects(saveSlot(as("faculty", "faculty"), slot({})), /unavailable/);
  await assert.rejects(saveSlot(as("admin", "admin", f.otherInstitution), slot({})), /unavailable/);
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id,ended_at) VALUES ($1,$2,'hod',$3,now())", [f.institution, id.get("replacement"), f.department]);
  await assert.rejects(saveSlot(as("replacement", "hod"), slot({})), /unavailable/);
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3)", [f.institution, id.get("replacement"), f.otherDepartment]);
  await assert.rejects(saveSlot(as("replacement", "hod"), slot({})), /unavailable/);
  assert.equal(await sectionGrid(as("replacement", "hod"), f.section), null);
  assert.equal(await sectionGrid(as("faculty", "faculty"), f.section), null);

  // Monday P1 + copy to Wednesday, and a two-period class on Tuesday with a typed room.
  assert.deepEqual(await saveSlot(hod, slot({ also: [3] })), { created: 2 });
  await saveSlot(hod, slot({ day: 2, span: 2, room: typedRoom }));
  await assert.rejects(saveSlot(hod, slot({ day: 5, faculty: id.get("outsider") })), /assigned to this subject/);
  await assert.rejects(saveSlot(hod, slot({ day: 2, period: 1 })), /Section A already has Introduction to Programming in P1–P2 on Tuesday \(a draft/);
  await assert.rejects(saveSlot(hod, slot({ day: 4, period: 1, span: 2 })), /without a break/);
  // The same teacher cannot be put in Section B at the same time.
  await assert.rejects(saveSlot(hod, { ...slot({}), section: f.otherSection, offering: f.otherOffering }), /Riya Rao already teaches Section A in P1 on Monday/);
  await saveSlot(hod, { ...slot({ period: 3 }), section: f.otherSection, offering: f.otherOffering });

  let grid = (await sectionGrid(hod, f.section))!;
  assert.deepEqual(grid.slots.map(s => [s.weekday, s.starts, s.ends, s.state, s.room]),
    [[1, "06:00", "06:40", "draft", null], [2, "06:00", "07:20", "draft", typedRoom], [3, "06:00", "06:40", "draft", null]]);
  assert.ok(grid.offerings.some(o => o.id === f.offering && o.teachers.some(t => t.id === teacher)));

  // Publish week publishes only Section A.
  const published = await publishSection(hod, { section: f.section });
  assert.equal(published?.series, 3);
  const states = await owner.query<{ section_id: string; state: string; n: number }>(`SELECT section_id,state,count(*)::int AS n FROM class_session
    WHERE institution_id=$1 AND section_id=ANY($2::uuid[]) AND NOT (id=ANY($3::uuid[])) GROUP BY 1,2 ORDER BY 1,2`, [f.institution, [f.section, f.otherSection], before_]);
  assert.deepEqual(states.rows.map(r => [r.section_id, r.state, r.n]), [[f.section, "published", 48], [f.otherSection, "draft", 16]]);
  await assert.rejects(publishSection(hod, { section: f.section }), /no draft classes/);
  grid = (await sectionGrid(hod, f.section))!;
  const monday = grid.slots.find(s => s.weekday === 1)!;
  assert.equal(monday.state, "published");
  const first = (await timetable(as("student", "student"), monday.from, 1)).find(s => s.series_id === monday.series);
  assert.ok(first, "the student sees the published class");

  // Make the first Monday a past, held class; then hand the slot to another teacher.
  await owner.query(`UPDATE class_session SET slot=tstzrange(lower(slot)-interval '400 days',upper(slot)-interval '400 days','[)')
    WHERE institution_id=$1 AND id=$2`, [f.institution, first.id]);
  assert.deepEqual(await saveSlot(hod, slot({ series: monday.series, faculty: id.get("replacement"), reason: "Teacher change" })), { created: 0 });
  const rows = await owner.query<{ id: string; faculty_id: string; revision: number; change_reason: string | null }>(
    "SELECT id,faculty_id,revision,change_reason FROM class_session WHERE institution_id=$1 AND series_id=$2 ORDER BY lower(slot)", [f.institution, monday.series]);
  assert.deepEqual([rows.rows[0].faculty_id, rows.rows[0].change_reason], [teacher, null], "the past class keeps its teacher");
  assert.ok(rows.rows.slice(1).every(r => r.faculty_id === id.get("replacement") && r.revision === 2 && r.change_reason === "Teacher change"));

  // Removing a published slot cancels only what is still to come.
  assert.deepEqual(await clearSlot(hod, { section: f.section, series: monday.series }), { cancelled: 15 });
  const after_ = await owner.query<{ state: string; n: number }>("SELECT state,count(*)::int AS n FROM class_session WHERE institution_id=$1 AND series_id=$2 GROUP BY 1 ORDER BY 1",
    [f.institution, monday.series]);
  assert.deepEqual(after_.rows.map(r => [r.state, r.n]), [["cancelled", 15], ["published", 1]]);
  // A draft slot is removed outright.
  const draftB = (await sectionGrid(hod, f.otherSection))!.slots[0];
  await clearSlot(hod, { section: f.otherSection, series: draftB.series });
  assert.equal((await sectionGrid(hod, f.otherSection))!.slots.length, 0);
});
