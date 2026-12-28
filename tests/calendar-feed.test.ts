// covers: SA-010, PL-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { GET } from "../app/calendar/feed/[token]/route";
import { createAssignment, publishAssignment } from "../lib/assignments";
import { calendarFeed, cancelCalendarFeed, createCalendarFeed, feedLimits, readCalendarFeed } from "../lib/calendar-feed";
import { db } from "../lib/db";
import { icsFile, icsText } from "../lib/ics";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { classroom, type Classroom } from "./aura-attendance-support";

// The private calendar address: only its own person's items, no names, and nothing for a wrong, stopped or ended one. Fictional records only.
const i = f.institution, tag = randomUUID().slice(0, 6), holiday = randomUUID(), exam = randomUUID();
let mine: Classroom, other: Classroom, admin = "", work = "", planned = "", gone = "";
const q = (sql: string, params: unknown[] = []) => mine.owner.query(sql, params);
const get = (token: string) => GET(new Request("http://x"), { params: Promise.resolve({ token: `${token}.ics` }) });
/** The events of a file: unfolded, one object for each. */
const events = (body: string) => body.replace(/\r\n /g, "").split("BEGIN:VEVENT\r\n").slice(1).map(part => Object.fromEntries(part.split("\r\n").filter(l => l.includes(":")).map(l => [l.slice(0, l.indexOf(":")).split(";")[0], l.slice(l.indexOf(":") + 1)])));
const read = async (token: string) => { const r = await readCalendarFeed(token); assert.equal(r.state, "ok"); return events((r as { body: string }).body); };

