// covers: moving a class to its next semester (preview, move, undo, students left out, late joiners) with the old term's work still open
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { certificatePreview } from "../lib/certificates";
import { attendanceAnswer } from "../lib/aura/attendance-answer";
import { changeClass, attendanceSummary, nextClass, timetable } from "../lib/academic-day";
import { academicSnapshot } from "../lib/academic-snapshot";
import { WorkflowError, assignments, createAssignment, offerings, publishAssignment, submissions, submitAssignment, updateGrade } from "../lib/assignments";
import { studentAttendancePlans, studentInsights } from "../lib/attendance-insights";
import { addSubject, classSubjects, setSubjectTeachers } from "../lib/class-subjects";
import { corrections, decideCorrection, departmentCorrections, requestCorrection } from "../lib/corrections";
import { courseFileOfferings } from "../lib/course-file";
import { db } from "../lib/db";
import { departmentFaculty } from "../lib/department";
import { draftSeating, makeSeating, mySeats, publishSeating, saveSeatingRoom, setInvigilators } from "../lib/exam-seating";
import { draftExam, exams, publishExam, recordRegistration } from "../lib/exams";
import { createAssessment, departmentMarks, ownMarks, publishAssessment, saveMarks, teacherGrid, teachingCourses } from "../lib/internal-marks";
import { recordHeldClass } from "../lib/quick-attendance";
import { eligibilityCourses, ownEligibility } from "../lib/see-eligibility";
import { firstClassDate, semesterNotes } from "../lib/semester-dates";
import { moveClasses, moveRecord, moveSetup, movableClasses, openTerms, parseSubjects, placeStudent, previewMove, undoMove, type MoveInput } from "../lib/semester-move";
import { admitStudent, decideJoinRequests, joinOptions, requestToJoin } from "../lib/student-admission";
import { studentRecord } from "../lib/student-records";
import { defaultPeriods, sectionGrid, publishSection, saveSlot } from "../lib/timetable-grid";
import { saveUpload, undoUpload } from "../lib/timetable-upload";
import { transaction } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { at, seatingFixture, type SeatingFixture } from "./exam-seating-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = f.institution;
const day = (days: number) => at(days, 0).slice(0, 10);
const rejects = (run: () => Promise<unknown>, pattern: RegExp) => assert.rejects(async () => run(), (e: unknown) => {
  assert.ok(e instanceof WorkflowError || (e as Error).name === "ZodError", String((e as Error).stack));
  assert.match((e as Error).message, pattern);
  return true;
});
let x: SeatingFixture, hod: Scope, admin: Scope, otherHod: Scope, head: Scope, term = "";
const student = (n: number, cls = 0): Scope => ({ institution: i, account: x.students[cls][n], role: "student" });
const teacher = (n: number): Scope => ({ institution: i, account: x.teachers[n], role: "faculty" });
const teacherName = (n: number) => `Fictional teacher ${x.tag} ${n + 1}`;
const old = { session: "", correction: "", assignment: "", submission: "", assessment: "", exam: "", plan: "" };

const input = (over: Partial<MoveInput["classes"][number]> = {}, rest: Partial<MoveInput> = {}): MoveInput => ({ lastDay: day(2), firstDay: day(30), term, ...rest,
  classes: [{ section: x.sections[0], from: f.term, semester: 5, subjects: `BEE${x.tag.slice(0, 2)}1, Power Systems ${x.tag}; ${teacherName(0)}\nMachine Design ${x.tag}`, ...over }] });
