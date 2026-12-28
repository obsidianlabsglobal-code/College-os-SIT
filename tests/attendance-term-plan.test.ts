// covers: SA-008, SA-016, SA-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { meetsMinimum, termPlan } from "../lib/attendance-math";
import { attendanceMinimum, studentAttendancePlans, termAdvice } from "../lib/attendance-insights";
import { missWords } from "../lib/home-prompts";
import { assess, ownEligibility } from "../lib/see-eligibility";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// The student's term plan and SEE eligibility read one rule (lib/attendance-math.ts meetsMinimum, the scheme's exam rule) and one count
// (present over recorded minus excused absences). The classes left come from the published timetable, never from a typed guess.

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const scheme = randomUUID(), term = randomUUID(), course = randomUUID(), offering = randomUUID(), room = randomUUID(), holiday = randomUUID();
const sessions: string[] = [];
const me = (alias: string) => as.get(alias)!;
const rule = { cie_max_marks: 50, cie_min_percent: 40, attendance_min_percent: 70, condonation_floor_percent: 60 };
const plan = async (alias = "student") => (await studentAttendancePlans(me(alias))).find(p => p.offering_id === offering)!;
const see = async (alias = "student") => (await ownEligibility(me(alias))).find(c => c.offering_id === offering)!;
const setRule = (values: typeof rule, revision: number) => owner.query(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,
  attendance_min_percent,condonation_floor_percent,confirmed,source,set_by) VALUES ($1,$2,$3,$4,$5,$6,$7,true,'Fictional circular',$8)`,
[f.institution, scheme, revision, values.cie_max_marks, values.cie_min_percent, values.attendance_min_percent, values.condonation_floor_percent, me("admin").account]);

/** A class `day` college-local days from today at 10:00 local, in `state`. */
async function session(day: number, state: "draft" | "published" | "cancelled" | "conducted") {
  const id = randomUUID();
  sessions.push(id);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,$2,$3,$4,$5,$6,tstzrange(((d.today+$7::int)+time '10:00'+make_interval(mins=>$8)) AT TIME ZONE i.timezone,
      ((d.today+$7::int)+time '10:05'+make_interval(mins=>$8)) AT TIME ZONE i.timezone,'[)'),$9,$10,CASE WHEN $9<>'draft' THEN now() END
    FROM institution i CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE i.timezone)::date AS today) d WHERE i.id=$1`,
  [f.institution, id, offering, f.section, me("faculty").account, room, day, sessions.length * 7, state, me("admin").account]);
  return id;
}
async function held(day: number, status: "present" | "absent") {
  const id = await session(day, "conducted");
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, id, me("faculty").account]);
  await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [f.institution, id, me("student").account, status]);
}
const localDay = async (offset: number) => (await owner.query<{ d: string }>(
  "SELECT to_char((now() AT TIME ZONE i.timezone)::date+$2::int,'YYYY-MM-DD') AS d FROM institution i WHERE i.id=$1", [f.institution, offset])).rows[0].d;

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [user] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: user.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,'Fictional Term Plan Scheme')", [f.institution, scheme]);
  await owner.query("INSERT INTO academic_term (institution_id,id,scheme_id,name,ends_on) VALUES ($1,$2,$3,'Fictional Plan Term',$4::date)", [f.institution, term, scheme, await localDay(20)]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,'Fictional Network Analysis')", [f.institution, course, f.department]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, offering, course, f.section, term]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'student'),($1,$2,$5,'faculty')",
    [f.institution, offering, me("student").account, me("outsider").account, me("faculty").account]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Plan room ${room.slice(0, 6)}`]);
  // Held: 10 classes, 7 present, 3 absent (one absence later excused). Left: 6 published classes up to the term end on day 20.
  for (let d = 1; d <= 10; d++) await held(-d, d <= 3 ? "absent" : "present");
  for (const d of [2, 5, 9, 12, 16, 19]) await session(d, "published");
  // A cancelled class (cancelling always records a reason) is not a class left.
  await owner.query("UPDATE class_session SET change_reason='Fictional teacher unwell' WHERE institution_id=$1 AND id=$2", [f.institution, await session(7, "cancelled")]);
  await session(14, "published"); // on a holiday: not a class left
  await session(25, "published"); // after the term end: not a class left
  await owner.query(`INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) VALUES ($1,$2,'Fictional plan holiday','holiday',$3::date,$3::date,$4)`,
    [f.institution, holiday, await localDay(14), me("admin").account]);
  await setRule(rule, 1);
});

after(async () => {
  try {
    const i = f.institution;
    await owner.query("DELETE FROM calendar_entry WHERE institution_id=$1 AND id=$2", [i, holiday]);
    await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND reason='Fictional plan exception'", [i]);
    await owner.query("DELETE FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2", [i, scheme]);
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [i, sessions]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [i, sessions]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, sessions]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, offering]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
    await owner.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [i, course]);
    await owner.query("DELETE FROM academic_term WHERE institution_id=$1 AND id=$2", [i, term]);
    await owner.query("DELETE FROM academic_scheme WHERE institution_id=$1 AND id=$2", [i, scheme]);
  } finally { await owner.end(); await db.end(); }
});

test("term plan arithmetic: exactly at the minimum, impossible, zero held, nothing left", () => {
  assert.deepEqual(termPlan(7, 10, 0, 70), { attend: 0, miss: 0, best: 70 }); // exactly 70% with nothing left is enough
  assert.deepEqual(termPlan(69, 100, 0, 70), { attend: null, miss: 0, best: 69 });
  assert.deepEqual(termPlan(7, 10, 10, 70), { attend: 7, miss: 3, best: 85 }); // 14 of 20 is exactly 70%
  assert.deepEqual(termPlan(0, 10, 5, 70), { attend: null, miss: 0, best: 33.3 });
  assert.deepEqual(termPlan(0, 0, 6, 70), { attend: 5, miss: 1, best: 100 }); // 4.2 rounds up to 5 classes
  assert.deepEqual(termPlan(0, 0, 0, 70), { attend: null, miss: 0, best: null });
  for (let present = 0; present <= 20; present++) for (let counted = present; counted <= 20; counted++) for (let left = 0; left <= 12; left++) for (const min of [60, 75, 85, 100]) {
    const p = termPlan(present, counted, left, min);
    if (p.attend === null) { assert.ok(!meetsMinimum(present + left, counted + left, min)); continue; }
    assert.ok(counted + left === 0 || meetsMinimum(present + p.attend, counted + left, min), "attending that many reaches the minimum");
    if (p.attend > 0) assert.ok(!meetsMinimum(present + p.attend - 1, counted + left, min), "one fewer does not");
    assert.equal(p.miss, left - p.attend);
  }
  assert.throws(() => termPlan(5, 4, 0, 70), RangeError);
  assert.throws(() => termPlan(1, 4, -1, 70), RangeError);
});

test("plain answers for every case", () => {
  assert.equal(termAdvice(7, 9, 6, 70, 60), "Attend at least 4 of the next 6 classes to reach 70%. You are safe even if you miss 2.");
  assert.equal(termAdvice(9, 9, 3, 70, 60), "You stay at 70% or above even if you miss all 3 classes left.");
  assert.equal(termAdvice(7, 10, 0, 70, 60), "No more classes are scheduled this term. You finish at or above 70%.");
  assert.equal(termAdvice(5, 10, 2, 70, 60), "Even attending all 2 classes left gets you only 58.3%. That is below the 60% the college can condone. Talk to your teacher or mentor now.");
  assert.equal(termAdvice(6, 10, 2, 70, 60), "Even attending all 2 classes left gets you only 66.7%. Talk to your teacher about condonation.");
  // No exam rule, so no condonation floor (the college minimum is used): never suggest the minimum itself can be condoned.
  assert.equal(termAdvice(5, 10, 2, 70, null), "Even attending all 2 classes left gets you only 58.3%. That is below the 70% minimum. Talk to your teacher or mentor now.");
  assert.equal(termAdvice(5, 10, 0, 70, null), "No more classes are scheduled this term, so you finish at 50%. That is below the 70% minimum. Talk to your teacher or mentor now.");
  for (const floor of [null, 60]) assert.doesNotMatch(termAdvice(6, 10, 2, 70, floor) + termAdvice(5, 10, 2, 70, floor), /the 70% the college can condone/);
  assert.match(termAdvice(7, 9, null, 70, 60), /^The rest of this term's timetable isn't published yet, so the classes left can't be counted\. Right now you are at or above 70%\.$/);
  assert.match(termAdvice(0, 0, null, 70, 60), /No classes are counted yet\.$/);
  assert.match(termAdvice(7, 9, 6, null, null), /hasn't set the attendance rule/);
});

test("a figure just under the minimum is never shown as the minimum; without a published timetable the answer counts classes in a row from now, and says so", () => {
  assert.equal(termAdvice(160, 189, 4, 85, 75), "Even attending all 4 classes left gets you only 84.9%. Talk to your teacher about condonation.");
  assert.equal(termAdvice(6, 10, null, 75, 65), "The rest of this term's timetable isn't published yet, so this counts classes in a row from now: attend the next 6 classes to reach 75%.");
  assert.equal(termAdvice(2, 3, null, 75, null), "The rest of this term's timetable isn't published yet, so this counts classes in a row from now: attend the next class to reach 75%.");
  assert.equal(termAdvice(9, 10, null, 100, 90), "You have missed a class, so 100% can't be reached any more. Talk to your teacher about condonation.");
  assert.equal(termAdvice(9, 10, null, 100, null), "You have missed a class, so 100% can't be reached any more. Talk to your teacher or mentor now.");
});

test("classes left come from the published timetable: cancelled, holiday, draft and post-term classes are not counted", async () => {
  const p = await plan();
  assert.deepEqual([p.present, p.counted, p.excused, p.minimum, p.remaining], [7, 10, 0, 70, 6]);
  assert.equal(p.advice, "Attend at least 5 of the next 6 classes to reach 70%. You are safe even if you miss 1."); // 12 of 16 = 75%; 11 of 16 = 68.75%
  assert.equal((await plan("outsider")).advice, "Attend at least 5 of the next 6 classes to reach 70%. You are safe even if you miss 1.", "zero held: 5 of 6 (4.2 rounded up)");
  assert.deepEqual([(await plan("outsider")).counted, (await plan("outsider")).remaining], [0, 6]);

  // A class inside an approved leave is still left, but no absence there counts; a class that is over and not marked is in no figure.
  await owner.query(`INSERT INTO attendance_exception (institution_id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at) VALUES
    ($1,$2,$3::date,$4::date,'medical','Fictional plan exception','approved',$5,now())`, [f.institution, me("student").account, await localDay(4), await localDay(9), me("admin").account]);
  const over = await session(-4, "published"), leave = await plan();
  assert.deepEqual([leave.remaining, leave.excused_ahead, leave.unmarked, leave.present, leave.counted], [6, 2, 1, 7, 10]);
  assert.deepEqual([(await plan("outsider")).excused_ahead, (await plan("outsider")).unmarked], [0, 1], "another student's leave is not theirs");
  // 9 of 10 now: with all six counted 4 could be missed, with the leave's two left out 3 (10 of 14 is 71.4%, 9 of 14 is 64.3%).
  assert.equal(missWords({ ...leave, present: 9, counted: 10 }, { live: false })!.text, "You can miss 3 more this term if you attend the rest. 1 class is not marked yet");
  await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND reason='Fictional plan exception'", [f.institution]);
  await owner.query("UPDATE class_session SET state='cancelled',change_reason='Fictional teacher unwell' WHERE institution_id=$1 AND id=$2", [f.institution, over]);

  // A class still in draft before the term end means the rest of the timetable is not published: no number is shown.
  const draft = await session(18, "draft");
  const unpublished = await plan();
  assert.equal(unpublished.remaining, null);
  assert.match(unpublished.advice, /^The rest of this term's timetable isn't published yet/);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, draft]);
  // The published timetable must reach the term's last week; with a later term end it does not.
  await owner.query("UPDATE academic_term SET ends_on=$3::date WHERE institution_id=$1 AND id=$2", [f.institution, term, await localDay(40)]);
  assert.equal((await plan()).remaining, null);
  await owner.query("UPDATE academic_term SET ends_on=NULL WHERE institution_id=$1 AND id=$2", [f.institution, term]);
  assert.equal((await plan()).remaining, null, "no term end: nothing to count to");
  await owner.query("UPDATE academic_term SET ends_on=$3::date WHERE institution_id=$1 AND id=$2", [f.institution, term, await localDay(20)]);
  assert.equal((await plan()).remaining, 6);
  assert.deepEqual(await studentAttendancePlans(me("faculty")), [], "students only");
});

/** A published class starting at `at` (an SQL timestamptz expression over now() and i.timezone), five minutes long. */
async function publishedAt(at: string) {
  const id = randomUUID();
  sessions.push(id);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,$2,$2,$3,$4,$5,$6,tstzrange(x.at,x.at+interval '5 minutes','[)'),'published',$7,now()
    FROM institution i CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE i.timezone)::date AS today,now() AS now) d
    CROSS JOIN LATERAL (SELECT ${at} AS at) x WHERE i.id=$1`,
  [f.institution, id, offering, f.section, me("faculty").account, room, me("admin").account]);
  return id;
}

