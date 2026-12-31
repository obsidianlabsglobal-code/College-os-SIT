// covers: SA-016, SA-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { recordRegistration } from "../lib/exams";
import { assess, condonationQueue, decideCondonation, eligibilityCourses, eligibilityRules, eligibilitySheet, freezeEligibility, menteeEligibility,
  needsList, ownEligibility, requestCondonation, reviewCondonation, saveEligibilityRule, standing } from "../lib/see-eligibility";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const scheme = randomUUID(), term = randomUUID(), course = randomUUID(), offering = randomUUID(), room = randomUUID(), sitting = randomUUID();
const sessions: string[] = [];
let absentDay = "";
const rejects = (run: () => Promise<unknown>, pattern?: RegExp, message?: string) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)), message);
const rule = { cie_max_marks: 50, cie_min_percent: 40, attendance_min_percent: 85, condonation_floor_percent: 75 };
const me = (alias: string) => as.get(alias)!;
async function ended<T>(alias: string, run: () => Promise<T>) {
  const { account, role } = me(alias);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role=$3", [f.institution, account, role]);
  try { return await run(); } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role=$3", [f.institution, account, role]);
  }
}
const row = async (alias: string, who = alias) => (await eligibilityCourses(me("hod"))).find(c => c.offering_id === offering)!.rows.find(r => r.student_id === me(who).account)!;

/** A conducted class `days` ago with these marks. */
async function held(days: number, marks: Record<string, "present" | "absent">) {
  const session = randomUUID();
  sessions.push(session);
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(date_trunc('day',now())-make_interval(days=>$7)+interval '300 minutes'+make_interval(mins=>$8),
      date_trunc('day',now())-make_interval(days=>$7)+interval '305 minutes'+make_interval(mins=>$8),'[)'),'conducted',$9,now())`,
  [f.institution, session, offering, f.section, me("faculty").account, room, days, sessions.length * 7, me("admin").account]);
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [f.institution, session, me("faculty").account]);
  for (const [alias, status] of Object.entries(marks)) await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)",
    [f.institution, session, me(alias).account, status]);
}

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [user] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: user.id, role, institution: alias === "tenant" ? f.otherInstitution : f.institution });
  }
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,'Fictional Eligibility Scheme')", [f.institution, scheme]);
  await owner.query("INSERT INTO academic_term (institution_id,id,scheme_id,name) VALUES ($1,$2,$3,'Fictional Term')", [f.institution, term, scheme]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,'Fictional Basic Electrical Engineering')", [f.institution, course, f.department]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [f.institution, offering, course, f.section, term]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'student'),($1,$2,$5,'faculty')",
    [f.institution, offering, me("student").account, me("outsider").account, me("faculty").account]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [f.institution, room, `SEE room ${room.slice(0, 6)}`]);
  // Student: 8 of 10 present (80%, inside the 75–85% band). Outsider: 9 of 10 (90%).
  for (let d = 1; d <= 10; d++) await held(d, { student: d <= 2 ? "absent" : "present", outsider: d === 1 ? "absent" : "present" });
  absentDay = (await owner.query<{ d: string }>("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date - 2,'YYYY-MM-DD') AS d")).rows[0].d;
  const { rows: [ia] } = await owner.query<{ id: string }>(`INSERT INTO internal_assessment (institution_id,offering_id,name,max_marks,created_by,published_by,published_at)
    VALUES ($1,$2,'IA-1',30,$3,$3,now()) RETURNING id`, [f.institution, offering, me("faculty").account]);
  await owner.query("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,recorded_by) VALUES ($1,$2,$3,1,20,$5),($1,$2,$4,1,10,$5)",
    [f.institution, ia.id, me("student").account, me("outsider").account, me("faculty").account]);
  const minute = Math.floor(Math.random() * 500000);
  await owner.query(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,source,state,created_by,published_at)
    VALUES ($1,$2,$3,$4,'external','Fictional SEE',tstzrange(timestamptz '2031-01-01'+make_interval(mins=>$5),timestamptz '2031-01-01'+make_interval(mins=>$5+60)),$6,$7,
      'Fictional university timetable','published',$8,now())`, [f.institution, sitting, offering, f.section, minute, room, me("faculty").account, me("admin").account]);
});