const move = async (scope: Scope, raw: MoveInput) => moveClasses(scope, raw, (await previewMove(scope, raw)).seen);
const count = async (sql: string, args: unknown[]) => (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, args)).rows[0].n;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  x = await seatingFixture(owner, 6);
  term = `Even term ${x.tag}`;
  const who = async (alias: string, role: Scope["role"]): Promise<Scope> => ({ institution: i, role, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id });
  hod = await who("hod", "hod"); admin = await who("admin", "admin");
  otherHod = { institution: i, account: await x.person("faculty", "Other head"), role: "hod" };
  await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,'hod',$3)", [i, otherHod.account, f.otherDepartment]);
  head = teacher(3);
  await owner.query("INSERT INTO delegation (institution_id,duty,delegate_id,reason,granted_by,expires_at) VALUES ($1,'exam_cell',$2,'Fictional exam cell',$3,now()+interval '30 days')", [i, head.account, admin.account]);
  // Teachers 1 and 2 teach the two classes; every student is in semester 5 except the last of class 1, whose profile says 4.
  for (const n of [0, 1]) await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, x.offerings[n], x.teachers[n]]);
  for (const cls of [0, 1]) for (const [n, id] of x.students[cls].entries())
    await owner.query("INSERT INTO person_detail (institution_id,account_id,usn,semester) VALUES ($1,$2,$3,$4)", [i, id, `SEM${x.tag.toUpperCase()}${cls}${n}`, cls === 0 && n === 5 ? 4 : 5]);

  // The old term's work, all of it open: attendance with a correction request, an assignment handed in, internal marks, an exam with a seating plan.
  old.session = (await recordHeldClass(teacher(0), { offering: x.offerings[0], date: day(-1), start: "10:00", end: "10:50" })).session;
  await changeClass(teacher(0), { operation: "attendance", session: old.session, revision: 0, reason: "", marks: x.students[0].map((s, n) => ({ student: s, status: n < 2 ? "absent" : "present" })) });
  old.correction = await requestCorrection(student(0), { session: old.session, reason: "I was there" });
  old.assignment = await createAssignment(teacher(0), { offering: x.offerings[0], title: "Last assignment", description: "Write it", deadline: at(5, 9), marks: 10, file: null });
  await publishAssignment(teacher(0), old.assignment);
  old.submission = await submitAssignment(student(0), old.assignment, randomUUID(), "My answer", null) as string;
  old.assessment = await createAssessment(teacher(0), { offering: x.offerings[0], name: "IA-3", max_marks: "30" });
  await saveMarks(teacher(0), { assessment: old.assessment, entries: x.students[0].map(s => ({ student: s, value: "20" })) });
  old.exam = await draftExam(admin, { offering: x.offerings[0], kind: "external", title: "Theory exam", start: at(15, 10), end: at(15, 13), room: x.rooms[0], invigilator: x.teachers[1], source: "Fictional circular" });
  await publishExam(admin, { exam: old.exam, revision: 1 });
  old.plan = await draftSeating(admin, { sittings: [old.exam] });
  const on = async () => ({ plan: old.plan, revision: (await owner.query("SELECT revision FROM exam_seating_plan WHERE id=$1", [old.plan])).rows[0].revision });
  await saveSeatingRoom(admin, { ...await on(), room: x.rooms[0], rows: 5, perRow: 6, easy: [] });
  await makeSeating(admin, await on());
  await setInvigilators(admin, { ...await on(), room: x.rooms[0], people: [x.teachers[1]] });
  // A weekly class that runs past the last day, for both classes of the same old term.
  for (const n of [0, 1]) await changeClass(admin, { operation: "publish", revision: 0, session: await changeClass(admin, { operation: "draft", offering: x.offerings[n], faculty: x.teachers[n],
    room: x.rooms[n + 1], start: at(1, 15), end: at(1, 16), weeks: 4 }) as string });
});
after(async () => {
  // People leave; the classes stay behind as history, like in the other class tests. Tomorrow's classes go, so no other test meets them.
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND section_id=ANY($2) AND state IN ('draft','published','cancelled')", [i, x.sections]);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=ANY($2)", [i, [...x.students.flat(), ...x.teachers, otherHod.account]]);
  await owner.query("DELETE FROM delegation WHERE institution_id=$1 AND delegate_id=$2", [i, head.account]);
  await Promise.all([db.end(), owner.end()]);
});

test("a pasted subject list reads codes, names and teachers, and says which line is wrong", () => {
  const staff = [{ id: "a", name: "Dr. Meera Iyer" }, { id: "b", name: "Anil Kumar" }, { id: "c", name: "Prof. Anil Kumar" }];
  assert.deepEqual(parseSubjects("BEE601, Power Systems, Analysis; meera iyer\n\n  Machine   Design \nBEE603\tControl\tDr Meera Iyer", staff),
    [{ name: "Power Systems, Analysis", code: "BEE601", teachers: ["a"] }, { name: "Machine Design", teachers: [] }, { name: "Control", code: "BEE603", teachers: ["a"] }]);
  assert.deepEqual(parseSubjects("Signals, Systems and Networks", staff), [{ name: "Signals, Systems and Networks", teachers: [] }], "a name with a comma is not a code");
  for (const [text, message] of [["Control\ncontrol", /line 2: control is on the list twice/], ["BEE601, A one\nbee601, B two", /code bee601 is on the list twice/], ["Control; Anil Kumar", /more than one teacher/],
    ["Control; Nobody Here", /no teacher called Nobody Here/], ["BEE601,", /line 1: give the subject/]] as const) assert.throws(() => parseSubjects(text, staff), message);
});

test("who may move a class: the office and the head of its department, nobody else and no other college", async () => {
  for (const scope of [hod, admin]) assert.ok((await movableClasses(scope)).some(c => c.id === x.sections[0] && !c.move));
  const elsewhere = { ...admin, institution: f.otherInstitution };
  for (const scope of [otherHod, teacher(0), student(0), elsewhere, { ...hod, role: "principal" as const }]) {
    assert.ok(!(await movableClasses(scope)).some(c => c.id === x.sections[0]), scope.role);
    assert.deepEqual(await moveSetup(scope, [x.sections[0]]), []);
    await rejects(() => previewMove(scope, input()), /unavailable|out of date|can do this/);
    await rejects(() => moveClasses(scope, input(), "0".repeat(64)), /unavailable|out of date|can do this/);
  }
  // A department head whose department only lends one subject to the class does not move it.
  const lent = randomUUID();
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, lent, (await owner.query("SELECT id FROM course WHERE institution_id=$1 AND department_id=$2 LIMIT 1", [i, f.otherDepartment])).rows[0].id, x.sections[1], f.term]);
  await owner.query("INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4)", [i, x.courses[0], x.sections[1], f.term]);
  assert.ok(!(await movableClasses(otherHod)).some(c => c.id === x.sections[1]));
  await rejects(() => previewMove(otherHod, input({ section: x.sections[1] })), /unavailable|out of date|can do this/);
  await owner.query("DELETE FROM offering WHERE institution_id=$1 AND section_id=$2 AND id<>$3", [i, x.sections[1], x.offerings[1]]);
});

