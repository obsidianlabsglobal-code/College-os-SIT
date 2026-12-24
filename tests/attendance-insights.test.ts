import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { notifications } from "../lib/automation";
import { attendanceCharts, attendanceMinimum, hodInsights, isBelow, mentorInsights, principalInsights, saveAttendanceMinimum, series, shortageByWeek, standingAdvice,
  studentInsights, teacherInsights } from "../lib/attendance-insights";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const course = randomUUID(), offering = randomUUID(), otherCourse = randomUUID(), otherOffering = randomUUID(), room = randomUUID();
const sessions: string[] = [];
let minimumBefore = 0;

/** One conducted class `days` ago with these marks (a fresh minute each, so no overlap with other classes). */
async function held(days: number, marks: Record<string, "present" | "absent">, on = offering, section = f.section) {
  const session = randomUUID();
  sessions.push(session);
  const minute = sessions.length * 11;
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(date_trunc('day',now())-make_interval(days=>$7)+make_interval(mins=>$8),
      date_trunc('day',now())-make_interval(days=>$7)+make_interval(mins=>$8+5),'[)'),'conducted',$9,now())`,
  [f.institution, session, on, section, id.get("faculty"), room, days, 1000 + minute, id.get("admin")]);
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, session, id.get("faculty")]);
  for (const [alias, status] of Object.entries(marks)) await owner.query(
    "INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [f.institution, session, id.get(alias), status]);
}

before(async () => {
  for (const alias of ["faculty", "student", "outsider", "hod", "admin", "principal", "replacement", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  minimumBefore = Number((await owner.query("SELECT coalesce(max(revision),0) AS r FROM attendance_minimum WHERE institution_id=$1", [f.institution])).rows[0].r);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `Insights room ${room.slice(0, 6)}`]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,'Fictional Circuits'),($1,$4,$3,'Fictional Signals')",
    [f.institution, course, f.department, otherCourse]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5),($1,$6,$7,$8,$5)",
    [f.institution, offering, course, f.section, f.term, otherOffering, otherCourse, f.otherSection]);
  await owner.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'faculty'),($1,$5,$6,'student')`,
    [f.institution, offering, id.get("student"), id.get("faculty"), otherOffering, id.get("outsider")]);
  await owner.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [f.institution, f.section, id.get("faculty"), id.get("admin")]);
  // Student: 2 of 4 present (50%). Outsider, in another section: 1 of 1.
  await held(1, { student: "present" }); await held(2, { student: "absent" }); await held(9, { student: "present" }); await held(10, { student: "absent" });
  await held(3, { outsider: "present" }, otherOffering, f.otherSection);
});

after(async () => {
  try {
    await owner.query("DELETE FROM attendance_minimum WHERE institution_id=$1 AND revision>$2", [f.institution, minimumBefore]);
    await owner.query("DELETE FROM attendance_planning_target WHERE institution_id=$1 AND offering_id=$2", [f.institution, offering]);
    await owner.query("DELETE FROM notification WHERE institution_id=$1 AND kind IN ('attendance_shortage','attendance_digest') AND entity_id IN ($2,$3,$1)", [f.institution, offering, otherOffering]);
    await owner.query("DELETE FROM attendance_shortage_state WHERE institution_id=$1 AND offering_id IN ($2,$3)", [f.institution, offering, otherOffering]);
    await owner.query("DELETE FROM attendance_mentor_digest WHERE institution_id=$1", [f.institution]);
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [f.institution, sessions]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [f.institution, sessions]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, sessions]);
    await owner.query("DELETE FROM section_mentor WHERE institution_id=$1 AND section_id=$2 AND account_id=$3", [f.institution, f.section, id.get("faculty")]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id IN ($2,$3)", [f.institution, offering, otherOffering]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id IN ($2,$3)", [f.institution, offering, otherOffering]);
    await owner.query("DELETE FROM course WHERE institution_id=$1 AND id IN ($2,$3)", [f.institution, course, otherCourse]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
  } finally {
    await Promise.all([owner.end(), worker.end(), db.end()]);
  }
});

