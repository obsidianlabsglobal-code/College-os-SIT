// covers: SA-001, SA-008, SA-011, SA-015, SA-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { attendanceSummary, changedClasses, nextClass, nextClasses, upcomingRoomChanges } from "../lib/academic-day";
import { academicSnapshot, studentFollowUps } from "../lib/academic-snapshot";
import { studentAssignmentSummaries } from "../lib/assignments";
import { studentAttendancePlans, studentInsights } from "../lib/attendance-insights";
import { attendancePercentage, meetsMinimum, termPlan } from "../lib/attendance-math";
import { db } from "../lib/db";
import { exams } from "../lib/exams";
import { internalScore, ownMarks } from "../lib/internal-marks";
import { learningGoals, myLearning } from "../lib/learning";
import type { Scope } from "../lib/scope";
import { ownEligibility } from "../lib/see-eligibility";
import { groupByDue } from "../lib/todo";
import { myResults } from "../lib/vtu-results";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// My academics against PostgreSQL: every figure equals the function behind the page that owns it, only the signed-in student's own rows
// appear, a student with nothing recorded gets words and no figures, and the number of queries does not grow with the subjects.

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), me = (alias: string) => as.get(alias)!;
const i = f.institution, tz = "Asia/Kolkata";
const scheme = randomUUID(), term = randomUUID(), section = randomUUID(), room = randomUUID(), other = randomUUID();
const course: string[] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()], offering: string[] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const names = ["Fictional Signals", "Fictional Networks", "Fictional Maths", "Fictional Logic"];
const people = { fresh: `snapshot-fresh-${randomUUID().slice(0, 8)}`, mate: `snapshot-mate-${randomUUID().slice(0, 8)}` };
const tracked: Record<"session" | "assignment" | "submission" | "exam" | "assessment", string[]> = { session: [], assignment: [], submission: [], exam: [], assessment: [] };
let minutes = 0;

