// covers: ID-004, ID-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ask } from "../lib/ask";
import { dayWriter, plusDays } from "../lib/ask/dates";
import { understand } from "../lib/ask/understand";
import { db } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { firstYear } from "./ask-people-score";
import { classroom, type Classroom } from "./aura-attendance-support";

// Two kinds of wrong answer that look right: a "yes" that rests on something near what was asked, and a date read as another year's.
const read = (today: string, words: string) => { const u = understand(words, { role: "student", today, subjects: firstYear }), d = u.choices[0]?.details ?? {}; return u.sure ? d.from ?? d.date ?? null : null; };

test("a date is the one people mean: the one just gone, else the coming one, across New Year and month ends", () => {
  for (const [today, words, day] of [
    ["2026-12-29", "is 28 dec a holiday", "2026-12-28"], ["2026-12-29", "classes on 28 dec", "2026-12-28"], ["2026-12-29", "is 28/12 a holiday", "2026-12-28"], ["2026-12-29", "classes on 28th", "2026-12-28"], ["2026-12-29", "holiday on 25 december", "2026-12-25"],
    ["2026-12-29", "classes last monday", "2026-12-28"], ["2026-12-29", "was monday a holiday", "2026-12-28"], ["2026-12-29", "is monday a holiday", "2027-01-04"], ["2026-12-29", "classes yesterday", "2026-12-28"], ["2026-12-29", "classes day before yesterday", "2026-12-27"], ["2026-12-29", "classes 2 days ago", "2026-12-27"],
    ["2026-12-29", "kal class tha kya", "2026-12-28"], ["2026-12-29", "kal class hai kya", "2026-12-30"], ["2026-12-29", "is 1 jan a holiday", "2027-01-01"], ["2026-12-29", "is 15 aug a holiday", "2027-08-15"], ["2026-12-29", "classes on 28 dec 2027", "2027-12-28"], ["2026-12-29", "classes on monday 28 dec", "2026-12-28"],
    ["2027-01-02", "is 28 dec a holiday", "2026-12-28"], ["2027-01-02", "leave on 31 dec", "2026-12-31"], ["2027-01-02", "was 31st a holiday", "2026-12-31"], ["2027-01-02", "leave on 5th", "2027-01-05"], ["2026-12-31", "classes on 1 jan", "2027-01-01"], ["2026-12-31", "is tomorrow a holiday", "2027-01-01"],
    ["2027-01-31", "classes on 30th", "2027-01-30"], ["2027-01-31", "leave on 31st", "2027-01-31"], ["2027-02-28", "classes tomorrow", "2027-03-01"], ["2027-03-01", "was 28th a holiday", "2027-02-28"], ["2027-03-01", "classes on 28 feb", "2027-02-28"], ["2028-02-28", "classes on 29 feb", "2028-02-29"],
  ] as const) assert.equal(read(today, words), day, `${words}, said on ${today}`);
  for (const words of ["classes on 2027-02-30", "is 31/11 a holiday"]) assert.equal(read("2026-12-29", words), null, `${words}: there is no such day, so none is looked up`);
  const span = (today: string, words: string) => { const { from, to } = understand(words, { role: "student", today, subjects: firstYear }).choices[0].details; return [from, to]; };
  assert.deepEqual(span("2026-12-29", "leave from 28 dec to 2 jan"), ["2026-12-28", "2027-01-02"]); assert.deepEqual(span("2026-12-29", "leave from monday to wednesday"), ["2027-01-04", "2027-01-06"]); assert.deepEqual(span("2027-01-31", "leave from 30 to 31 jan"), ["2027-01-30", "2027-01-31"]);
  assert.deepEqual(span("2026-12-29", "leave on friday 28 dec"), [undefined, undefined], "28 December was a Monday: neither is believed");
  assert.equal(understand("book seminar hall on 28 dec", { role: "student", today: "2026-12-29" }).choices[0].details.date, undefined, "nothing is booked for a day that is over");
});

test("a day of another year is always written with its year", () => {
  const { day, moment } = dayWriter("2026-12-29", "Asia/Kolkata");
  assert.deepEqual([day("2026-12-28"), day("2027-01-01"), day("2025-12-28")], ["Mon, 28 Dec", "Fri, 1 Jan 2027", "Sun, 28 Dec 2025"]);
  assert.match(moment(new Date("2026-12-31T19:00:00Z")), /^Fri, 1 Jan 2027/, "by the college's clock, not by UTC");
});