before(async () => {
  mine = await classroom([{ name: `Signals, Systems; Part ${tag}`, present: 1, absent: 0, left: 2 }]); other = await classroom([{ name: `Other subject ${tag}`, present: 0, absent: 0, left: 2 }]);
  admin = (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  planned = await mine.session(0, 1, "published", { at: 600, length: 50 }); gone = await mine.session(0, 1, "cancelled", { at: 700, length: 50 });
  await mine.session(0, 2, "draft", { at: 600 });
  await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) VALUES ($1,$2,$3,'holiday',current_date+40,current_date+41,$4)", [i, holiday, `Fictional Fair ${tag}`, admin]);
  await q(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,room_id,invigilator_id,kind,title,slot,state,source,created_by,published_at)
    SELECT $1,$2,$3,$4,room_id,$5,'internal','IA-2',tstzrange(now()+interval '9 days',now()+interval '9 days 1 hour','[)'),'published','Fictional',$6,now() FROM class_session WHERE id=$7`, [i, exam, mine.offerings[0], mine.section, mine.teacher.account, admin, planned]);
  const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(Date.now() + 5 * 86_400_000).replace(" ", "T");
  work = await createAssignment(mine.teacher, { offering: mine.offerings[0], title: "Ask Priya about this", description: "Fictional.", deadline, marks: 10, file: null });
  await publishAssignment(mine.teacher, work);
});
after(async () => {
  try {
    await q("DELETE FROM calendar_feed WHERE account_id=ANY($1)", [[mine.student.account, mine.teacher.account, other.student.account]]);
    await q("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=$1)", [work]); await q("DELETE FROM audit_event WHERE entity_id=$1", [work]).catch(() => undefined);
    await q("DELETE FROM assignment WHERE id=$1", [work]); await q("DELETE FROM exam_sitting WHERE id=$1", [exam]); await q("DELETE FROM calendar_entry WHERE id=$1", [holiday]);
    await other.done(); await mine.done();
  } finally { await db.end(); }
});

test("a student's calendar has their classes, exam, deadline and holiday, with the room and no names", async () => {
  const token = await createCalendarFeed(mine.student), response = await get(token), body = await response.text(), list = events(body);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual([response.status, response.headers.get("content-type"), response.headers.get("cache-control"), response.headers.get("x-robots-tag")], [200, "text/calendar; charset=utf-8", "private, no-store", "noindex, nofollow"]);
  const by = (uid: string) => list.find(e => e.UID === `${uid}@calendar.nexus`)!;
  assert.deepEqual([by(`class-${planned}`).SUMMARY, by(`class-${planned}`).STATUS, /^AURA room/.test(by(`class-${planned}`).LOCATION)], [`Signals\\, Systems\\; Part ${tag}`, "CONFIRMED", true]);
  assert.deepEqual([by(`class-${gone}`).SUMMARY.startsWith("Cancelled: "), by(`class-${gone}`).STATUS, by(`class-${gone}`).TRANSP], [true, "CANCELLED", "TRANSPARENT"]);
  assert.match(by(`exam-${exam}`).SUMMARY, /^Signals.* exam$/);
  assert.match(by(`work-${work}`).SUMMARY, /: work due$/);
  assert.equal(by(`day-${holiday}`).SUMMARY, `Fictional Fair ${tag}`);
  assert.equal(Number(by(`day-${holiday}`).DTEND) > Number(by(`day-${holiday}`).DTSTART) + 1, true, "two whole days");
  assert.equal(list.filter(e => e.UID.startsWith("class-")).length, 5, "one past, two left, one tomorrow, one cancelled; the draft is not there");
  // No name of a teacher, student or class mate, no title a teacher typed, no other subject.
  assert.doesNotMatch(body, /Fictional Person|Priya|aura-att|Other subject|unwell|Fictional reason/);
  assert.ok(body.split("\r\n").every(line => Buffer.byteLength(line) <= 75), "lines are folded");
  const stored = (await q("SELECT token_hash FROM calendar_feed WHERE account_id=$1", [mine.student.account])).rows;
  assert.ok(stored.length === 1 && !JSON.stringify(stored).includes(token), "only a fingerprint is kept");
});

test("a teacher gets the classes they teach and the exam they look after; another student gets only their own", async () => {
  const teacher = await read(await createCalendarFeed(mine.teacher));
  assert.ok(teacher.some(e => e.UID === `class-${planned}@calendar.nexus`));
  assert.match(teacher.find(e => e.UID === `exam-${exam}@calendar.nexus`)!.SUMMARY, /^Exam duty: Signals/);
  const theirs = await read(await createCalendarFeed(other.student));
  assert.ok(theirs.some(e => e.SUMMARY === `Other subject ${tag}`) && !theirs.some(e => /Signals/.test(e.SUMMARY)));
  // Covered by a colleague: on that colleague's calendar, not on this one.
  const leave = randomUUID(), cover: Scope = other.teacher;
  await q("INSERT INTO staff_leave (institution_id,id,account_id,department_id,kind,starts_on,ends_on,reason,needs_principal,state,requested_by,hod_by,hod_at) VALUES ($1,$2,$3,$5,'Casual leave',current_date,current_date+3,'Fictional',false,'approved',$3,$4,now())", [i, leave, mine.teacher.account, admin, f.department]);
  await q("INSERT INTO class_substitution (institution_id,session_id,leave_id,substitute_id,assigned_by) VALUES ($1,$2,$3,$4,$5)", [i, planned, leave, cover.account, admin]);
  try {
    const has = async (who: Scope) => (await read(await createCalendarFeed(who))).some(e => e.UID === `class-${planned}@calendar.nexus`);
    assert.deepEqual([await has(mine.teacher), await has(cover)], [false, true]);
  } finally {
    await q("DELETE FROM class_substitution WHERE leave_id=$1", [leave]); await q("DELETE FROM staff_leave WHERE id=$1", [leave]); await q("DELETE FROM calendar_feed WHERE account_id=$1", [cover.account]);
  }
});

test("a wrong, replaced or stopped address is not found, and so is one whose person lost access", async () => {
  const me = mine.student, status = async (token: string) => (await get(token)).status;
  for (const wrong of ["", "x", "a".repeat(43), "../../etc", "%27%20OR%201=1"]) assert.equal(await status(wrong), 404, wrong);
  const first = await createCalendarFeed(me), second = await createCalendarFeed(me);
  assert.deepEqual([await status(first), await status(second)], [404, 200], "a new address stops the old one");
  await Promise.all([createCalendarFeed(me), createCalendarFeed(me)]);
  assert.equal((await q("SELECT count(*)::int AS n FROM calendar_feed WHERE account_id=$1 AND cancelled_at IS NULL", [me.account])).rows[0].n, 1, "two presses at once leave one");
  const token = await createCalendarFeed(me);
  await q("INSERT INTO account_suspension (institution_id,account_id,reason,suspended_by) VALUES ($1,$2,'Fictional reason',$3)", [i, me.account, admin]);
  assert.equal(await status(token), 404, "suspended");
  await q("DELETE FROM account_suspension WHERE account_id=$1", [me.account]);
  assert.equal(await status(token), 200);
  await q("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, me.account]);
  assert.equal(await status(token), 404, "left the college");
  await assert.rejects(() => createCalendarFeed(me), /unavailable/);
  await q("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [i, me.account]);
  assert.ok((await calendarFeed(me))?.last_read_at);
  await cancelCalendarFeed(me);
  assert.deepEqual([await status(token), await calendarFeed(me)], [404, null]);
  await assert.rejects(() => cancelCalendarFeed(me), /already stopped/);
  // Only students and teachers, only in a workspace they hold.
  for (const scope of [{ ...me, role: "admin" as const }, { ...me, role: "faculty" as const }, { ...me, institution: f.otherInstitution }]) await assert.rejects(async () => createCalendarFeed(scope), /unavailable/);
  assert.equal((await q("SELECT count(*)::int AS n FROM audit_event WHERE actor_id=$1 AND action LIKE 'calendar_feed.%'", [me.account])).rows[0].n >= 2, true);
});

test("one address is read at most so many times an hour, and the count starts again", async () => {
  const token = await createCalendarFeed(mine.student);
  await q("UPDATE calendar_feed SET hour_start=now(),hour_reads=$2 WHERE account_id=$1 AND cancelled_at IS NULL", [mine.student.account, feedLimits.readsPerHour - 1]);
  assert.equal((await get(token)).status, 200);
  const busy = await get(token);
  assert.deepEqual([busy.status, busy.headers.get("retry-after"), await busy.text()], [429, "3600", ""]);
  await q("UPDATE calendar_feed SET hour_start=now()-interval '61 minutes' WHERE account_id=$1 AND cancelled_at IS NULL", [mine.student.account]);
  assert.equal((await get(token)).status, 200);
});

test("text and long lines are written so that a calendar reads them back as they were", () => {
  assert.equal(icsText("a,b;c\\d\r\ne\u0007"), "a\\,b\\;c\\\\d\\ne ");
  const line = `SUMMARY:${"ಕನ್ನಡ ".repeat(30)}`, file = icsFile([line]);
  assert.ok(file.split("\r\n").every(part => Buffer.byteLength(part) <= 75));
  assert.equal(file.replace(/\r\n /g, "").trimEnd(), line.trimEnd());
});