/** A five-minute class of subject `o`, `day` college days from today at 08:00 plus a fresh offset, so none overlap. */
async function session(o: number, day: number, state: "published" | "cancelled" | "conducted", more: { reason?: string; series?: string; daysAgo?: number; action?: string } = {}) {
  const id = randomUUID();
  tracked.session.push(id);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,change_reason,revision)
    SELECT $1,$2,$3,$4,$5,$6,$7,tstzrange(x.at,x.at+interval '5 minutes','[)'),$8,$9,now(),$10,1
    FROM (SELECT ((now() AT TIME ZONE '${tz}')::date+$11::int+time '08:00'+make_interval(mins=>$12)) AT TIME ZONE '${tz}' AS at) x`,
  [i, id, more.series ?? id, offering[o], section, me("faculty").account, room, state, me("admin").account, more.reason ?? null, day, (minutes += 6)]);
  if (more.action) await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,revision,occurred_at) VALUES ($1,$2,$3,$4,1,now()-make_interval(days=>$5))",
    [i, me("admin").account, id, more.action, more.daysAgo ?? 0]);
  return id;
}
async function held(o: number, day: number, marks: Record<string, "present" | "absent">) {
  const id = await session(o, day, "conducted");
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, id, me("faculty").account]);
  for (const [student, status] of Object.entries(marks)) await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [i, id, student, status]);
}
async function work(o: number, title: string, due: string) {
  const id = randomUUID();
  tracked.assignment.push(id);
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at) VALUES ($1,$2,$3,$4,'Fictional',now()+$5::interval,10,now()-interval '60 days')`,
    [i, id, offering[o], title, due]);
  return id;
}
async function submitted(assignment: string, student: string, returned?: string) {
  const id = randomUUID();
  tracked.submission.push(id);
  await owner.query("INSERT INTO submission (institution_id,id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,$4,'Fictional',now()-interval '30 days',gen_random_uuid())", [i, id, assignment, student]);
  if (returned) await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,7,'Fictional',now()-$3::interval)", [i, id, returned]);
}
const snapshot = async (who: Scope) => (await academicSnapshot(who, tz))!;
const mine = (alias = "student") => ({ ...me(alias) });
const local = (all: Awaited<ReturnType<typeof snapshot>>) => all.subjects.filter(s => offering.includes(s.id));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [user] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: user.id, role, institution: alias === "tenant" ? f.otherInstitution : i });
  }
  for (const [alias, id] of Object.entries(people)) {
    await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)`, [id, `Fictional ${alias}`, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, id]);
    as.set(alias, { account: id, role: "student", institution: i });
  }
  const asha = me("student").account, mate = people.mate;
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,'Fictional Snapshot Scheme')", [i, scheme]);
  await owner.query(`INSERT INTO academic_term (institution_id,id,scheme_id,name,ends_on) VALUES ($1,$2,$3,'Fictional Snapshot Term',(now() AT TIME ZONE '${tz}')::date+10)`, [i, term, scheme]);
  await owner.query(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,source,set_by)
    VALUES ($1,$2,1,50,40,75,65,true,'Fictional circular',$3)`, [i, scheme, me("admin").account]);
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `Snapshot ${section.slice(0, 6)}`]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$4,'room','Fictional campus'),($1,$3,$5,'room','Fictional campus')", [i, room, other, `Snapshot ${room.slice(0, 6)}`, `Snapshot ${other.slice(0, 6)}`]);
  for (let o = 0; o < 4; o++) {
    await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, course[o], f.department, names[o]]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering[o], course[o], section, term]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,a,'student' FROM unnest($3::text[]) a", [i, offering[o], o < 3 ? [asha, mate] : [mate]]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, offering[o], me("faculty").account]);
  }
  // Signals: 5 of 10, one absence excused (5 of 9). Networks: 9 of 10. Maths: nothing held. The classmate is always absent.
  for (let d = 1; d <= 10; d++) { await held(0, -d, { [asha]: d <= 5 ? "absent" : "present", [mate]: "absent" }); await held(1, -d, { [asha]: d === 1 ? "absent" : "present", [mate]: "absent" }); }
  await owner.query(`INSERT INTO attendance_exception (institution_id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at,decision_reason)
    SELECT $1,$2,d,d,'medical','Fictional snapshot exception','approved',$3,now(),'Fictional' FROM (SELECT (now() AT TIME ZONE '${tz}')::date-5 AS d) x`, [i, asha, me("hod").account]);
  for (const d of [2, 3, 5, 7, 9]) for (const o of [0, 1]) await session(o, d, "published");
  await work(0, "Snapshot due soon", "2 days"); await work(0, "Snapshot long overdue", "-50 days"); await work(1, "Snapshot later", "20 days");
  await submitted(await work(1, "Snapshot returned", "-20 days"), asha, "1 day");
  await submitted(await work(1, "Snapshot returned long ago", "-20 days"), asha, "40 days");
  await submitted(await work(3, "Snapshot classmate only", "-20 days"), mate, "1 day");
  for (const [o, title, days] of [[1, "IA-2", 4], [0, "IA-3", 40]] as const) {
    const id = randomUUID();
    tracked.exam.push(id);
    await owner.query(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
      VALUES ($1,$2,$3,$4,'internal',$5,tstzrange(now()+make_interval(days=>$6),now()+make_interval(days=>$6,hours=>1),'[)'),$7,$8,'published',$9,now())`,
    [i, id, offering[o], section, title, days, other, me("faculty").account, me("admin").account]);
  }
  for (const [name, max, marks, published] of [["IA-1", 30, 24, true], ["Quiz", 10, 7.5, true], ["Draft test", 20, 2, false]] as const) {
    const id = randomUUID();
    tracked.assessment.push(id);
    await owner.query("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $7 THEN $6 END,CASE WHEN $7 THEN now() END)",
      [i, id, offering[1], name, max, me("faculty").account, published]);
    await owner.query("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,absent,recorded_by) VALUES ($1,$2,$3,1,$5,false,$6),($1,$2,$4,1,1,false,$6)", [i, id, asha, mate, marks, me("faculty").account]);
  }
  await owner.query("INSERT INTO student_result_entry (institution_id,student_id,semester,course_code,credits,internal_marks,external_marks) VALUES ($1,$2,7,'ZSNAP1',4,42,38),($1,$3,7,'ZSNAP1',4,20,18)", [i, asha, mate]);
  await owner.query("INSERT INTO learning_goal (institution_id,student_id,title) VALUES ($1,$2,'Snapshot goal'),($1,$3,'Snapshot classmate goal')", [i, asha, mate]);
});

after(async () => {
  try {
    const gone = async (sql: string, ...args: unknown[]) => { await owner.query(sql, [i, ...args]); };
    const all = Object.values(people);
    await gone("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", tracked.assignment);
    await gone("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [...tracked.session, ...tracked.assignment]);
    await gone("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [...tracked.session, ...tracked.assignment]);
    await gone("DELETE FROM student_record_entry WHERE institution_id=$1 AND title LIKE 'Snapshot %'");
    await gone("DELETE FROM case_record WHERE institution_id=$1 AND title LIKE 'Snapshot %'");
    await gone("DELETE FROM learning_goal WHERE institution_id=$1 AND title LIKE 'Snapshot %'");
    await gone("DELETE FROM student_result_entry WHERE institution_id=$1 AND course_code='ZSNAP1'");
    await gone("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id=ANY($2::uuid[])", tracked.assessment);
    await gone("DELETE FROM internal_assessment WHERE institution_id=$1 AND id=ANY($2::uuid[])", tracked.assessment);
    await gone("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=ANY($2::uuid[])", tracked.exam);
    await gone("DELETE FROM grade WHERE institution_id=$1 AND submission_id=ANY($2::uuid[])", tracked.submission);
    await gone("DELETE FROM submission WHERE institution_id=$1 AND id=ANY($2::uuid[])", tracked.submission);
    await gone("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", tracked.assignment);
    await gone("DELETE FROM attendance_exception WHERE institution_id=$1 AND reason='Fictional snapshot exception'");
    for (const table of ["class_attendance_mark", "class_attendance_revision", "class_room_change"]) await gone(`DELETE FROM ${table} WHERE institution_id=$1 AND session_id=ANY($2::uuid[])`, tracked.session);
    await gone("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", tracked.session);
    await gone("DELETE FROM lab_batch_member WHERE institution_id=$1 AND section_id=$2", section);
    await gone("DELETE FROM lab_batch WHERE institution_id=$1 AND section_id=$2", section);
    await gone("DELETE FROM roster WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", offering);
    await gone("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2::uuid[])", offering);
    await gone("DELETE FROM course WHERE institution_id=$1 AND id=ANY($2::uuid[])", course);
    await gone("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [room, other]);
    await gone("DELETE FROM section WHERE institution_id=$1 AND id=$2", section);
    await gone("DELETE FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2", scheme);
    await gone("DELETE FROM academic_term WHERE institution_id=$1 AND id=$2", term);
    await gone("DELETE FROM academic_scheme WHERE institution_id=$1 AND id=$2", scheme);
    await gone("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", all);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [all]);
  } finally { await owner.end(); await db.end(); }
});

test("every figure is the one the owning page shows", async () => {
  const who = mine(), data = await snapshot(who), now = new Date();
  const [plans, eligibility, marks, work, sittings, next, recorded, insights, results, goals, learning] = await Promise.all([studentAttendancePlans(who), ownEligibility(who), ownMarks(who),
    studentAssignmentSummaries(who), exams(who), nextClasses(who), attendanceSummary(who), studentInsights(who), myResults(who), learningGoals(who), myLearning(who)]);
  assert.ok(data.subjects.length >= 3);
  for (const s of data.subjects) {
    const plan = plans.find(p => p.offering_id === s.id)!, seat = eligibility.find(c => c.offering_id === s.id)!.rows[0];
    assert.deepEqual(s.plan, plan, `${s.course}: the plan on My attendance`);
    assert.deepEqual([s.plan!.present, s.plan!.counted, s.plan!.excused, s.plan!.status], [seat.present, seat.counted, seat.excused, seat.status], `${s.course}: counted as the exam rule counts`);
    assert.equal(s.percent, attendancePercentage(plan.present, plan.counted));
    if (s.stand === "below" || s.stand === "edge" || s.stand === "ok") assert.equal(s.stand !== "below", meetsMinimum(seat.present, seat.counted, plan.minimum!));
    const published = marks.find(m => m.offering_id === s.id)?.items ?? [];
    assert.deepEqual(s.marks, { published: published.length, score: internalScore(published.filter(x => x.entered)) }, `${s.course}: as on Internal marks`);
    const due = groupByDue(work.filter(a => a.offering_id === s.id), now);
    assert.deepEqual([s.work.open, s.work.overdue], [due.week.length + due.later.length, due.overdue.length], `${s.course}: as on To-do`);
    assert.equal(s.exam?.id, sittings.find(e => e.offering_id === s.id && e.state === "published" && e.finish > now)?.id);
    assert.equal(s.nextClass?.id, next.find(n => n.offering_id === s.id)?.id);
    const target = recorded.find(r => r.offering_id === s.id);
    assert.deepEqual(s.target, target?.source && target.source !== "College attendance minimum" ? { percent: target.target, source: target.source } : null);
  }
  const due = groupByDue(work, now);
  assert.deepEqual([data.summary.open, data.summary.overdue], [due.week.length + due.later.length, due.overdue.length]);
  assert.equal((await nextClass(who))?.id, next[0]?.id, "the first of the next classes is the next class on Today");
  // The two attendance panels on Today read the same marks.
  const sum = (rows: { present: number; recorded: number }[]) => rows.reduce((t, r) => [t[0] + r.present, t[1] + r.recorded], [0, 0]);
  assert.deepEqual(sum(insights!.subjects), sum(recorded));
  assert.deepEqual(data.results, results);
  assert.deepEqual(data.goals, goals.filter(g => !g.done_at));
  assert.deepEqual(goals, learning!.goals);
});

test("the seeded subjects read as expected: the excused absence, the plan, marks, work, the exam and the plain answer", async () => {
  const data = await snapshot(mine()), [maths, networks, signals] = local(data);
  assert.deepEqual([maths.course, networks.course, signals.course], ["Fictional Maths", "Fictional Networks", "Fictional Signals"]);
  assert.deepEqual([signals.plan!.present, signals.plan!.counted, signals.plan!.excused, signals.plan!.remaining, signals.stand], [5, 9, 1, 5, "below"]);
  assert.equal(termPlan(5, 9, 5, 75).attend, null); // 10 of 14 is 71.4%
  assert.equal(signals.plan!.advice, "Even attending all 5 classes left gets you only 71.4%. Talk to your teacher about condonation.");
  assert.deepEqual([networks.percent, networks.stand, networks.marks.score.scored, networks.marks.score.max, networks.marks.published], ["90.0", "ok", 31.5, 40, 2], "the draft test is not counted");
  assert.deepEqual([signals.work.open, signals.work.overdue, signals.work.next?.title], [1, 1, "Snapshot due soon"]);
  assert.equal(networks.exam?.title, "IA-2");
  // Nothing held, marked, posted for the student or scheduled: no figure at all, not a zero.
  assert.deepEqual([maths.percent, maths.stand, maths.marks.published, maths.marks.score.percent, maths.exam, maths.nextClass, maths.plan!.counted, maths.work.posted], [null, "none", 0, null, null, null, 0, 0]);
  const item = (what: string) => data.actions.find(a => a.what === what);
  assert.match(item("Snapshot long overdue")!.why, /Submissions are closed, so ask your teacher$/);
  assert.equal(item("Snapshot due soon")!.band, "soon");
  assert.equal(item("Snapshot later"), undefined, "work due in 20 days does not need the student yet");
  assert.equal(item("Fictional Signals attendance")!.band, "attendance");
  assert.equal(item("Fictional Networks exam: IA-2")!.band, "soon");
  assert.equal(item("Fictional Signals exam: IA-3"), undefined);
  assert.deepEqual([item("Snapshot returned")!.band, item("Snapshot returned long ago")], ["feedback", undefined]);
  assert.equal(new Set(data.actions.map(a => a.key)).size, data.actions.length);
  assert.deepEqual((await snapshot(mine())).actions.map(a => a.key), data.actions.map(a => a.key), "reading again gives the same order");
});

test("only the student's own rows: not a classmate's, not another college's, and nothing for other roles or an ended membership", async () => {
  const own = JSON.stringify(await snapshot(mine()));
  assert.doesNotMatch(own, /classmate|Fictional Logic/);
  assert.equal((await snapshot(mine("mate"))).subjects.length, 4);
  const mate = await snapshot(mine("mate"));
  assert.equal(mate.subjects.find(s => s.id === offering[0])!.percent, "0.0", "the classmate's recorded absences are the classmate's");
  assert.equal(mate.goals.map(g => g.title).join(), "Snapshot classmate goal");
  assert.notEqual(mate.results!.overall!.cgpa, (await snapshot(mine())).results!.overall!.cgpa);
  // Another college's student, this student's account in the other college, and the other college's account in this one.
  for (const who of [mine("tenant"), { ...mine(), institution: f.otherInstitution }, { ...mine("tenant"), institution: i }]) {
    const foreign = JSON.stringify(await academicSnapshot(who, tz));
    assert.doesNotMatch(foreign, /Snapshot|Fictional (Signals|Networks|Maths|Logic)/);
  }
  for (const alias of ["faculty", "hod", "admin", "principal"]) {
    assert.equal(await academicSnapshot(me(alias), tz), null);
    assert.deepEqual([await changedClasses(me(alias)), await nextClasses(me(alias)), await studentFollowUps(me(alias))], [[], [], []]);
  }
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, people.mate]);
  try {
    const ended = await snapshot(mine("mate"));
    assert.deepEqual([ended.subjects, ended.actions, ended.results], [[], [], null]);
  } finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [i, people.mate]); }
});

test("a student with no records gets no subjects, no items and no figures", async () => {
  const data = await snapshot(mine("fresh"));
  assert.deepEqual([data.subjects, data.actions, data.goals], [[], [], []]);
  assert.deepEqual(data.summary, { below: 0, counted: 0, open: 0, overdue: 0, exam: null });
  assert.deepEqual([data.results!.semesters, data.results!.overall], [[], null]);
});

test("changed classes: today and tomorrow only, one per class; a weekly change is news for a week, one class always shows", async () => {
  const who = mine(), seen = async () => (await changedClasses(who)).filter(c => tracked.session.includes(c.id));
  assert.deepEqual(await seen(), []);
  const cancelled = await session(1, 1, "cancelled", { reason: "Teacher on duty", action: "class.cancelled", daysAgo: 20 });
  const moved = await session(1, 1, "published", { reason: "Hall needed", action: "class.moved" });
  await session(1, 3, "cancelled", { reason: "Later in the week", action: "class.cancelled" });
  await session(1, -1, "cancelled", { reason: "Already over", action: "class.cancelled" });
  await session(3, 1, "cancelled", { reason: "Not on this roster", action: "class.cancelled" });
  // A weekly class removed three weeks ago stays silent; one removed yesterday is news.
  const old = randomUUID(), recent = randomUUID();
  for (const [series, daysAgo] of [[old, 21], [recent, 1]] as const) for (const d of [1, 8]) await session(0, d, "cancelled", { reason: "Removed from the timetable", series, action: "class.cancelled", daysAgo });
  assert.deepEqual((await seen()).map(c => [c.id === cancelled || c.id === moved ? c.id : "series", c.change]), [[cancelled, "cancelled"], [moved, "time"], ["series", "cancelled"]]);
  // A room change names both rooms, and agrees with the room-change panel on Today.
  const roomed = await session(0, 1, "published");
  await owner.query("INSERT INTO class_room_change (institution_id,session_id,revision,from_room_id,to_room_id,from_room_name,to_room_name,reason,actor_id) VALUES ($1,$2,2,$3,$4,'Old room','New room','Fictional repair',$5)",
    [i, roomed, room, other, me("admin").account]);
  await owner.query("UPDATE class_session SET room_id=$3,revision=2,change_reason='Fictional repair' WHERE institution_id=$1 AND id=$2", [i, roomed, other]);
  const change = (await seen()).find(c => c.id === roomed)!;
  assert.deepEqual([change.change, change.from_room], ["room", "Old room"]);
  assert.ok((await upcomingRoomChanges(who)).some(c => c.id === roomed));
  const actions = (await snapshot(who)).actions;
  assert.equal(actions.filter(a => a.key === `class:${roomed}`).length, 1);
  assert.equal(actions.find(a => a.key === `class:${cancelled}`)!.what, "Fictional Networks class cancelled");
  // A class of the same subject put back at the same time is not a cancelled class.
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT institution_id,$3,$3,offering_id,section_id,faculty_id,room_id,slot,'published',created_by,now() FROM class_session WHERE institution_id=$1 AND id=$2`, [i, cancelled, tracked.session[tracked.session.push(randomUUID()) - 1]]);
  assert.ok(!(await seen()).some(c => c.id === cancelled));
});