test("the preview says exactly what will change and changes nothing", async () => {
  const [setup] = await moveSetup(hod, [x.sections[0]]);
  assert.deepEqual([setup.term_id, setup.semester, setup.students.length, setup.subjects.map(s => s.held)], [f.term, 5, 6, [1]]);
  const before = await count("audit_event WHERE institution_id=$1", [i]);
  const plan = await previewMove(hod, input({ leaveOut: [{ student: x.students[0][4], reason: "detained" }], retire: [x.offerings[0]] }));
  const [c] = plan.classes;
  assert.deepEqual(c.subjects, [{ name: `Power Systems ${x.tag}`, code: `BEE${x.tag.slice(0, 2)}1`, teachers: [teacherName(0)], known: false }, { name: `Machine Design ${x.tag}`, code: null, teachers: [], known: false }]);
  assert.deepEqual([c.moving, c.left_out.map(s => s.reason), c.cancelled, c.drafts, c.kept, c.still, c.new_term, c.retired.length], [5, ["detained"], 3, 0, 0, 1, true, 1]);
  assert.deepEqual(c.semester, { from: 5, to: 6, changed: 4, unmatched: [{ name: `Fictional student ${x.tag} 1-06`, semester: 4 }] });
  assert.equal(await count("audit_event WHERE institution_id=$1", [i]), before);
  assert.equal(await count("academic_term WHERE institution_id=$1 AND name=$2", [i, term]), 0);
  assert.equal(await count("class_session WHERE institution_id=$1 AND offering_id=$2 AND state='published' AND lower(slot)>now()", [i, x.offerings[0]]), 4);
});

test("a move with a mistake in it is refused in plain words and moves nothing", async () => {
  await rejects(() => previewMove(hod, input({ subjects: "" })), /needs at least one subject/);
  await rejects(() => previewMove(hod, input({}, { firstDay: day(2) })), /must start after the last day/);
  await rejects(() => previewMove(hod, input({}, { term: " " })), /Name the new term/);
  await rejects(() => previewMove(hod, input({ leaveOut: [{ student: x.students[0][1], reason: "other" }] })), /Write the reason/);
  await rejects(() => previewMove(hod, input({ leaveOut: [{ student: x.students[1][1], reason: "left" }] })), /no longer in/);
  await rejects(() => previewMove(hod, input({ retire: [x.offerings[1]] })), /no longer in/);
  await rejects(() => previewMove(hod, input({ copyFrom: x.sections[1], subjects: "" })), /has not been moved yet/);
  await rejects(() => previewMove(hod, input({ from: randomUUID() })), /changed since you opened/);
  const name = (await owner.query("SELECT name FROM academic_term WHERE institution_id=$1 AND id=$2", [i, f.term])).rows[0].name;
  await rejects(() => previewMove(hod, input({}, { term: name })), /already an older term/);
  await rejects(() => moveClasses(hod, input(), undefined), /Check what will change first|expected string/);
  // Something changed after the preview: a student left the class.
  const { seen } = await previewMove(hod, input());
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, x.students[0][3]]);
  await rejects(() => moveClasses(hod, input(), seen), /Something changed since you checked/);
  await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [i, x.students[0][3]]);
  assert.equal(await count("semester_move WHERE institution_id=$1 AND section_id=$2", [i, x.sections[0]]), 0);
});

