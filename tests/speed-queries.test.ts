// covers: DH-003, LE-002, LE-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { attendanceCharts, principalInsights, teacherInsights } from "../lib/attendance-insights";
import { cohortProgress, departmentComparison, departmentSections, thresholdCurves } from "../lib/department";
import { db } from "../lib/db";
import { qualityIndicators, resourcePlanning } from "../lib/reporting";
import type { Scope } from "../lib/scope";
import { eligibilityCourses } from "../lib/see-eligibility";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

// The queries rewritten for a college of 1,000 students (docs/operation-nexus-ascension/SPEED.md) must give exactly what the plain way of
// counting gives: each class by its newest saved roll, corrections replacing and never adding. Fictional records only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>(), tag = randomUUID().slice(0, 8), i = f.institution;
const [section, course, offering, room] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()], students = [randomUUID(), randomUUID(), randomUUID()];
// weeks ago, the first roll and the corrected one if any: one letter a student, P present or A absent.
const held: [number, string, string?][] = [[11, "PPA"], [10, "PAA", "PPA"], [9, "APA"], [8, "PPP"], [7, "PPA"], [5, "AAP", "PAP"], [3, "PPA"], [1, "PPP"], [0, "PAA"]];
const expected = students.map((_, n) => ({ present: held.filter(([, first, last]) => (last ?? first)[n] === "P").length, recorded: held.length }));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) as.set(alias, { role, institution: i, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id });
  const teacher = as.get("faculty")!.account;
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `Speed ${tag}`]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, course, f.department, `Speed course ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, course, section, f.term]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `Speed room ${tag}`]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, offering, teacher]);
  for (const [n, id] of students.entries()) {
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `Speed student ${n} ${tag}`, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, id]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, offering, id]);
  }
  for (const [weeksAgo, ...rolls] of held) {
    const { rows: [s] } = await owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,recorded_after)
      VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,tstzrange(now()-make_interval(weeks=>$6,mins=>50),now()-make_interval(weeks=>$6,mins=>10)),'conducted',$4,now(),true) RETURNING id`, [i, offering, section, teacher, room, weeksAgo]);
    for (const [r, roll] of rolls.entries()) if (roll) {
      await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id,reason) VALUES ($1,$2,$3,$4,$5)", [i, s.id, r + 1, teacher, r ? "Fictional" : null]);
      for (const [n, id] of students.entries()) await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,$3,$4,$5)", [i, s.id, r + 1, id, roll[n] === "P" ? "present" : "absent"]);
    }
  }
  // The first student's absence nine weeks ago is excused by an approved exception.
  await owner.query(`INSERT INTO attendance_exception (institution_id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,(now()-interval '64 days')::date,(now()-interval '62 days')::date,'medical','Fictional','approved',$3,now(),'Fictional')`, [i, students[0], as.get("hod")!.account]);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("attendance totals use each class's newest roll, on the teacher's, HOD's and principal's pages and in the weekly trend", async () => {
  const mine = (await teacherInsights(as.get("faculty")!)).find(o => o.offering === offering)!;
  assert.deepEqual(students.map(id => { const s = mine.students.find(x => x.student === id)!; return { present: s.present, recorded: s.recorded }; }), expected);
  const present = expected.reduce((n, s) => n + s.present, 0), recorded = held.length * 3;
  const sectionRow = (await departmentSections(as.get("hod")!)).find(s => s.offering === offering)!;
  assert.deepEqual([sectionRow.classes, sectionRow.present, sectionRow.marked, sectionRow.students.length, sectionRow.faculty], [held.length, present, recorded, 3, ["Riya Rao"]]);
  for (const who of ["hod", "principal", "admin"]) {
    const charts = (await attendanceCharts(as.get(who)!))!;
    const subject = charts.bySubject.find(s => s.key === offering)!;
    assert.deepEqual([subject.students, subject.present, subject.recorded], [3, present, recorded], who);
    assert.equal(charts.weeks.length, new Set(charts.weeks.map(w => w.week)).size);
    assert.deepEqual(charts.weeks.map(w => w.week), charts.weeks.map(w => w.week).toSorted(), "weeks in order");
    assert.ok(charts.weeks.length <= 8, "the trend shows eight weeks");
    // The last week's running total and the shortage list are the same people.
    const total = charts.byDepartment.reduce((n, d) => n + d.recorded, 0);
    assert.ok(charts.weeks.reduce((n, w) => n + w.recorded, 0) < total, "older classes stay in the totals, not in the weeks");
  }
});