test("classes left start from now: a class earlier today is not left, a class later today is, and dates are college-local", async () => {
  assert.equal((await plan()).remaining, 6);
  const midnight = "(d.today::timestamp AT TIME ZONE i.timezone)", nextMidnight = "((d.today+1)::timestamp AT TIME ZONE i.timezone)";
  // Earlier today (already started, not marked yet) and later today, both on the college-local date today.
  const earlier = await publishedAt(`d.now-least(interval '40 minutes',(d.now-${midnight})/2)`);
  assert.equal((await plan()).remaining, 6, "a class that already started today is not a class left");
  const later = await publishedAt(`d.now+least(interval '40 minutes',(${nextMidnight}-d.now)/2)`);
  assert.equal((await plan()).remaining, 7, "a class later today is a class left");
  // Just after local midnight the day after the term end (day 21 at 01:00 IST is still day 20 in UTC): not a class left.
  const { rows: [{ tz }] } = await owner.query<{ tz: string }>("SELECT timezone AS tz FROM institution WHERE id=$1", [f.institution]);
  assert.equal(tz, "Asia/Kolkata");
  const pastEnd = await publishedAt("((d.today+21)+time '01:00') AT TIME ZONE i.timezone");
  const { rows: [{ utc }] } = await owner.query<{ utc: string }>(
    "SELECT to_char(lower(slot) AT TIME ZONE 'UTC','YYYY-MM-DD') AS utc FROM class_session WHERE institution_id=$1 AND id=$2", [f.institution, pastEnd]);
  assert.equal(utc, await localDay(20), "the UTC date is the term end");
  assert.equal((await plan()).remaining, 7, "local date after the term end: not counted");
  // Just after local midnight on the term end day (day 20 at 01:00 IST is day 19 in UTC): counted.
  const onEnd = await publishedAt("((d.today+20)+time '01:00') AT TIME ZONE i.timezone");
  assert.equal((await plan()).remaining, 8, "local date on the term end: counted");
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, [earlier, later, pastEnd, onEnd]]);
  assert.equal((await plan()).remaining, 6);
});