test("the maths: below, advice in plain words and weekly series", () => {
  assert.equal(isBelow(74, 100, 75), true);
  assert.equal(isBelow(75, 100, 75), false);
  assert.equal(isBelow(0, 0, 75), false, "no classes is not a shortage");
  assert.equal(standingAdvice(2, 4, 75), "Attend the next 4 classes to reach 75%.");
  assert.equal(standingAdvice(8, 8, 75), "You can miss 2 classes and stay at 75% or above.");
  assert.equal(standingAdvice(3, 4, 75), "At 75% or above. Missing the next class would take you below.");
  assert.equal(standingAdvice(0, 4, 100), "100% can no longer be reached this term.");
  assert.equal(standingAdvice(0, 0, 75), "No classes recorded yet.");
  const weeks = [{ student: "a", offering: "x", week: "2026-11-30", present: 1, recorded: 2 }, { student: "a", offering: "y", week: "2026-11-30", present: 2, recorded: 2 },
    { student: "b", offering: "x", week: "2026-11-23", present: 0, recorded: 1 }];
  assert.deepEqual(series(weeks), [{ week: "2026-11-23", present: 0, recorded: 1 }, { week: "2026-11-30", present: 3, recorded: 4 }]);
  assert.deepEqual(series(weeks, { student: "a", offering: "x" }), [{ week: "2026-11-30", present: 1, recorded: 2 }]);
});

test("the built-in 85% (VTU 2022) applies until the office, HOD or principal sets a minimum; a planning target overrides it", async () => {
  const student = as("student", "student");
  if (minimumBefore === 0) assert.deepEqual(await attendanceMinimum(student), { percent: 85, revision: 0, builtIn: true });
  let mine = (await studentInsights(student))!.subjects.find(s => s.offering === offering)!;
  assert.deepEqual([mine.present, mine.recorded, mine.college_minimum], [2, 4, true]);
  const revision = (await attendanceMinimum(student)).revision;
  for (const who of [as("faculty", "faculty"), as("student", "student")])
    await assert.rejects(saveAttendanceMinimum(who, { percent: 60, revision }), /department head or the principal/);
  await assert.rejects(saveAttendanceMinimum(as("admin", "admin", f.otherInstitution), { percent: 60, revision: 0 }), /department head or the principal/, "another college");
  await assert.rejects(saveAttendanceMinimum(as("admin", "admin"), { percent: 0, revision }));
  await saveAttendanceMinimum(as("principal", "principal"), { percent: 80, revision });
  await assert.rejects(saveAttendanceMinimum(as("admin", "admin"), { percent: 70, revision }), /changed/, "a stale revision is refused");
  assert.deepEqual(await attendanceMinimum(student), { percent: 80, revision: revision + 1, builtIn: false });
  const { rows: [event] } = await owner.query("SELECT action,revision,subject_id FROM audit_event WHERE institution_id=$1 AND action='attendance.minimum' ORDER BY id DESC LIMIT 1", [f.institution]);
  assert.deepEqual(event, { action: "attendance.minimum", revision: revision + 1, subject_id: null });
  mine = (await studentInsights(student))!.subjects.find(s => s.offering === offering)!;
  assert.equal(mine.target, 80);
  await owner.query(`INSERT INTO attendance_planning_target (institution_id,offering_id,revision,percent,source,actor_id) VALUES ($1,$2,1,40,'Fictional handbook',$3),
    ($1,$2,2,NULL,'Withdrawn',$3)`, [f.institution, offering, id.get("admin")]);
  assert.equal((await studentInsights(student))!.subjects.find(s => s.offering === offering)!.target, 80, "a withdrawn target falls back to the minimum");
  await owner.query("INSERT INTO attendance_planning_target (institution_id,offering_id,revision,percent,source,actor_id) VALUES ($1,$2,3,40,'Fictional handbook',$3)",
    [f.institution, offering, id.get("admin")]);
  mine = (await studentInsights(student))!.subjects.find(s => s.offering === offering)!;
  assert.deepEqual([mine.target, mine.college_minimum], [40, false]);
  // An ended principal can no longer change it.
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='principal'", [f.institution, id.get("principal")]);
  try {
    await assert.rejects(saveAttendanceMinimum(as("principal", "principal"), { percent: 70, revision: revision + 1 }), /department head or the principal/);
    assert.equal(await principalInsights(as("principal", "principal")).then(d => d?.college?.students ?? 0), 0);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='principal'", [f.institution, id.get("principal")]);
  }
  // A department head may set it too (SIT has to confirm 85% or 75%).
  await saveAttendanceMinimum(as("hod", "hod"), { percent: 85, revision: revision + 1 });
  assert.deepEqual(await attendanceMinimum(student), { percent: 85, revision: revision + 2, builtIn: false });
  await owner.query("DELETE FROM attendance_planning_target WHERE institution_id=$1 AND offering_id=$2", [f.institution, offering]);
  await owner.query("DELETE FROM attendance_minimum WHERE institution_id=$1 AND revision>$2", [f.institution, minimumBefore]);
});