test("attendance being saved while the class moves is kept: the class stays held, and the move is checked again", async () => {
  const session = randomUUID(), [slot] = (await owner.query<{ start: Date }>("SELECT now()-interval '1 hour' AS start")).rows;
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    VALUES ($1,$2,gen_random_uuid(),$3,$4,$5,$6,tstzrange($7::timestamptz,$7::timestamptz+interval '50 minutes'),'published',$5,now())`, [i, session, x.offerings[1], x.sections[1], x.teachers[1], x.rooms[2], slot.start]);
  const last = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(slot.start.getTime() - 86400000));
  const raw = input({ section: x.sections[1], subjects: `Held ${x.tag}` }, { lastDay: last, term: `Held term ${x.tag}` }), { seen } = await previewMove(hod, raw);
  // The teacher's save, still open on its own connection when the move reaches the class.
  const saving = await owner.connect();
  try {
    await saving.query("BEGIN");
    await saving.query("SELECT 1 FROM class_session WHERE id=$1 FOR UPDATE", [session]);
    await saving.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, session, x.teachers[1]]);
    await saving.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) SELECT $1,$2,1,unnest($3::text[]),'present'", [i, session, x.students[1]]);
    await saving.query("UPDATE class_session SET state='conducted',revision=revision+1 WHERE id=$1", [session]);
    const moving = moveClasses(hod, raw, seen).then(() => "moved", (error: Error) => error.message);
    while (!(await count("pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE $1", ["%UPDATE class_session s SET state='cancelled'%"]))) await new Promise(r => setTimeout(r, 20));
    await saving.query("COMMIT");
    assert.match(await moving, /Something changed since you checked/);
  } finally { saving.release(); }
  assert.deepEqual((await owner.query("SELECT state,change_reason FROM class_session WHERE id=$1", [session])).rows, [{ state: "conducted", change_reason: null }]);
  await owner.query("DELETE FROM class_attendance_mark WHERE session_id=$1", [session]);
  await owner.query("DELETE FROM class_attendance_revision WHERE session_id=$1", [session]);
  await owner.query("UPDATE class_session SET state='draft',published_at=NULL WHERE id=$1", [session]);
  await owner.query("DELETE FROM class_session WHERE id=$1", [session]);
});

test("two presses at once move the class once", async () => {
  const raw = input({ leaveOut: [{ student: x.students[0][4], reason: "detained", note: "Office order" }] });
  const { seen } = await previewMove(hod, raw);
  const results = await Promise.allSettled([moveClasses(hod, raw, seen), moveClasses(admin, raw, seen)]);
  assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
  const lost = results.find(r => r.status === "rejected") as PromiseRejectedResult;
  assert.match(lost.reason.message, /is already in Even term .* Nothing was changed again/);
  assert.equal(await count("semester_move WHERE institution_id=$1 AND section_id=$2", [i, x.sections[0]]), 1);
  assert.equal(await count("academic_term WHERE institution_id=$1 AND name=$2", [i, term]), 1);
  assert.equal(await count("offering o JOIN academic_term t ON t.id=o.term_id WHERE o.institution_id=$1 AND o.section_id=$2 AND t.name=$3", [i, x.sections[0], term]), 2);
  // No alert is queued for a class the move cancelled, and the other class of the same old term keeps its week.
  assert.equal(await count("notification WHERE institution_id=$1 AND recipient_id=ANY($2) AND kind='class_cancelled'", [i, x.students[0]]), 0);
  assert.equal(await count("class_session WHERE institution_id=$1 AND offering_id=$2 AND state='published' AND lower(slot)>now()", [i, x.offerings[1]]), 4);
  assert.equal(await count("class_session WHERE institution_id=$1 AND offering_id=$2 AND state='published' AND lower(slot)>now()", [i, x.offerings[0]]), 1);
  // The audit log names the move, never a student's name, a reason or a subject.
  const { rows } = await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=(SELECT id FROM semester_move WHERE institution_id=$1 AND section_id=$2)", [i, x.sections[0]]);
  assert.deepEqual(rows, [{ action: "semester.moved", subject_id: null }]);
});

test("students go on to the new subjects; the semester on the profile goes up only where it matched, with the old value kept", async () => {
  const view = (await classSubjects(hod, x.sections[0]))!;
  assert.equal(view.section.term_name, term);
  assert.deepEqual(view.subjects.map(s => s.students), [5, 5]);
  const semesters = (await owner.query("SELECT account_id,semester FROM person_detail WHERE institution_id=$1 AND account_id=ANY($2)", [i, x.students[0]])).rows;
  assert.deepEqual(x.students[0].map(id => semesters.find(s => s.account_id === id)!.semester), [6, 6, 6, 6, 5, 4]);
  const record = (await studentRecord(admin, x.students[0][0]))!;
  assert.deepEqual(record.history.map(h => [h.field, h.old_value, h.new_value]), [["semester", "5", "6"]]);
  const row = (await moveRecord(hod, x.sections[0]))!;
  assert.deepEqual([row.moved, row.left_out.map(s => [s.id, s.reason, s.note]), row.unchanged.map(s => s.semester), row.without_teacher, row.no_undo], [5, [[x.students[0][4], "detained", "Office order"]], [4], 1, null]);
  assert.equal(await moveRecord(otherHod, x.sections[0]), null);
  assert.equal(await moveRecord(teacher(0), x.sections[0]), null);
});

test("between the two terms: old subjects first, nothing new on today's timetable, and a plain note about the dates", async () => {
  const mine = await offerings(student(0));
  assert.deepEqual(mine.map(o => o.phase), ["current", "next", "next"]);
  assert.equal(mine[1].first_day, day(30));
  for (const scope of [student(0), teacher(0)]) {
    const { notes, unplaced } = await semesterNotes(scope);
    assert.deepEqual([notes.length, notes[0].term, notes[0].last_day, notes[0].first_day, notes[0].ended, unplaced], [1, term, day(2), day(30), false, false], scope.role);
  }
  assert.equal((await nextClass(student(0)))?.offering_id, x.offerings[0], "the old term's last classes still run");
  assert.deepEqual((await academicSnapshot(student(0), "Asia/Kolkata"))!.subjects.map(s => s.id), [x.offerings[0]]);
  assert.deepEqual((await studentAttendancePlans(student(0))).map(p => p.offering_id), [x.offerings[0]]);
  assert.ok(!(await ownEligibility(student(0))).some(c => c.phase === "next"), "no exam eligibility for a semester that has not started");
  // The office can set the new week now: it starts on the first day of the new semester, and the old classes up to the last day stay.
  const fresh = (await classSubjects(hod, x.sections[0]))!.subjects.find(s => s.teachers.length)!;
  const grid = (await sectionGrid(hod, x.sections[0]))!;
  assert.ok(grid.offerings.some(o => o.id === fresh.id && o.phase === "next"));
  assert.ok(await firstClassDate(db, i, fresh.id, 1, "08:00") >= day(30));
  // AURA answers about both without an error, and does not invent figures for a subject that has not started.
  for (const question of [`can I miss Machine Design ${x.tag} tomorrow`, "how many classes can I miss"]) {
    const said = JSON.stringify(await attendanceAnswer(student(0), "q=1", question));
    assert.ok(!/undefined|NaN|null%/.test(said), said);
  }
  // A teacher cannot record a class of a subject whose semester has not started; the old subject still can (below).
  await rejects(() => recordHeldClass(teacher(0), { offering: fresh.id, date: day(-1), start: "12:00", end: "12:50" }), /belongs to the next semester, which starts on/);
});

test("the new week begins on the new semester's first day and leaves the old term's last classes alone", async () => {
  const fresh = (await classSubjects(hod, x.sections[0]))!.subjects.find(s => s.teachers.length)!;
  const state = async (offering: string) => (await owner.query(`SELECT state,to_char(lower(slot) AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day FROM class_session
    WHERE institution_id=$1 AND offering_id=$2 AND lower(slot)>now() ORDER BY slot`, [i, offering])).rows as { state: string; day: string }[];
  const before = await state(x.offerings[0]);
  // On the grid: a full 16 weeks from the first day, not from today.
  await saveSlot(hod, { section: x.sections[0], day: 3, period: 0, span: 1, offering: fresh.id, faculty: x.teachers[0] });
  await publishSection(hod, { section: x.sections[0] });
  const week = await state(fresh.id);
  assert.ok(week.every(c => c.state === "published" && c.day >= day(30)), JSON.stringify(week[0]));
  assert.ok(week.length >= 14, `${week.length} classes`);
  // From a file: it replaces that new week and nothing of the old term.
  const cell = { day: 4, slot: 0, span: 1, entries: [{ text: "", subject: fresh.id, teacher: x.teachers[0], batch: "", room: "", skip: false, teacherHint: "" }] };
  const saved = (await saveUpload(hod, { section: x.sections[0], draft: { version: 1, fileName: "new.xlsx", tables: ["Week"], table: 0, periods: defaultPeriods, filePeriods: null, useFilePeriods: false,
    cells: [cell], subjects: [], batches: [], room: "", notes: [] } }))!;
  assert.equal(saved.cancelled, week.length);
  assert.deepEqual(await state(x.offerings[0]), before, "tomorrow's class of the old term is still on");
  assert.equal((await nextClass(student(0)))?.offering_id, x.offerings[0]);
  assert.ok((await state(fresh.id)).filter(c => c.state === "published").every(c => c.day >= day(30)));
  assert.match((await moveRecord(hod, x.sections[0]))!.no_undo!, /classes on the timetable/);
  await undoUpload(hod, { upload: saved.upload });
  assert.deepEqual(await state(x.offerings[0]), before);
  await owner.query("DELETE FROM timetable_upload WHERE id=$1", [saved.upload]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND offering_id=$2", [i, fresh.id]);
});

test("the old term keeps working for the student, the teacher, the HOD and the office", async () => {
  const [me, t] = [student(0), teacher(0)];
  // Attendance: the class still to hold, a correction of the one held, the correction request and what each side sees.
  assert.equal((await corrections(t)).find(c => c.id === old.correction)?.status, "submitted");
  assert.equal((await departmentCorrections(hod)).find(c => c.offering === x.offerings[0])?.open, 1);
  await decideCorrection(t, { correction: old.correction, decision: "accept", reason: "Register checked" });
  assert.equal((await corrections(me)).find(c => c.id === old.correction)?.status, "accepted");
  assert.deepEqual((await attendanceSummary(me)).map(r => [r.offering_id, r.present, r.recorded]), [[x.offerings[0], 1, 1]]);
  const late = await requestCorrection(student(1), { session: old.session, reason: "Also there" });
  await decideCorrection(t, { correction: late, decision: "decline", reason: "Not on the register" });
  // An old class held but not recorded before the move can still be recorded.
  const forgotten = await recordHeldClass(t, { offering: x.offerings[0], date: day(-1), start: "11:00", end: "11:50" });
  await changeClass(t, { operation: "attendance", session: forgotten.session, revision: 0, reason: "", marks: x.students[0].map(s => ({ student: s, status: "present" })) });
  // Assignment: hand in, grade, read the result.
  await submitAssignment(student(2), old.assignment, randomUUID(), "Late but fine", null);
  assert.equal((await submissions(t, old.assignment)).length, 2);
  await updateGrade(t, { assignment: old.assignment, submission: old.submission, expected: 0, expectedDraft: false, marks: 8, feedback: "Good", publish: false });
  await updateGrade(t, { assignment: old.assignment, submission: old.submission, expected: 1, expectedDraft: true, publish: true });
  assert.ok((await assignments(me)).some(a => a.id === old.assignment));
  // Internal marks: the draft from before the move is published after it, then corrected with a reason.
  await publishAssessment(t, { assessment: old.assessment, confirm: "yes" });
  await saveMarks(t, { assessment: old.assessment, entries: [{ student: me.account, value: "24", was: "20" }], reason: "Re-totalled" });
  assert.equal((await ownMarks(me)).find(c => c.offering_id === x.offerings[0])?.items[0].marks, 24);
  assert.equal((await teacherGrid(t, x.offerings[0]))?.students.length, 6);
  assert.equal((await teachingCourses(t))[0].offering_id, x.offerings[0], "the running term is offered first");
  assert.ok((await departmentMarks(hod)).some(c => c.offering_id === x.offerings[0]));
  assert.ok((await courseFileOfferings(hod)).some(c => c.offering_id === x.offerings[0]));
  // Exam eligibility for the student, the teacher and the HOD, with the detained student still on the list.
  for (const [scope, read] of [[me, ownEligibility], [t, eligibilityCourses], [hod, eligibilityCourses]] as const) {
    const course = (await read(scope)).find(c => c.offering_id === x.offerings[0])!;
    assert.equal(course.rows.length, scope === me ? 1 : 6);
  }
  // Exam: registration, the seating plan is published after the move and every student of the old class has a seat.
  await recordRegistration(admin, { sitting: old.exam, students: x.students[0], status: "registered" });
  const revision = (await owner.query("SELECT revision FROM exam_seating_plan WHERE id=$1", [old.plan])).rows[0].revision;
  await publishSeating(head, { plan: old.plan, revision });
  for (const n of [0, 4]) assert.equal((await mySeats(student(n))).filter(s => s.sitting_id === old.exam).length, 1, `student ${n} has a seat`);
  assert.ok((await exams(me)).some(e => e.id === old.exam));
  // The HOD can still change who teaches an old subject, for example when its teacher leaves in January.
  await setSubjectTeachers(hod, { offering: x.offerings[0], teachers: [x.teachers[0], x.teachers[2]] });
  assert.ok((await teachingCourses(teacher(2))).some(c => c.offering_id === x.offerings[0]));
  assert.ok((await classSubjects(hod, x.sections[0]))!.earlier.some(s => s.id === x.offerings[0]), "and finds it on Class subjects");
});

test("a second class joins the same term with the first one's subjects; both stay apart from other classes", async () => {
  assert.ok((await openTerms(hod)).some(t => t.name === term && t.first_day === day(30)));
  const raw = input({ section: x.sections[1], subjects: "", copyFrom: x.sections[0], semester: "" as unknown as null });
  const plan = await move(hod, raw);
  assert.deepEqual([plan.classes[0].new_term, plan.classes[0].subjects.map(s => [s.known, s.teachers.length]), plan.classes[0].semester], [false, [[true, 0], [true, 0]], null]);
  assert.equal(await count("academic_term WHERE institution_id=$1 AND name=$2", [i, term]), 1);
  assert.equal(await count("person_detail WHERE institution_id=$1 AND account_id=ANY($2) AND semester=5", [i, x.students[1]]), 6, "no semester was given, so no profile changed");
});

test("undo puts a class back while nothing is recorded, and says why not afterwards", async () => {
  const { id } = (await moveRecord(hod, x.sections[1]))!;
  await rejects(() => undoMove(otherHod, { move: id }), /unavailable|out of date|can do this/);
  await rejects(() => undoMove({ ...admin, institution: f.otherInstitution }, { move: id }), /already undone|out of date|can do this/);
  assert.deepEqual(await undoMove(hod, { move: id }), { section: `Fictional section ${x.tag} 2`, restored: 3, taken: 0 });
  await rejects(() => undoMove(hod, { move: id }), /already undone/);
  assert.equal((await classSubjects(hod, x.sections[1]))!.section.term, f.term);
  assert.equal(await count("class_session WHERE institution_id=$1 AND offering_id=$2 AND state='published' AND lower(slot)>now()", [i, x.offerings[1]]), 4);
  assert.deepEqual((await offerings(student(0, 1))).map(o => [o.id, o.phase]), [[x.offerings[1], "current"]]);
  // It can be moved again, into the same term; a subject retired by a move comes back with an undo, and so does the semester.
  await move(hod, input({ section: x.sections[1], subjects: "", copyFrom: x.sections[0], retire: [x.offerings[1]] }));
  assert.equal(await count("person_detail WHERE institution_id=$1 AND account_id=ANY($2) AND semester=6", [i, x.students[1]]), 6);
  // Retired with the move, but taught until the new semester's first day: still one of their subjects now.
  const [running] = await offerings(student(0, 1));
  assert.deepEqual([running.id, running.retired, running.phase], [x.offerings[1], false, "current"]);
  assert.equal(await count("offering WHERE institution_id=$1 AND id=$2 AND retired_at IS NOT NULL", [i, x.offerings[1]]), 1);
  await undoMove(admin, { move: (await moveRecord(admin, x.sections[1]))!.id });
  assert.equal(await count("person_detail WHERE institution_id=$1 AND account_id=ANY($2) AND semester=5", [i, x.students[1]]), 6);
  assert.equal((await offerings(student(0, 1)))[0].retired, false);
  // Anything recorded on a new subject stops it.
  const first = (await moveRecord(hod, x.sections[0]))!, fresh = (await classSubjects(hod, x.sections[0]))!.subjects.find(s => s.teachers.length)!;
  const work = await createAssignment(teacher(0), { offering: fresh.id, title: "Early reading", description: "Read", deadline: at(40, 9), marks: 5, file: null });
  assert.match((await moveRecord(hod, x.sections[0]))!.no_undo!, /already has 1 assignment, so the move can.t be undone/);
  await rejects(() => undoMove(hod, { move: first.id }), /already has 1 assignment/);
  await owner.query("DELETE FROM assignment WHERE id=$1", [work]);
  // The database keeps the rule by itself, and nobody but these two functions can delete a subject.
  await assert.rejects(db.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, fresh.id]), /permission denied/);
});

test("undo keeps an old class away when its time is taken now", async () => {
  await move(hod, input({ section: x.sections[1], subjects: "", copyFrom: x.sections[0] }));
  // Room 3, where the second class met on its cancelled days, is given to another class for one of them.
  await owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT institution_id,gen_random_uuid(),$3,$4,$5,room_id,slot,'published',$5,now() FROM class_session WHERE institution_id=$1 AND offering_id=$2 AND state='cancelled' ORDER BY slot LIMIT 1`,
  [i, x.offerings[1], f.offering, f.section, x.teachers[2]]);
  const back = await undoMove(hod, { move: (await moveRecord(hod, x.sections[1]))!.id });
  assert.deepEqual([back.restored, back.taken], [0, 3]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND faculty_id=$2", [i, x.teachers[2]]);
});

test("late joiners land in the new term; a waiting request from before the move does too", async () => {
  const joiner = async (name: string) => { const id = randomUUID(); await owner.query('INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)', [id, name, `${id}@nexus.example.invalid`]); return id; };
  const early = await joiner(`Early asker ${x.tag}`);
  const request = await requestToJoin({ id: early, email: `${early}@nexus.example.invalid`, emailVerified: true, name: "Early asker" }, { institution: i, name: "Early asker", usn: `EA${x.tag.toUpperCase()}1`, semester: 5, section: x.sections[1] });
  const plan = await move(hod, input({ section: x.sections[1], subjects: "", copyFrom: x.sections[0] }));
  assert.equal(plan.classes[0].waiting, 1, "the preview says a student is waiting for approval");
  // Approved in the same moment as the move: either the move sees the new student and asks to look again, or the student joins the new term.
  await undoMove(hod, { move: (await moveRecord(hod, x.sections[1]))!.id });
  const racer = await joiner(`Same moment ${x.tag}`);
  const racing = await requestToJoin({ id: racer, email: `${racer}@nexus.example.invalid`, emailVerified: true, name: "Same moment" }, { institution: i, name: "Same moment", usn: `SM${x.tag.toUpperCase()}1`, semester: 5, section: x.sections[1] });
  const again = input({ section: x.sections[1], subjects: "", copyFrom: x.sections[0] }), { seen } = await previewMove(hod, again);
  const [moving, approving] = await Promise.allSettled([moveClasses(hod, again, seen), decideJoinRequests(admin, { requests: [racing], decision: "approved" })]);
  assert.equal(approving.status, "fulfilled");
  const landed = (await offerings({ institution: i, account: racer, role: "student" })).map(o => o.term);
  if (moving.status === "fulfilled") assert.ok(landed.length === 2 && landed.every(t => t === term), landed.join());
  else { assert.match(moving.reason.message, /Something changed/); assert.equal(landed.length, 1); await move(hod, again); }
  await owner.query("UPDATE student_admission SET revoked_at=now() WHERE institution_id=$1 AND email=$2", [i, `${racer}@nexus.example.invalid`]);
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, racer]);
  await decideJoinRequests(admin, { requests: [request], decision: "approved" });
  const mine = await offerings({ institution: i, account: early, role: "student" });
  assert.deepEqual(mine.map(o => [o.term, o.phase]), [[term, "next"], [term, "next"]]);
  assert.equal((await owner.query("SELECT semester FROM person_detail WHERE institution_id=$1 AND account_id=$2", [i, early])).rows[0].semester, 6, "typed 5 before the class moved");
  const late = await joiner(`Late joiner ${x.tag}`), option = (await joinOptions(i)).find(o => o.section_id === x.sections[1])!;
  await transaction(client => admitStudent(client, { institution: i, account: late, email: `${late}@nexus.example.invalid`, section: x.sections[1], term: option.term_id, approvedBy: admin.account, usn: `LJ${x.tag.toUpperCase()}1`, semester: 6, phone: null }));
  assert.ok((await offerings({ institution: i, account: late, role: "student" })).every(o => o.term === term));
  assert.match((await moveRecord(hod, x.sections[1]))!.no_undo!, /2 students who joined after the move/);
  // A subject added later reaches the class and the late joiners, but nobody who was left out.
  const { offering } = await addSubject(hod, { section: x.sections[0], name: `Open elective ${x.tag}`, teachers: [] });
  assert.equal(await count("roster WHERE institution_id=$1 AND offering_id=$2 AND ended_at IS NULL", [i, offering]), 5);
  assert.equal(await count("roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, offering, x.students[0][4]]), 0);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=ANY($2)", [i, [early, late, racer]]);
});