test("excused absences and the minimum come from the exam rule, and the plan agrees with SEE eligibility", async () => {
  // An approved exception for one absence: SEE counts 7 of 9, and so does the plan.
  await owner.query(`INSERT INTO attendance_exception (institution_id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3::date,$3::date,'medical','Fictional plan exception','approved',$4,now(),'Fictional')`, [f.institution, me("student").account,
    (await owner.query<{ d: string }>("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date - 1,'YYYY-MM-DD') AS d")).rows[0].d, me("hod").account]);
  const course = await see(), row = course.rows[0], p = await plan();
  assert.deepEqual([row.present, row.counted, row.excused], [7, 9, 1]);
  assert.deepEqual([p.present, p.counted, p.excused, p.minimum], [row.present, row.counted, row.excused, course.rule!.attendance_min_percent]);
  assert.equal(p.advice, "Attend at least 4 of the next 6 classes to reach 70%. You are safe even if you miss 2.");
  // Agreement: following the plan exactly makes SEE eligible; one class fewer does not.
  const t = termPlan(p.present, p.counted, p.remaining!, p.minimum!);
  assert.equal(assess(100, p.present + t.attend!, p.counted + p.remaining!, course.rule!, null).status, "eligible");
  assert.notEqual(assess(100, p.present + t.attend! - 1, p.counted + p.remaining!, course.rule!, null).status, "eligible");
  // Today, both say the same thing about the counted classes (7 of 9 is 77.8%, at or above 70%; internal marks aside).
  assert.equal(row.attendance_percent, 77.8);
  assert.equal(assess(100, row.present, row.counted, course.rule!, null).status, "eligible");
  assert.ok(meetsMinimum(p.present, p.counted, p.minimum!));

  // The minimum is the college's saved value, not a constant: a new revision of the rule moves the plan with SEE.
  await setRule({ ...rule, attendance_min_percent: 90, condonation_floor_percent: 80 }, 2);
  const stricter = await plan(), seeStricter = await see();
  assert.equal(stricter.minimum, 90);
  assert.equal(seeStricter.rule!.attendance_min_percent, 90);
  assert.equal(stricter.advice, "Even attending all 6 classes left gets you only 86.7%. Talk to your teacher about condonation.");
  assert.equal(assess(100, seeStricter.rows[0].present, seeStricter.rows[0].counted, seeStricter.rule!, null).status, "not_eligible");
  assert.ok(!meetsMinimum(stricter.present, stricter.counted, 90));
  // No exam rule for the scheme: the college's own saved minimum, or no number at all, never a built-in figure.
  await owner.query("DELETE FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2", [f.institution, scheme]);
  const college = await attendanceMinimum(me("student")), fallback = await plan();
  assert.equal(fallback.minimum, college.builtIn ? null : college.percent);
  if (college.builtIn) assert.match(fallback.advice, /hasn't set the attendance rule/);
  await setRule(rule, 1);
  await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND reason='Fictional plan exception'", [f.institution]);
});