test("each role sees only what it is entitled to", async () => {
  // The remaining tests were written against a 75% college minimum; set it explicitly now that the built-in value is 85%.
  await owner.query("INSERT INTO attendance_minimum (institution_id,revision,percent,actor_id) VALUES ($1,$2,75,$3)", [f.institution, minimumBefore + 1, id.get("admin")]);
  const student = (await studentInsights(as("student", "student")))!;
  assert.ok(student.subjects.some(s => s.offering === offering));
  assert.ok(!student.subjects.some(s => s.offering === otherOffering));
  assert.ok(student.trend.length >= 1 && student.trend.every(w => w.recorded > 0));
  assert.equal(await studentInsights(as("faculty", "faculty")), null);

  const taught = (await teacherInsights(as("faculty", "faculty"))).find(c => c.offering === offering)!;
  assert.equal(taught.sessions.length, 4);
  assert.deepEqual(taught.students.map(s => s.student), [id.get("student")]);
  assert.deepEqual(taught.atRisk.map(s => [s.student, s.needed]), [[id.get("student"), 4]]);
  assert.equal(Object.values(taught.marks[id.get("student")!]).filter(m => m === "absent").length, 2);
  assert.ok(!(await teacherInsights(as("replacement", "faculty"))).some(c => c.offering === offering), "a teacher not on the roll sees nothing");
  assert.deepEqual(await teacherInsights(as("student", "student")), []);

  const mentees = await mentorInsights(as("faculty", "faculty"));
  const asha = mentees.find(m => m.student === id.get("student"))!;
  assert.ok(asha.subjects.some(s => s.offering === offering) && asha.below >= 1);
  assert.ok(!mentees.some(m => m.student === id.get("outsider")), "only students in the mentored section");
  assert.deepEqual(await mentorInsights(as("replacement", "faculty")), [], "not a class mentor");

  const hod = (await hodInsights(as("hod", "hod")))!;
  assert.ok(hod.bySubject.some(g => g.key === offering && g.shortage === 1));
  assert.ok(hod.shortage.some(r => r.offering === offering && r.student === id.get("student") && r.needed === 4), "the named shortage list");
  assert.ok(hod.bySubject.some(g => g.key === otherOffering), "the other section is in the same department");
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3)", [f.institution, id.get("replacement"), f.otherDepartment]);
  try {
    const other = (await hodInsights(as("replacement", "hod")))!;
    assert.ok(!other.bySubject.some(g => g.key === offering) && !other.shortage.some(r => r.offering === offering), "another department's HOD");
  } finally {
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod'", [f.institution, id.get("replacement")]);
  }
  assert.equal(await hodInsights(as("faculty", "faculty")), null);

  const principal = (await principalInsights(as("principal", "principal")))!;
  assert.ok(principal.departments.some(d => d.label === "Electronics and Communication Engineering" && d.shortage >= 1));
  assert.ok(principal.college!.students >= 2);
  const tenant = await principalInsights(as("principal", "principal", f.otherInstitution));
  assert.equal(tenant?.college ?? null, null, "another college sees none of this college's records");
  assert.equal(await principalInsights(as("hod", "hod")), null);
});

