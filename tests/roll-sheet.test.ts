// covers: FC-005, ID-004, SA-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { sessionDetail } from "../lib/academic-day";
import { db } from "../lib/db";
import { confirmation, countMarks, fullMarks, type Mark, type Marks } from "../lib/roll-entry";
import { saveRollSheet, waitingClasses } from "../lib/roll-sheet";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const accounts = new Map<string, string>(), sessions: string[] = [], room = randomUUID(), extra = [`${room}-1`, `${room}-2`];
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ account: accounts.get(alias)!, role, institution });
/** A published class; hours are relative to now. */
async function held(from = -26, to = -25) {
  const id = randomUUID();
  await owner.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()+$7*interval '1 hour',now()+$8*interval '1 hour','[)'),'published',1,$5,now())`,
  [f.institution, id, f.offering, f.section, accounts.get("faculty"), room, from, to]);
  sessions.push(id);
  return id;
}
async function sheet(session: string, given: (ids: string[]) => Partial<Marks> = () => ({}), revision = 1) {
  const { learners } = (await sessionDetail(as("faculty", "faculty"), session))!;
  const marks = fullMarks(learners, given(learners.map(l => l.student)));
  return { session, revision, marks, reason: "", confirmed: confirmation(countMarks(marks)) };
}
const saved = async (session: string) => (await owner.query<{ revision: number; student_id: string; status: string; observed_late: boolean }>(
  "SELECT revision,student_id,status,observed_late FROM class_attendance_mark WHERE session_id=$1 ORDER BY revision,student_id", [session])).rows;

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["faculty", "replacement", "student", "tenant"]) {
    accounts.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  }
  await owner.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Roll room ${room}`]);
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") SELECT x,'Roll Student '||n,x||'@nexus.example.invalid',false FROM unnest($1::text[]) WITH ORDINALITY u(x,n)`, [extra]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) SELECT $1,unnest($2::text[]),'student'", [f.institution, extra]);
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) SELECT $1,$2,unnest($3::text[]),'student'", [f.institution, f.offering, extra]);
});
after(async () => {
  try {
    for (const table of ["class_attendance_mark", "class_attendance_revision"]) await owner.query(`DELETE FROM ${table} WHERE session_id=ANY($1::uuid[])`, [sessions]);
    await owner.query("DELETE FROM audit_event WHERE entity_id=ANY($1)", [sessions]).catch(() => undefined);
    await owner.query("DELETE FROM class_session WHERE id=ANY($1::uuid[])", [sessions]);
    await owner.query("DELETE FROM campus_resource WHERE id=$1", [room]);
    await owner.query("DELETE FROM roster WHERE account_id=ANY($1::text[])", [extra]);
    await owner.query("DELETE FROM membership WHERE account_id=ANY($1::text[])", [extra]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1::text[])', [extra]);
  } finally { await Promise.all([owner.end(), db.end()]); }
});

test("attendance is saved only with the numbers the teacher confirmed", async () => {
  const faculty = as("faculty", "faculty"), session = await held();
  const input = await sheet(session, ids => ({ [ids[0]]: "absent" }));
  for (const confirmed of [null, "", "yes", confirmation({ present: Object.keys(input.marks).length, absent: 0, late: 0 })]) {
    assert.deepEqual(await saveRollSheet(faculty, { ...input, confirmed }), { kind: "review", counts: countMarks(input.marks) });
  }
  assert.deepEqual(await saved(session), [], "nothing is written before the check, everyone present included");
  assert.equal((await sessionDetail(faculty, session))?.row.state, "published");
  assert.deepEqual(await saveRollSheet(faculty, input), { kind: "saved", counts: countMarks(input.marks) });
  assert.equal((await saved(session)).filter(m => m.status === "absent").length, 1);
});

test("a double press and a lost answer save once and still say saved", async () => {
  const faculty = as("faculty", "faculty"), session = await held(-28, -27);
  const input = await sheet(session, ids => ({ [ids[1]]: "absent", [ids[2]]: "late" }));
  const both = await Promise.all([saveRollSheet(faculty, input), saveRollSheet(faculty, input)]);
  assert.deepEqual(both.map(r => r.kind), ["saved", "saved"]);
  assert.equal(both.filter(r => r.kind === "saved" && r.already).length, 1);
  assert.deepEqual([...new Set((await saved(session)).map(m => m.revision))], [1]);
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE entity_id=$1 AND action LIKE 'attendance.%'", [session])).rowCount, 1);
  // The same screen with other marks is a newer record's business: refused, and the first record stays.
  const other = await sheet(session, ids => ({ [ids[0]]: "absent" }));
  const refused = await saveRollSheet(faculty, { ...other, revision: 1 });
  assert.ok(refused.kind === "refused" && refused.stale && /already saved from another phone/.test(refused.message));
  assert.deepEqual([...new Set((await saved(session)).map(m => m.revision))], [1]);
});