after(async () => {
  try {
    const i = f.institution;
    await owner.query("DELETE FROM exam_registration WHERE institution_id=$1 AND sitting_id=$2", [i, sitting]);
    await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=$2", [i, sitting]);
    await owner.query("DELETE FROM see_eligibility_entry WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM see_eligibility_freeze WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM attendance_condonation WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2", [i, scheme]);
    await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND reason='Fictional SEE exception'", [i]);
    await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND mentor_id=$3", [i, me("student").account, me("replacement").account]);
    await owner.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2)", [i, offering]);
    await owner.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [i, sessions]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2::uuid[])", [i, sessions]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, sessions]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, offering]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, offering]);
    await owner.query("DELETE FROM course WHERE institution_id=$1 AND id=$2", [i, course]);
    await owner.query("DELETE FROM academic_term WHERE institution_id=$1 AND id=$2", [i, term]);
    await owner.query("DELETE FROM academic_scheme WHERE institution_id=$1 AND id=$2", [i, scheme]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

test("the verdict in plain words for every case", () => {
  assert.deepEqual(assess(60, 9, 10, rule, null), { attendance: 90, status: "eligible", reason: "Eligible", next: "Nothing to do. Keep attending your classes." });
  assert.equal(assess(60, 85, 100, rule, null).status, "eligible", "exactly the minimum is enough");
  const band = assess(60, 8, 10, rule, null);
  assert.equal(band.status, "condonable");
  assert.equal(band.reason, "Condonation possible: attendance is 80%, below the 85% needed but within the 75–85% condonation band");
  assert.match(band.next, /Ask for condonation/);
  assert.match(assess(60, 8, 10, rule, "requested").next, /waiting for the department head/);
  assert.match(assess(60, 8, 10, rule, "recommended").next, /principal decides next/);
  assert.deepEqual(assess(60, 8, 10, rule, "approved").status, "eligible");
  assert.equal(assess(60, 8, 10, rule, "approved").reason, "Eligible after condonation (attendance 80%)");
  assert.equal(assess(60, 8, 10, rule, "declined").status, "not_eligible");
  assert.equal(assess(60, 72, 100, rule, null).reason, "Not yet: attendance is 72%, below the 75% needed even with condonation");
  assert.equal(assess(60, 72, 100, { ...rule, condonation_floor_percent: 85 }, null).reason, "Not yet: attendance is 72%, below the 85% needed", "no band");
  assert.equal(assess(30, 9, 10, rule, null).reason, "Not yet: internal marks are 30%, below the 40% needed");
  assert.match(assess(30, 9, 10, rule, null).next, /course teacher/);
  assert.equal(assess(30, 8, 10, rule, "approved").status, "not_eligible", "condonation does not cover low internal marks");
  assert.equal(assess(null, 0, 0, rule, null).reason, "Not yet: no internal marks are published yet, and no attendance is recorded yet");
  // No marks yet is no verdict against the student: the word says what is missing, the verdict itself stays.
  const row = (cie: number | null, present: number, counted: number) => { const v = assess(cie, present, counted, rule, null); return { status: v.status, cie_percent: cie, present, counted, next: v.next }; };
  assert.deepEqual([row(null, 8, 9).status, standing(row(null, 8, 9), rule), row(null, 8, 9).next], ["not_eligible", "Marks not published yet", "Nothing to do now. Check again once your teacher publishes the internal marks."]);
  assert.deepEqual([standing(row(null, 0, 0), rule), standing(row(null, 8, 10), rule)], ["Marks not published yet", "Marks not published yet"]);
  assert.match(row(null, 8, 10).next, /about your attendance/);
  assert.equal(standing(row(null, 7, 10), rule), "Not eligible", "attendance below what can be condoned speaks for itself");
  assert.equal(standing(row(null, 8, 9), rule, true), "Not eligible", "a frozen list is final");
  assert.deepEqual([standing(row(30, 9, 10), rule), standing(row(60, 9, 10), rule), standing({ status: null, cie_percent: null, present: 0, counted: 0 }, null)], ["Not eligible", "Eligible", "Not assessed yet"]);
});

test("the office or a department head sets a scheme's values as revisions; others cannot", async () => {
  const values = { scheme, revision: 0, cie_max_marks: 50, cie_min_percent: 40, attendance_min_percent: 85, condonation_floor_percent: 75 };
  for (const alias of ["student", "faculty", "principal"]) await rejects(() => saveEligibilityRule(me(alias), values), /unavailable|out of date|can do this/);
  await rejects(() => saveEligibilityRule(me("tenant"), values), /unavailable|out of date|can do this/);
  await rejects(() => saveEligibilityRule({ ...me("admin"), institution: f.otherInstitution }, values), /unavailable|out of date|can do this/, "another college");
  await ended("admin", () => rejects(() => saveEligibilityRule(me("admin"), values), /unavailable|out of date|can do this/));
  await rejects(() => saveEligibilityRule(me("admin"), { ...values, condonation_floor_percent: 90 }), /condonation band/);
  await rejects(() => saveEligibilityRule(me("admin"), { ...values, confirmed: "yes" }), /source/);
  await saveEligibilityRule(me("admin"), { ...values, attendance_min_percent: 80 });
  await rejects(() => saveEligibilityRule(me("hod"), values), /changed/, "a stale revision");
  await saveEligibilityRule(me("hod"), { ...values, revision: 1 });
  const read = (await eligibilityRules(me("principal")))!;
  assert.equal(read.editable, false);
  const mine = read.schemes.find(s => s.id === scheme)!.rule!;
  assert.deepEqual([mine.revision, mine.attendance_min_percent, mine.confirmed], [2, 85, false], "unconfirmed until a source is recorded");
  assert.equal(await eligibilityRules(me("student")), null);
  const { rows: [event] } = await owner.query("SELECT action,revision,subject_id FROM audit_event WHERE entity_id=$1 ORDER BY id DESC LIMIT 1", [scheme]);
  assert.deepEqual(event, { action: "see_eligibility.rule_saved", revision: 2, subject_id: null });
});

test("the read model: CIE scaled to the scheme maximum, attendance after approved exceptions, each reader in scope", async () => {
  const student = await row("student"), outsider = await row("outsider");
  assert.deepEqual([student.cie_percent, student.cie_scaled, student.attendance_percent, student.status], [66.7, 33.4, 80, "condonable"]);
  assert.deepEqual([outsider.cie_percent, outsider.attendance_percent, outsider.status], [33.3, 90, "not_eligible"]);
  assert.equal(outsider.reason, "Not yet: internal marks are 33.3%, below the 40% needed");
  // An approved medical exception covering one absence leaves it out: 8 of 9.
  const exception = randomUUID();
  await owner.query(`INSERT INTO attendance_exception (institution_id,id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3,$4::date,$4::date,'medical','Fictional SEE exception','approved',$5,now(),'Fictional')`, [f.institution, exception, me("student").account, absentDay, me("hod").account]);
  const excused = await row("student");
  assert.deepEqual([excused.excused, excused.attendance_percent, excused.status], [1, 88.9, "eligible"]);
  await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id=$2", [f.institution, exception]);

  assert.deepEqual((await eligibilityCourses(me("faculty"))).find(c => c.offering_id === offering)!.rows.length, 2, "the teacher sees their class");
  assert.ok(!(await eligibilityCourses(me("replacement"))).some(c => c.offering_id === offering), "a teacher outside the class sees nothing");
  await ended("faculty", async () => assert.ok(!(await eligibilityCourses(me("faculty"))).some(c => c.offering_id === offering), "ended membership"));
  assert.deepEqual(await eligibilityCourses(me("tenant")), [], "students do not get the class list");
  assert.ok(!(await eligibilityCourses({ ...me("hod"), institution: f.otherInstitution })).some(c => c.offering_id === offering), "another college");
  const own = (await ownEligibility(me("student"))).find(c => c.offering_id === offering)!;
  assert.deepEqual(own.rows.map(r => r.student_id), [me("student").account], "a student sees only themself");
  assert.deepEqual(await ownEligibility(me("faculty")), []);
});

test("one list of the students who are short, by subject, for the department head and the subject's teacher", async () => {
  const mine = async (alias: string) => needsList(await eligibilityCourses(me(alias))).courses.find(c => c.offering_id === offering);
  for (const alias of ["hod", "faculty"]) {
    const list = (await mine(alias))!;
    assert.deepEqual(new Map(list.rows.map(r => [r.student_id, [r.internal, r.attendance, r.condonable]])), new Map([[me("student").account, [false, true, true]], [me("outsider").account, [true, false, false]]]), alias);
  }
  for (const alias of ["student", "principal", "admin", "replacement", "tenant"]) assert.equal(await mine(alias), undefined, `${alias} reads no list`);
  assert.equal(needsList(await eligibilityCourses({ ...me("hod"), institution: f.otherInstitution })).courses.length, 0, "another college");
  // The verdicts are the subject's own: eligible, still waiting for marks, no values set, and an earlier semester are not on it.
  const [course] = (await eligibilityCourses(me("hod"))).filter(c => c.offering_id === offering), [one] = course.rows;
  const list = (change: Partial<typeof course>, row: Partial<typeof one> = {}) => needsList([{ ...course, rows: [{ ...one, ...row }], ...change }]);
  assert.equal(list({}, { status: "eligible" }).courses.length, 0);
  assert.equal(list({}, { status: "not_eligible", cie_percent: null, present: 9, counted: 10 }).courses.length, 0, "only the marks are missing");
  assert.equal(list({ frozen: { at: new Date(), by: "x" } }, { status: "not_eligible", cie_percent: null, present: 9, counted: 10 }).courses.length, 1, "a frozen list is final");
  assert.deepEqual([list({ rule: null }).courses.length, list({ rule: null }).unset], [0, 1]);
  assert.equal(list({ phase: "earlier" }).courses.length, 0);
});

test("condonation: the student or their mentor asks, the department head recommends, the principal decides", async () => {
  const ask = { offering, reason: "Fictional family emergency" };
  await rejects(() => requestCondonation(me("outsider"), ask), /condonation band/, "not in the band");
  await rejects(() => requestCondonation(me("replacement"), { ...ask, student: me("student").account }), /unavailable|out of date|can do this/, "not their mentor");
  await rejects(() => requestCondonation(me("hod"), { ...ask, student: me("student").account }), /unavailable|out of date|can do this/, "wrong role");
  await rejects(() => requestCondonation({ ...me("student"), institution: f.otherInstitution }, ask), /unavailable|out of date|can do this/, "another college");
  await ended("student", () => rejects(() => requestCondonation(me("student"), ask), /unavailable|out of date|can do this/));
  await owner.query("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$4)",
    [f.institution, me("replacement").account, me("student").account, me("admin").account]);
  assert.ok((await menteeEligibility(me("replacement"))).some(r => r.offering_id === offering && r.status === "condonable"), "the mentor sees the mentee's course");
  const id = await requestCondonation(me("replacement"), { ...ask, student: me("student").account });
  await rejects(() => requestCondonation(me("student"), ask), /no request is open/, "one open request");
  assert.equal((await row("student")).status, "condonable");

  await rejects(() => decideCondonation(me("principal"), { condonation: id, decision: "approve", reason: "Fictional" }), /not reviewed/);
  for (const alias of ["faculty", "student", "admin", "principal"]) await rejects(() => reviewCondonation(me(alias), { condonation: id, decision: "recommend", reason: "Fictional" }), /unavailable|out of date|can do this/);
  await rejects(() => reviewCondonation({ ...me("hod"), institution: f.otherInstitution }, { condonation: id, decision: "recommend", reason: "x" }), /unavailable|out of date|can do this/);
  await ended("hod", () => rejects(() => reviewCondonation(me("hod"), { condonation: id, decision: "recommend", reason: "x" }), /unavailable|out of date|can do this/));
  await rejects(() => reviewCondonation(me("hod"), { condonation: id, decision: "recommend", reason: "" }));
  assert.ok((await condonationQueue(me("hod"))).some(q => q.id === id && q.requester_role === "mentor"));
  await reviewCondonation(me("hod"), { condonation: id, decision: "recommend", reason: "Fictional: documents seen" });
  assert.ok((await condonationQueue(me("principal"))).some(q => q.id === id && q.state === "recommended"));
  await rejects(() => decideCondonation(me("hod"), { condonation: id, decision: "approve", reason: "x" }), /unavailable|out of date|can do this/);
  await ended("principal", () => rejects(() => decideCondonation(me("principal"), { condonation: id, decision: "approve", reason: "x" }), /unavailable|out of date|can do this/));
  await decideCondonation(me("principal"), { condonation: id, decision: "approve", reason: "Fictional: approved" });
  const after = await row("student");
  assert.deepEqual([after.status, after.reason], ["eligible", "Eligible after condonation (attendance 80%)"]);
  const { rows: events } = await owner.query("SELECT action,subject_id FROM audit_event WHERE entity_id=$1 ORDER BY id", [id]);
  assert.deepEqual(events.map(e => e.action), ["condonation.requested", "condonation.recommended", "condonation.approved"]);
  assert.ok(events.every(e => e.subject_id === me("student").account), "metadata only: the student id, no reason text");
});

test("the department head freezes the list once; not-eligible students are recorded through the exam service", async () => {
  await rejects(() => freezeEligibility(me("faculty"), { offering, confirm: "yes" }), /unavailable|out of date|can do this/);
  await rejects(() => freezeEligibility({ ...me("hod"), institution: f.otherInstitution }, { offering, confirm: "yes" }), /unavailable|out of date|can do this/);
  await ended("hod", () => rejects(() => freezeEligibility(me("hod"), { offering, confirm: "yes" }), /unavailable|out of date|can do this/));
  await rejects(() => freezeEligibility(me("hod"), { offering }));
  assert.deepEqual(await freezeEligibility(me("hod"), { offering, confirm: "yes" }), { eligible: 1, notEligible: 1, sittings: 1 });
  await rejects(() => freezeEligibility(me("hod"), { offering, confirm: "yes" }), /already frozen/);
  const { rows: registrations } = await owner.query("SELECT student_id,status,note FROM exam_registration WHERE sitting_id=$1", [sitting]);
  assert.deepEqual(registrations, [{ student_id: me("outsider").account, status: "not_eligible", note: "Not yet: internal marks are 33.3%, below the 40% needed" }]);
  await rejects(() => recordRegistration(me("admin"), { sitting, students: [me("outsider").account], status: "hall_ticket" }), /not eligible when the department head froze/);
  assert.equal(await recordRegistration(me("admin"), { sitting, students: [me("student").account], status: "registered" }), 1);
  await rejects(() => requestCondonation(me("outsider"), { offering, reason: "Late" }), /already frozen/);
  const frozen = (await ownEligibility(me("outsider"))).find(c => c.offering_id === offering)!;
  assert.ok(frozen.frozen);
  assert.deepEqual([frozen.rows[0].status, frozen.rows[0].next], ["not_eligible", "The list is final. Talk to your department head if you think it is wrong."]);
  const { rows: [event] } = await owner.query("SELECT action,revision FROM audit_event WHERE entity_id=$1 AND action LIKE 'see_eligibility.%' ORDER BY id DESC LIMIT 1", [offering]);
  assert.deepEqual(event, { action: "see_eligibility.frozen", revision: 2 });
});

test("the CSV list is private to the department head and the class's teachers", async () => {
  const sheet = (await eligibilitySheet(me("faculty"), offering))!;
  assert.match(sheet.body, /^Student,USN,Internal marks \(out of 50\),Internal %,Attendance %,Excused absences,Status,Reason,Frozen\r\n/);
  assert.match(sheet.body, /Eligible after condonation/);
  assert.ok(await eligibilitySheet(me("hod"), offering));
  for (const who of [me("student"), me("replacement"), me("principal"), me("tenant"), { ...me("hod"), institution: f.otherInstitution }])
    assert.equal(await eligibilitySheet(who, offering), null);
  assert.equal(await eligibilitySheet(me("hod"), "not-a-uuid"), null);
});