test("college totals agree with counting every mark one by one", async () => {
  // The plain way: one lookup of the newest roll for every mark.
  const { rows: plain } = await owner.query(`SELECT d.id AS department,o.section_id,o.term_id,m.status FROM class_attendance_mark m JOIN class_session s ON (s.institution_id,s.id)=(m.institution_id,m.session_id)
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    WHERE m.institution_id=$1 AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(m.institution_id,m.session_id))`, [i]);
  const principal = as.get("principal")!, count = (rows: typeof plain) => [rows.filter(r => r.status === "present").length, rows.length];
  for (const d of await departmentComparison(principal)) assert.deepEqual([d.present, d.marked], count(plain.filter(r => r.department === d.id)), d.name);
  const names = new Map((await owner.query("SELECT id,name FROM section WHERE institution_id=$1", [i])).rows.map(r => [r.id, r.name]));
  const cohorts = await cohortProgress(principal), ours = cohorts.find(c => c.section === `Speed ${tag}`)!;
  assert.deepEqual([ours.students, ours.submissions, ours.results, ours.score, ours.present, ours.marked], [3, 0, 0, null, ...count(plain.filter(r => r.section_id === section))]);
  assert.deepEqual([cohorts.reduce((n, c) => n + c.present, 0), cohorts.reduce((n, c) => n + c.marked, 0)], count(plain), [...names.values()].join());
  const { rows: [work] } = await owner.query(`SELECT (SELECT count(*)::int FROM submission WHERE institution_id=$1) AS submissions,(SELECT count(DISTINCT submission_id)::int FROM grade WHERE institution_id=$1 AND published_at IS NOT NULL) AS results`, [i]);
  assert.deepEqual([cohorts.reduce((n, c) => n + c.submissions, 0), cohorts.reduce((n, c) => n + c.results, 0)], [work.submissions, work.results]);
  const [there, all] = count(plain), shown = (await qualityIndicators(principal)).find(q => q.name === "Attendance")!.value;
  assert.ok(Math.abs(parseFloat(shown) - 100 * there / all) <= 0.1, `${shown} for ${there} of ${all}`);
  assert.equal((await principalInsights(principal))!.college!.recorded, (await attendanceCharts(principal))!.byDepartment.reduce((n, d) => n + d.recorded, 0));
});

test("eligibility and the minimum scenario leave out excused absences and correct marks once", async () => {
  const row = (await eligibilityCourses(as.get("hod")!)).find(c => c.offering_id === offering)!.rows;
  const of = (n: number) => { const r = row.find(x => x.student_id === students[n])!; return [r.present, r.counted, r.excused]; };
  assert.deepEqual([of(0), of(1), of(2)], [[expected[0].present, held.length - 1, 1], [expected[1].present, held.length, 0], [expected[2].present, held.length, 0]]);
  const rates = students.map((_, n) => 100 * of(n)[0] / of(n)[1]).sort((a, b) => a - b);
  for (const who of ["hod", "principal"]) assert.deepEqual((await thresholdCurves(as.get(who)!)).find(c => c.course === `Speed course ${tag}`)!.values.map(v => v.toFixed(6)), rates.map(v => v.toFixed(6)), who);
});

test("room supply names the largest coming section", async () => {
  await owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,recorded_after)
    VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,tstzrange(now()+interval '20 days',now()+interval '20 days 1 hour'),'published',$4,now(),true)`, [i, offering, section, as.get("faculty")!.account, room]);
  const row = (await resourcePlanning(as.get("principal")!))!.rooms.find(r => r.name === `Speed room ${tag}`)!;
  assert.deepEqual([row.hours, row.largest], [0, 3], "20 days ahead is not this week's use, but the section is still the largest there");
  // This class stands at the hour of the run; left behind it would keep this teacher busy in other tests' weeks.
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND offering_id=$2 AND state='published'", [i, offering]);
});

test("one course's classes are found by an index", async () => {
  assert.equal((await owner.query("SELECT 1 FROM pg_indexes WHERE indexname='class_session_offering' AND indexdef LIKE '%(institution_id, offering_id, lower(slot))'")).rowCount, 1);
});