test("a student left out can be brought along later, and one who moved can be taken out with a reason", async () => {
  const { id } = (await moveRecord(hod, x.sections[0]))!;
  const change = (n: number, outcome: string, extra = {}) => ({ move: id, student: x.students[0][n], outcome, ...extra });
  await rejects(() => placeStudent(otherHod, change(4, "moved")), /unavailable|out of date|can do this/);
  await rejects(() => placeStudent(hod, change(1, "left_out", { reason: "other" })), /Write the reason/);
  await placeStudent(hod, change(4, "moved"));
  await rejects(() => placeStudent(hod, change(4, "moved")), /already changed/);
  assert.equal((await offerings(student(4))).filter(o => o.phase === "next").length, 3);
  await placeStudent(hod, change(4, "left_out", { reason: "detained" }));
  assert.deepEqual((await offerings(student(4))).map(o => o.id), [x.offerings[0]], "back in the old class only");
  assert.deepEqual((await studentRecord(admin, x.students[0][4]))!.history.map(h => h.new_value), ["5", "6"]);
  assert.deepEqual((await moveRecord(hod, x.sections[0]))!.left_out.map(s => s.id), [x.students[0][4]]);
});

test("after the first day: the new semester is what every page shows first, old records stay within reach", async () => {
  await owner.query("UPDATE semester_move SET last_day=$3,first_day=$4 WHERE institution_id=$1 AND section_id=$2 AND undone_at IS NULL", [i, x.sections[0], day(-1), day(0)]);
  const me = student(0), t = teacher(0);
  assert.deepEqual((await offerings(me)).map(o => o.phase), ["current", "current", "current", "earlier"]);
  assert.ok((await academicSnapshot(me, "Asia/Kolkata"))!.subjects.every(s => s.id !== x.offerings[0]));
  assert.deepEqual((await studentInsights(me))!.subjects, [], "last semester's attendance is not this semester's");
  assert.equal((await teachingCourses(t)).at(-1)!.offering_id, x.offerings[0]);
  assert.ok((await ownEligibility(me)).some(c => c.offering_id === x.offerings[0] && c.phase === "earlier"));
  assert.ok((await ownMarks(me)).some(c => c.offering_id === x.offerings[0] && c.items.length === 1));
  await saveMarks(t, { assessment: old.assessment, entries: [{ student: me.account, value: "25", was: "24" }], reason: "Moderation" });
  assert.equal((await mySeats(me)).filter(s => s.sitting_id === old.exam).length, 1);
  assert.deepEqual((await departmentFaculty(hod)).find(w => w.account === t.account)!.offerings, [`Power Systems ${x.tag} · Fictional section ${x.tag} 1`], "the teaching load is this semester's");
  assert.deepEqual(await semesterNotes(me), { notes: [], unplaced: false });
  assert.deepEqual(await semesterNotes(student(4)), { notes: [], unplaced: true }, "a student without a class is told so");
  const paper = (n: number, kind: string) => certificatePreview(admin, { student: x.students[0][n], kind }).then(c => c.body);
  assert.ok(!(await paper(0, "bonafide")).includes("Term 1") && (await paper(0, "bonafide")).includes(term), "enrolled in the semester that runs now");
  assert.match(await paper(0, "attendance"), new RegExp(`Fictional course ${x.tag} 1.*: 2 of 2 classes`), "with the old term's attendance on record");
  assert.match(await paper(4, "bonafide"), /Term 1/, "a student without a new class keeps the old one on paper");
  // The class can hold and record its new subject today.
  const fresh = (await classSubjects(hod, x.sections[0]))!.subjects.find(s => s.teachers.length)!;
  const grid = (await sectionGrid(hod, x.sections[0]))!;
  assert.ok(!grid.offerings.some(o => o.id === x.offerings[0]) && grid.offerings.some(o => o.id === fresh.id && o.phase === "current"));
  assert.ok(await timetable(me, day(0), 1));
  // And it can move on again; the first move is then closed for changes.
  const first = (await moveRecord(hod, x.sections[0]))!;
  await move(hod, input({ from: (await classSubjects(hod, x.sections[0]))!.section.term, semester: 6, subjects: `Third semester subject ${x.tag}` }, { lastDay: day(100), firstDay: day(130), term: `Odd term ${x.tag}` }));
  await rejects(() => undoMove(hod, { move: first.id }), /has moved on again/);
  assert.deepEqual((await offerings(me)).map(o => o.phase).sort(), ["current", "current", "current", "earlier", "next"]);
});