const i = f.institution, tag = randomUUID().slice(0, 6), own = ["Applied Physics", "Programming in C", "Applied Physics Lab"];
let room: Classroom, today: string, on: (n: number) => string;
const q = (sql: string, params: unknown[] = []) => room.owner.query(sql, params), text = async (words: string, who = room.student) => { const r = await ask(who, words); return r.answer?.summary ?? `(none) ${r.lead}`; };
const hours = async (id: string, by: string, reason = "Hall in use") => { await q("UPDATE class_session SET slot=tstzrange(lower(slot)+$2::interval,upper(slot)+$2::interval,'[)'),change_reason=$3,revision=revision+1 WHERE id=$1", [id, by, reason]); await q("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$3,'class.moved')", [i, room.teacher.account, id]); };
let physics: string, test1: string;
before(async () => {
  room = await classroom([{ name: own[0], present: 6, absent: 4 }, { name: own[1], present: 9, absent: 1 }, { name: own[2], present: 4, absent: 1 }], { endsIn: 60 });
  today = (await q("SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS d")).rows[0].d; const { day } = dayWriter(today, "Asia/Kolkata"); on = n => day(plusDays(today, n));
  // Tomorrow: physics at 9, C at 11 and a lab at 2. Yesterday: physics was cancelled.
  physics = await room.session(0, 1, "published", { at: 540, length: 60 }); await room.session(1, 1, "published", { at: 660, length: 60 }); await room.session(2, 1, "published", { at: 840, length: 120 }); await room.session(0, -1, "cancelled", { at: 600, length: 60 });
  const admin = (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  test1 = (await q(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,room_id,invigilator_id,kind,title,slot,state,created_by,published_at) SELECT $1,$2,$3,room_id,$4,'internal','IA-1',tstzrange(((now() AT TIME ZONE 'Asia/Kolkata')::date+9+time '10:00') AT TIME ZONE 'Asia/Kolkata',((now() AT TIME ZONE 'Asia/Kolkata')::date+9+time '11:00') AT TIME ZONE 'Asia/Kolkata','[)'),'published',$5,now() FROM class_session WHERE id=$6 RETURNING id`, [i, room.offerings[0], room.section, room.teacher.account, admin, physics])).rows[0].id;
  await q("INSERT INTO office_directory_entry (institution_id,name,location,hours,requirements,channel,contact,created_by) VALUES ($1,$2,'Main block, first floor','9 am to 4 pm','Bring your ID card','counter','Counter 1',$3)", [i, `Principal's office ${tag}`, admin]);
});
after(async () => { try { await q("DELETE FROM exam_sitting WHERE id=$1", [test1]); await q("DELETE FROM office_directory_entry WHERE institution_id=$1 AND name=$2", [i, `Principal's office ${tag}`]); await room.done(); } finally { await db.end(); } });

test("cancelled, moved and in a new room are three questions: a yes to one is never given for another", async () => {
  assert.equal(await text("is my class cancelled tomorrow"), "No. None of your classes tomorrow is cancelled.");
  await hours(physics, "7 hours");
  assert.match(await text("is my class cancelled tomorrow"), /^No\. None of your classes tomorrow is cancelled\. But one was moved: Applied Physics, /);
  assert.match(await text("is physics class cancelled tomorrow"), /^No\. Your Applied Physics class tomorrow is not cancelled\. But one was moved: /);
  assert.match(await text("is my physics class moved tomorrow"), /^Yes\. Applied Physics, .*: moved to a new time\.$/);
  assert.match(await text("is physics class moved to another room tomorrow"), /^No\. .* is not in a new room\. But one was moved/);
  assert.match(await text("is the room changed for physics tomorrow"), /^No\. .* is not in a new room\. But one was moved/); assert.match(await text("any change in classes tomorrow"), /^Yes\. Applied Physics/);
  // Moved to another day: its old day still says so.
  await hours(physics, "2 days");
  assert.match(await text("is physics class cancelled tomorrow"), new RegExp(`^No\\. .* But one was moved: Applied Physics, .*, moved to ${on(3)}`)); assert.match(await text("is my physics class moved tomorrow"), /^Yes\. Applied Physics/);
  assert.match(await text("was my class cancelled yesterday"), new RegExp(`^Yes\\. Applied Physics, ${on(-1)}, 10:00.*: cancelled\\.$`)); assert.match(await text("was my class moved yesterday"), /^No\. .* But one was cancelled: /);
  // Who is on leave is not shown, so no yes or no is given about the person.
  assert.match(await text("is c sir on leave tomorrow"), /^College OS does not show who is on leave\. Your Programming in C class tomorrow is as planned on the timetable\.$/);
});

test("an exam, a lab and a holiday that is near what was asked is said to be another one", async () => {
  assert.match(await text(`is there a semester exam on ${on(9).slice(5)}`), /^No semester exam is published for you on .* But there is an internal test: Applied Physics, /); assert.match(await text(`is there an exam on ${on(9).slice(5)}`), /^Yes\. Applied Physics, /);
  assert.equal(await text("is my physics exam cancelled"), "No. No exam of Applied Physics is cancelled."); await q("UPDATE exam_sitting SET change_reason='Hall repair',revision=revision+1 WHERE id=$1", [test1]);
  assert.match(await text("is my physics exam cancelled"), /^No\. No exam of Applied Physics is cancelled\. But Applied Physics, .*, changed: Hall repair\.$/); assert.match(await text("is my physics exam postponed"), /^Yes\. Applied Physics, .*, changed: Hall repair\.$/);
  assert.match(await text("do i have lab tomorrow"), /^1 lab tomorrow\. The first is Applied Physics Lab, /); assert.equal(await text("is c lab cancelled tomorrow"), "No Programming in C lab is on your timetable tomorrow, so nothing is cancelled.");
  assert.equal(await text("do i have physics class yesterday"), `Your Applied Physics class yesterday, ${(await text("was my class cancelled yesterday")).match(/\d+:\d+.[AP]M/i)![0]}, was cancelled.`);
  const free = await text("do i have any free hour tomorrow"); assert.match(free, /^Yes\. Free between your classes tomorrow: 12:00.* to 2:00/);
  const day = plusDays(today, 1), id = randomUUID(); await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) SELECT $1,$2,'Fictional Day','holiday',$3,$3,created_by FROM office_directory_entry WHERE institution_id=$1 AND name=$4", [i, id, day, `Principal's office ${tag}`]);
  try { assert.equal(await text("is tomorrow a holiday"), `Yes. ${on(1)} is a holiday: Fictional Day.`); assert.equal(await text("is there college tomorrow"), `No. ${on(1)} is a holiday: Fictional Day.`, "the same fact, the other way round"); } finally { await q("DELETE FROM calendar_entry WHERE id=$1", [id]); }
});

test("roles, offices and how-to: only what the college has entered, and steps instead of a list of pages", async () => {
  assert.match(await text("where is principal office"), new RegExp(`^Principal's office ${tag}: Main block, first floor\\. Open: 9 am to 4 pm\\.$`)); assert.match(await text("principal cabin kahan hai"), /Main block/);
  assert.match(await text("where is the accounts office"), /^No office for “accounts” is in the college's list of offices\.$/); assert.match(await text("hall ticket kaha milega"), /^Hall tickets are not kept in College OS\./);
  const how = await ask(room.student, "assignment submit kaise kare"); assert.deepEqual([how.answer!.title, how.answer!.source, how.answer!.link.label], ["Send an assignment", "Help", "Open Assignments"]); assert.ok(how.answer!.items.length >= 2);
  assert.equal((await ask(room.student, "how to publish ia marks")).answer?.title === "Enter and publish internal marks", false, "a teacher's steps are not a student's"); assert.equal((await ask(room.teacher, "how to publish ia marks")).answer!.title, "Enter and publish internal marks");
  assert.equal(await text("is my bonafide ready"), "You have not sent the office a request for a bonafide certificate yet."); assert.match(await text("my attendance is low will i get detained"), /^Not yet by attendance in Applied Physics \(60\.0%\)/);
  assert.equal(await text("is my physics attendance above 85"), "No. Applied Physics is at 60.0%."); assert.equal(await text("is my attendance above 75"), "2 of 3 subjects are at or above 75%. All together you are at 76.0%.");
  assert.match(await text("which subject attendance is below 85"), /^2 subjects below 85%: Applied Physics 60\.0%, Applied Physics Lab 80\.0%\.$/); assert.match(await text("how many more classes i shud attend to get 85"), /85%/);
});