test("shortage alerts go once per fall, again after recovering and falling, and mentors get one digest a day", async () => {
  const sent = async () => (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM notification WHERE institution_id=$1 AND recipient_id=$2
    AND kind='attendance_shortage' AND entity_id=$3`, [f.institution, id.get("student"), offering])).rows[0].n;
  const scan = async () => (await worker.query<{ sent: number }>("SELECT public.attendance_shortage_scan() AS sent")).rows[0].sent;
  await scan();
  assert.equal(await sent(), 1);
  const [{ title }] = (await owner.query("SELECT title FROM notification WHERE institution_id=$1 AND recipient_id=$2 AND kind='attendance_shortage' AND entity_id=$3",
    [f.institution, id.get("student"), offering])).rows;
  assert.equal(title, "Fictional Circuits attendance is 50.0%, below the 75% minimum. Attend the next 4 classes to get back to 75%.");
  assert.ok((await notifications(as("student", "student"))).some(n => n.kind === "attendance_shortage" && n.entity_id === offering), "the student sees it in their inbox");
  await scan();
  assert.equal(await sent(), 1, "a second run in the same state sends nothing");
  for (const day of [4, 5, 6, 7]) await held(day, { student: "present" });  // 6 of 8 = 75%: recovered
  await scan();
  assert.equal(await sent(), 1);
  assert.equal((await owner.query("SELECT below FROM attendance_shortage_state WHERE institution_id=$1 AND offering_id=$2 AND student_id=$3",
    [f.institution, offering, id.get("student")])).rows[0].below, false);
  await held(8, { student: "absent" });  // 6 of 9: below again
  await scan();
  assert.equal(await sent(), 2, "falling again alerts again");
  assert.equal(await worker.query("SELECT 1 FROM attendance_shortage_state").catch((e: { code?: string }) => e.code), "42501", "the worker reads only through the function");

  // The digest waits for 17:00 college time; move the college's clock to the evening for this check, then restore it.
  const { rows: [{ timezone }] } = await owner.query("SELECT timezone FROM institution WHERE id=$1", [f.institution]);
  const offset = ((20 - new Date().getUTCHours()) % 24 + 24) % 24, evening = offset > 12 ? offset - 24 : offset;
  await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [f.institution, evening === 0 ? "UTC" : `Etc/GMT${evening > 0 ? "-" : "+"}${Math.abs(evening)}`]);
  try {
    await scan(); await scan();
    const digests = (await owner.query("SELECT title FROM notification WHERE institution_id=$1 AND recipient_id=$2 AND kind='attendance_digest'",
      [f.institution, id.get("faculty")])).rows;
    assert.equal(digests.length, 1, "one digest per mentor per day");
    assert.match(digests[0].title, /^Attendance today: \d+ of your mentees (is|are) below the minimum in \d+ subjects?\.$/);
    assert.ok((await notifications(as("faculty", "faculty"))).some(n => n.kind === "attendance_digest"));
    assert.ok(!(await notifications(as("replacement", "faculty"))).some(n => n.kind === "attendance_digest"));
  } finally {
    await owner.query("UPDATE institution SET timezone=$2 WHERE id=$1", [f.institution, timezone]);
  }
});

test("the weekly shortage trend starts from the whole term, so its last week agrees with the shortage list", async () => {
  const week = { student: "a", offering: "x", week: "2026-12-14", present: 5, recorded: 5 };
  assert.equal(shortageByWeek([week], () => 85).at(-1)!.below, 0);
  assert.equal(shortageByWeek([week], () => 85, [{ student: "a", offering: "x", present: 10, recorded: 20 }]).at(-1)!.below, 1, "15 of 25 is still below 85%");
  await held(90, { outsider: "absent" }, otherOffering, f.otherSection);  // more than eight weeks ago: 1 of 2 in all
  const [charts, insights] = await Promise.all([attendanceCharts(as("hod", "hod")), hodInsights(as("hod", "hod"))]);
  assert.ok(insights!.shortage.some(row => row.student === id.get("outsider")));
  assert.equal(charts!.shortageWeeks.at(-1)!.below, new Set(insights!.shortage.map(row => row.student)).size);
});