test("corrections keep their rules: a reason, a new revision, the first marks kept", async () => {
  const faculty = as("faculty", "faculty"), session = await held(-30, -29);
  const first = await sheet(session, ids => ({ [ids[0]]: "absent" }));
  assert.equal((await saveRollSheet(faculty, first)).kind, "saved");
  const fixed = await sheet(session, ids => ({ [ids[0]]: "late-manual" }), 2);
  const bare = await saveRollSheet(faculty, fixed);
  assert.ok(bare.kind === "refused" && !bare.stale && /correction reason/.test(bare.message));
  const long = await saveRollSheet(faculty, { ...fixed, reason: "x".repeat(501) });
  assert.ok(long.kind === "refused" && /shorter reason/.test(long.message));
  assert.equal((await saveRollSheet(faculty, { ...fixed, reason: "Arrived after roll call" })).kind, "saved");
  const student = Object.keys(first.marks)[0];
  assert.deepEqual((await saved(session)).filter(m => m.student_id === student).map(m => [m.revision, m.status, m.observed_late]), [[1, "absent", false], [2, "present", true]]);
});

test("a cancelled, moved or changed class and a changed class list are refused in plain words", async () => {
  const faculty = as("faculty", "faculty");
  const refuse = async (input: Parameters<typeof saveRollSheet>[1], words: RegExp, stale = true, scope = faculty) => {
    const result = await saveRollSheet(scope, input);
    assert.ok(result.kind === "refused" && result.stale === stale, JSON.stringify(result));
    assert.match(result.message, words);
    assert.doesNotMatch(result.message, /unavailable|—|!/);
    assert.deepEqual(await saved(String(input.session)), []);
  };
  const cancelled = await held(-32, -31), a = await sheet(cancelled);
  await owner.query("UPDATE class_session SET state='cancelled',change_reason='Holiday',revision=2 WHERE id=$1", [cancelled]);
  await refuse(a, /cancelled while you were marking/);
  const moved = await held(-34, -33), b = await sheet(moved);
  await owner.query("UPDATE class_session SET change_reason='Room',revision=2 WHERE id=$1", [moved]);
  await refuse(b, /timetable for this class changed/);
  const listed = await held(-36, -35), c = await sheet(listed);
  await owner.query("UPDATE roster SET ended_at=now() WHERE account_id=$1", [extra[1]]);
  try { await refuse(c, /class list changed/); } finally { await owner.query("UPDATE roster SET ended_at=NULL WHERE account_id=$1", [extra[1]]); }
  await refuse({ ...c, marks: { [extra[0]]: "present" }, confirmed: "1.0.0" }, /class list changed/);
  // Not yet started, another teacher's class, another college, a student, and no class at all.
  const future = await held(2, 3), d = await sheet(future);
  await refuse(d, /opens when the class starts/);
  const own = await sheet(listed);
  await refuse(own, /no longer in your timetable/, true, as("replacement", "faculty"));
  await refuse(own, /no longer in your timetable/, true, as("faculty", "faculty", f.otherInstitution));
  const learner = await saveRollSheet(as("student", "student"), own);
  assert.equal(learner.kind, "refused");
  await refuse({ ...own, session: randomUUID() }, /no longer in your timetable/);
  assert.equal((await saveRollSheet(faculty, { ...own, session: "nonsense" })).kind, "refused");
  assert.equal((await saveRollSheet(faculty, { ...own, marks: { ...own.marks, [extra[0]]: "expelled" as Mark } })).kind, "refused");
  assert.deepEqual(await saved(listed), []);
});

test("waiting classes are this teacher's started, unrecorded classes, newest first", async () => {
  const faculty = as("faculty", "faculty");
  const older = await held(-50, -49), live = await held(-0.5, 0.4), later = await held(1, 1.5);
  const { now, waiting } = await waitingClasses(faculty);
  const ids = waiting.map(c => c.id);
  assert.ok(ids.includes(older) && ids.includes(live) && !ids.includes(later));
  assert.ok(ids.indexOf(live) < ids.indexOf(older));
  assert.ok(Math.abs(now.getTime() - Date.now()) < 60_000);
  await saveRollSheet(faculty, await sheet(live));
  assert.ok(!(await waitingClasses(faculty)).waiting.some(c => c.id === live));
  assert.ok(!(await waitingClasses(as("replacement", "faculty"))).waiting.some(c => c.id === older));
  assert.deepEqual((await waitingClasses(as("student", "student"))).waiting, []);
});