test("a lab batch's class is the next class only for that batch's students", async () => {
  const [b1, b2] = [randomUUID(), randomUUID()], asha = me("student").account;
  await owner.query("INSERT INTO lab_batch (institution_id,id,section_id,number,name,created_by) VALUES ($1,$2,$4,1,'B1',$5),($1,$3,$4,2,'B2',$5)", [i, b1, b2, section, me("admin").account]);
  await owner.query("INSERT INTO lab_batch_member (institution_id,section_id,batch_id,student_id,assigned_by) VALUES ($1,$2,$3,$4,$5)", [i, section, b2, asha, me("admin").account]);
  const [first, second] = [await session(2, 2, "published"), await session(2, 4, "published")];
  await owner.query("UPDATE class_session SET batch_id=$3,batch_number=1 WHERE institution_id=$1 AND id=$2", [i, first, b1]);
  await owner.query("UPDATE class_session SET batch_id=$3,batch_number=2 WHERE institution_id=$1 AND id=$2", [i, second, b2]);
  assert.equal((await snapshot(mine())).subjects.find(s => s.id === offering[2])!.nextClass?.id, second);
  await owner.query("UPDATE class_session SET state='cancelled',change_reason='Removed from the timetable' WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [first, second]]);
});

test("records waiting for the student: sent back, a repair to confirm, and feedback until it is marked read", async () => {
  const who = mine(), asha = who.account;
  const record = randomUUID(), repair = randomUUID(), returned = (await studentAssignmentSummaries(who)).find(a => a.title === "Snapshot returned")!;
  await owner.query(`INSERT INTO student_record_entry (institution_id,id,student_id,kind,category,title,started_on,points_claimed,proof_filename,proof_mime,proof_bytes,state,decided_by,decided_at,decision_note)
    VALUES ($1,$2,$3,'activity','Other community service','Snapshot activity',now()::date-20,10,'p.png','image/png','x','returned',$4,now(),'Attach the certificate')`, [i, record, asha, me("faculty").account]);
  await owner.query(`INSERT INTO case_record (institution_id,id,kind,subject_id,opened_by,title,body,state,assigned_to,assigned_at,outcome,closed_at)
    VALUES ($1,$2,'facility',$3,$3,'Snapshot fan','Fictional','resolved',$4,now(),'Replaced',now())`, [i, repair, asha, me("admin").account]);
  const items = async (person = who) => (await snapshot(person)).actions.map(a => a.key);
  let list = await items();
  for (const key of [`record:${record}`, `repair:${repair}`, `work:${returned.id}`]) assert.ok(list.includes(key), key);
  assert.ok(!(await items(mine("mate"))).some(k => k.includes(record) || k.includes(repair)));
  await owner.query("UPDATE case_record SET confirmed_at=now() WHERE institution_id=$1 AND id=$2", [i, repair]);
  await owner.query("UPDATE student_record_entry SET state='withdrawn' WHERE institution_id=$1 AND id=$2", [i, record]);
  // The result's notification: unread keeps the item, read clears it, a later correction brings it back.
  const { rows: [event] } = await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$3,'snapshot.test') RETURNING id", [i, me("faculty").account, returned.id]);
  await owner.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'result',$4,'Result published')", [i, asha, event.id, returned.id]);
  list = await items();
  assert.ok(!list.includes(`record:${record}`) && !list.includes(`repair:${repair}`));
  assert.ok(list.includes(`work:${returned.id}`), "not read yet");
  await owner.query("UPDATE notification SET read_at=now() WHERE institution_id=$1 AND entity_id=$2", [i, returned.id]);
  assert.ok(!(await items()).includes(`work:${returned.id}`), "read");
  await owner.query("UPDATE grade SET published_at=now()+interval '1 second' WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [i, returned.id]);
  assert.ok((await items()).includes(`work:${returned.id}`), "corrected after it was read");
});

test("the number of queries does not grow with the subjects", async () => {
  const original = db.query.bind(db), who = mine();
  let count = 0;
  (db as { query: unknown }).query = (...args: unknown[]) => { count++; return (original as (...a: unknown[]) => unknown)(...args); };
  try {
    const run = async () => { count = 0; const data = await academicSnapshot(who, tz); return [data!.subjects.length, count]; };
    const [all, queries] = await run();
    await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=ANY($2::uuid[]) AND account_id=$3", [i, offering.slice(1, 3), who.account]);
    const [fewer, same] = await run();
    assert.equal(fewer, all - 2);
    assert.equal(same, queries);
    assert.ok(queries <= 24, `${queries} queries`);
    count = 0;
    await studentAttendancePlans(who);
    assert.ok(count <= 10, `attendance recovery across every subject: ${count} queries`);
  } finally { (db as { query: unknown }).query = original; }
});
