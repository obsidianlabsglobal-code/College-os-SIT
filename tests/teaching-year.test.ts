import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { academicYearOf, teachingYear, yearLabel, type YearFact } from "../lib/teaching-year";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// A teacher's academic year, counted from the college's own records. Made-up people. 2019 and 2020 hold nothing but what this test puts there.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution: string = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const i = f.institution, tag = randomUUID().slice(0, 6), YEAR = 2019;
const room = randomUUID();
const fact = async (who: Scope, key: YearFact["key"], year = YEAR, teacher = id.get("faculty")!) => (await teachingYear(who, teacher, year))!.facts.find(x => x.key === key)!;
async function lesson(at: string, state: "published" | "conducted" | "cancelled", { teacher = "faculty", present = 0, absent = 0, reason = null as string | null } = {}) {
  const session = randomUUID();
  await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,change_reason)
    SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange($6::timestamptz,$6::timestamptz+interval '1 hour'),$7,$4,now(),$8 FROM offering o WHERE o.institution_id=$1 AND o.id=$3`,
  [i, session, f.offering, id.get(teacher), room, `${at}+05:30`, state, reason]);
  if (state === "conducted") {
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id,reason) VALUES ($1,$2,1,$3,'')", [i, session, id.get(teacher)]);
    for (const [n, who] of ["student", "outsider", "principal", "hod"].entries()) if (n < present + absent)
      await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [i, session, id.get(who), n < present ? "present" : "absent"]);
  }
  return session;
}
const clear = async () => {
  await owner.query("DELETE FROM class_substitution WHERE institution_id=$1 AND session_id IN (SELECT id FROM class_session WHERE institution_id=$1 AND room_id=$2)", [i, room]);
  for (const table of ["class_attendance_mark", "class_attendance_revision"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND session_id IN (SELECT id FROM class_session WHERE institution_id=$1 AND room_id=$2)`, [i, room]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND room_id=$2", [i, room]);
};
before(async () => {
  for (const alias of ["faculty", "replacement", "hod", "student", "outsider", "admin", "principal"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0]?.id);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block')", [i, room, `Year room ${tag}`]);
});
after(async () => {
  await clear();
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
  await Promise.all([db.end(), owner.end()]);
});

test("the academic year turns on 1 June", () => {
  assert.deepEqual(["2026-05-31", "2026-06-01", "2027-01-15", "2027-05-31"].map(academicYearOf), [2025, 2026, 2026, 2026]);
  assert.deepEqual([yearLabel(2026), yearLabel(1999)], ["2026-27", "1999-00"]);
});


test("the teacher, their head and the principal read the year; nobody else learns that it exists", async () => {
  const riya = id.get("faculty")!;
  for (const [alias, role] of [["faculty", "faculty"], ["hod", "hod"], ["principal", "principal"]] as const) assert.equal((await teachingYear(as(alias, role), riya, YEAR))?.facts.length, 12, role);
  for (const [alias, role] of [["replacement", "faculty"], ["student", "student"], ["admin", "admin"], ["admin", "principal"], ["student", "hod"], ["hod", "principal"], ["faculty", "principal"]] as const)
    assert.equal(await teachingYear(as(alias, role), riya, YEAR), null, `${alias} as ${role}`);
  assert.equal(await teachingYear(as("faculty", "faculty", f.otherInstitution), riya, YEAR), null, "another college");
  assert.equal(await teachingYear(as("principal", "principal", f.otherInstitution), riya, YEAR), null, "a principal of here asking there");
  assert.equal(await teachingYear(as("principal", "principal"), id.get("student")!, YEAR), null, "a student has no teaching year");
  for (const year of [1999, 2101, 2019.5, NaN]) assert.equal(await teachingYear(as("faculty", "faculty"), riya, year), null, String(year));
  // A head of another department only once the teacher teaches there or chooses it, and no longer when they are not a teacher any more.
  const other = id.get("replacement")!, hod = as("hod", "hod");
  const { rows: [ended] } = await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM roster WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL", [i, other]);
  assert.equal(ended.n, 0, "the second teacher teaches nothing here");
  assert.equal(await teachingYear(hod, other, YEAR), null);
  try {
    await owner.query("INSERT INTO faculty_profile (institution_id,account_id,department_id) VALUES ($1,$2,$3)", [i, other, f.otherDepartment]);
    assert.equal(await teachingYear(hod, other, YEAR), null, "chose another department");
    await owner.query("UPDATE faculty_profile SET department_id=$3 WHERE institution_id=$1 AND account_id=$2", [i, other, f.department]);
    assert.ok(await teachingYear(hod, other, YEAR), "chose this head's department");
    await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [i, other]);
    assert.equal(await teachingYear(hod, other, YEAR), null, "left the college");
    assert.equal(await teachingYear(as("replacement", "faculty"), other, YEAR), null, "the one who left reads nothing either");
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty'", [i, other]);
    await owner.query("DELETE FROM faculty_profile WHERE institution_id=$1 AND account_id=$2", [i, other]);
  }
});

test("a year with nothing recorded says so for every fact, and shows no zero", async () => {
  const year = (await teachingYear(as("faculty", "faculty"), id.get("faculty")!, YEAR))!;
  for (const x of year.facts) {
    assert.deepEqual([x.value, x.count, x.items], [null, null, []], x.key);
    assert.match(x.basis, /^(No|Nothing|College OS holds no)\b.*\.$/, x.key);
  }
  assert.equal(new Set(year.facts.map(x => x.key)).size, 12);
});

test("classes: held against planned, too few said in words, covers counted for whoever took the class, and the year's two edges", async () => {
  const me = as("faculty", "faculty");
  try {
    // The last evening of May belongs to the year before, the first morning of June to this one, by the college's own clock.
    await lesson("2019-05-31 23:00", "conducted", { present: 1 });
    await lesson("2019-06-01 00:00", "conducted", { present: 1, absent: 1 });
    await lesson("2020-05-31 22:00", "conducted", { present: 2 });
    await lesson("2020-06-01 00:30", "conducted", { absent: 1 });
    assert.equal((await fact(me, "classes_held")).value, "2 of 2 held");
    assert.equal((await fact(me, "classes_held", 2018)).count, 1);
    assert.equal((await fact(me, "classes_held", 2020)).count, 1);
    // Two classes are no share, however good.
    let share = await fact(me, "attendance");
    assert.deepEqual([share.value, share.count], ["Marked for 2 of 2 classes", null]);
    assert.match(share.basis, /^Too few for a fair share/);

    for (const d of [10, 11, 12]) await lesson(`2019-07-${d} 09:00`, "conducted", { present: 1, absent: 1 });
    await lesson("2019-07-13 09:00", "cancelled", { reason: "Power cut" });
    await lesson("2019-07-14 09:00", "cancelled", { reason: "Replaced by an uploaded timetable" });
    share = await fact(me, "attendance");
    assert.deepEqual([share.value, share.count], ["60.0%", 60], "6 present of 10 marks");
    const held = await fact(me, "classes_held");
    assert.deepEqual([held.value, held.count, held.items.map(x => `${x.title}: ${x.detail}`)], ["5 of 6 held", 5, ["Attendance taken: 5 classes", "Cancelled: 1 class"]]);

    // Six more classes without attendance: nobody is told that a class was missed, and the share is no longer given.
    const open: string[] = [];
    for (const d of [15, 16, 17, 18, 19, 20]) open.push(await lesson(`2019-08-${d} 09:00`, "published"));
    share = await fact(me, "attendance");
    assert.deepEqual([share.value, share.count], ["Marked for 5 of 11 classes", null]);
    const few = await fact(me, "classes_held");
    assert.equal(few.value, "Attendance taken in 5 of 11");
    assert.match(few.basis, /6 classes have no attendance here/);
    assert.doesNotMatch(JSON.stringify([few, share]), /missed|not held/i);

    // A colleague takes one of them during approved leave: theirs in the count, not a subject of theirs, and off this teacher's count.
    const taken = open[0], colleague = as("replacement", "faculty");
    const { rows: [leave] } = await owner.query<{ id: string }>(`INSERT INTO staff_leave (institution_id,account_id,department_id,kind,starts_on,ends_on,reason,state,requested_by,hod_by,hod_at,needs_principal) VALUES ($1,$2,$3,'casual','2019-08-15','2019-08-15','Made up','approved',$2,$4,now(),false) RETURNING id`, [i, me.account, f.department, id.get("hod")]);
    try {
      await owner.query("INSERT INTO class_substitution (institution_id,session_id,leave_id,substitute_id,assigned_by) VALUES ($1,$2,$3,$4,$5)", [i, taken, leave.id, colleague.account, id.get("hod")]);
      assert.equal((await fact(me, "classes_held")).value, "5 of 11 held");
      const cover = (await teachingYear(colleague, colleague.account, YEAR))!.facts;
      assert.equal(cover.find(x => x.key === "classes_held")!.value, "Attendance taken in 0 of 1");
      assert.equal(cover.find(x => x.key === "courses")!.value, null, "covering one class is not teaching the subject");
    } finally {
      await owner.query("DELETE FROM class_substitution WHERE institution_id=$1 AND leave_id=$2", [i, leave.id]);
      await owner.query("DELETE FROM staff_leave WHERE institution_id=$1 AND id=$2", [i, leave.id]);
    }
    const subjects = await fact(me, "courses");
    assert.deepEqual([subjects.value, subjects.count, subjects.items[0].detail], ["1 subject, 1 class", 1, "Term 1, 5 classes held"]);
    // A class put on the timetable with somebody still to be named is nobody's yet.
    await owner.query("UPDATE class_session SET teacher_pending='To be named' WHERE institution_id=$1 AND id=ANY($2)", [i, open]);
    assert.equal((await fact(me, "classes_held")).value, "5 of 6 held");
  } finally { await clear(); }
});

test("internal marks: the share passing by the college's own rule, published tests of the year only, and too few said in words", async () => {
  const me = as("faculty", "faculty"), tests: string[] = [];
  const mark = async (test: string, who: string, marks: number | null, revision = 1) => owner.query(`INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,absent,reason,recorded_by)
    VALUES ($1,$2,$3,$4,$5::numeric,$5::numeric IS NULL,CASE WHEN $4>1 THEN 'Made up' END,$6)`, [i, test, id.get(who), revision, marks, me.account]);
  const test_ = async (name: string, held: string, published = true) => {
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO internal_assessment (institution_id,offering_id,name,max_marks,held_on,created_by,published_by,published_at)
      VALUES ($1,$2,$3,50,$4,$5,CASE WHEN $6 THEN $5 END,CASE WHEN $6 THEN now() END) RETURNING id`, [i, f.offering, `${name} ${tag}`, held, me.account, published]);
    tests.push(row.id);
    return row.id;
  };
  try {
    await lesson("2019-07-10 09:00", "conducted", { present: 1 });
    const { rows: [{ places }] } = await owner.query<{ places: number }>("SELECT count(*)::int AS places FROM roster WHERE institution_id=$1 AND offering_id=$2 AND role='student' AND ended_at IS NULL", [i, f.offering]);
    await mark(await test_("Draft", "2019-08-01", false), "student", 50);
    await mark(await test_("Last year", "2019-05-31"), "student", 50);
    assert.equal((await fact(me, "cie_pass")).value, null, "a draft and another year's test count nowhere");
    const first = await test_("IA-1", "2019-09-01"), second = await test_("IA-2", "2019-10-01");
    await mark(first, "student", 10); await mark(second, "student", 20); await mark(second, "student", 30, 2);
    await mark(first, "outsider", null); await mark(second, "outsider", 30);
    // 40 of 100 passes; the corrected mark counts. Absent is 0 of 50, so 30 of 100 does not.
    const x = await fact(me, "cie_pass");
    if (places <= 4) assert.deepEqual([x.value, x.count, x.items[0].detail], ["50% passing", 50, "1 of 2 passing"]);
    const extra = Array.from({ length: 5 }, (_, n) => `ty-${tag}-${n}`);
    try {
      for (const s of extra) {
        await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,'Fictional Student',$1||'@nexus.example.invalid',false)`, [s]);
        await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, s]);
        await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, f.offering, s]);
      }
      const few = await fact(me, "cie_pass");
      assert.deepEqual([few.value, few.count], [`Published for 2 of ${places + 5}`, null]);
      assert.match(few.basis, /^Too few for a fair share/);
    } finally {
      await owner.query("DELETE FROM roster WHERE account_id=ANY($1)", [extra]); await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [extra]); await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [extra]);
    }
  } finally {
    await owner.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id=ANY($2)", [i, tests]);
    await owner.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND id=ANY($2)", [i, tests]);
    await clear();
  }
});

test("training, mentoring, funding, projects, papers and duties come from their own records of that year", async () => {
  const me = as("faculty", "faculty"), hod = as("hod", "hod"), principal = as("principal", "principal"), made: [string, string][] = [];
  const add = async (table: string, columns: string, values: unknown[]) => {
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO ${table} (institution_id,${columns}) VALUES ($1,${values.map((_, n) => `$${n + 2}`).join(",")}) RETURNING id`, [i, ...values]).catch(error => { throw new Error(`${table}: ${error.message}`); });
    made.unshift([table, row.id]);
    return row.id;
  };
  try {
    const training = "faculty_id,department_id,title,completed_on,hours,evidence,state,decided_by,decided_at,decision_reason";
    await add("development_record", training, [me.account, f.department, "Power course", "2020-05-31", 12.5, "x", "verified", hod.account, "2020-06-02", "Seen"]);
    await add("development_record", training, [me.account, f.department, "Next year's course", "2020-06-01", 5, "x", "verified", hod.account, "2020-06-02", "Seen"]);
    await add("development_record", training, [me.account, f.department, "Sent back", "2020-02-01", 7, "x", "returned", hod.account, "2020-06-02", "No proof"]);
    await add("development_record", training, [me.account, f.department, "Not checked yet", "2020-02-02", 9, "x", "submitted", null, null, null]);
    const fdp = await fact(me, "fdp_attended");
    assert.deepEqual([fdp.value, fdp.count, fdp.items.map(x => x.title)], ["12.5 hours in 1 programme", 1, ["Power course"]]);
    assert.match(fdp.basis, /1 more waits/);
    assert.equal((await fact(hod, "fdp_attended")).items.length, 1, "the head of the department it was sent to");
    // Training sent to another department, and funding before its own head and then the principal were given it, are not on those people's own pages.
    const { rows: [far] } = await owner.query<{ id: string }>("INSERT INTO department (institution_id,name) VALUES ($1,'Far department') RETURNING id", [i]); made.push(["department", far.id]);
    await add("development_record", training, [me.account, far.id, "Far course", "2020-01-05", 3, "x", "verified", hod.account, "2020-01-06", "Seen"]);
    assert.deepEqual([(await fact(me, "fdp_attended")).items.length, (await fact(hod, "fdp_attended")).items.length, (await fact(principal, "fdp_attended")).value], [2, 1, null]);
    assert.deepEqual([(await fact(principal, "fdp_attended")).href, (await fact(principal, "fdp_attended")).basis], [null, "No training this year that your own pages show you."], "no dead link, and no false 'none'");

    const call = await add("grant_call", "funder,title,closes_on,max_paise,created_by", ["Made-up fund", "Made-up call", "2020-12-31", 100000, principal.account]);
    const asked = await add("grant_application", "call_id,department_id,applicant_id,title,summary,state,created_at", [call, f.department, me.account, "New bench", "x", "hod_review", "2020-01-01"]);
    const step = (seq: number, action: string, actor: string) => owner.query("INSERT INTO grant_step (institution_id,application_id,seq,action,actor_id) VALUES ($1,$2,$3,$4,$5)", [i, asked, seq, action, actor]);
    const funding = async () => Promise.all([me, hod, principal].map(async who => (await fact(who, "grants")).items.length));
    try {
      await step(1, "submitted", me.account); assert.deepEqual(await funding(), [1, 1, 0], "the principal hears of it once the head has approved it");
      await step(2, "hod_approved", hod.account); assert.deepEqual(await funding(), [1, 1, 1]);
      await owner.query("UPDATE grant_application SET department_id=$3 WHERE institution_id=$1 AND id=$2", [i, asked, far.id]); assert.deepEqual(await funding(), [1, 0, 1], "not the head of another department");
    } finally { await owner.query("DELETE FROM grant_step WHERE institution_id=$1 AND application_id=$2", [i, asked]); }

    const pair = await add("mentor_assignment", "mentor_id,student_id,assigned_by,started_at,ended_at", [me.account, id.get("student"), hod.account, "2019-08-01", "2020-01-10"]);
    assert.deepEqual([(await fact(me, "mentees")).count, (await fact(me, "mentees", 2020)).value, (await fact(me, "mentees")).items.length], [1, null, 0], "a count, never the students' names");
    await add("proctor_meeting", "assignment_id,met_on,topic,agreed_action,parent_contact,attendance_present,attendance_recorded,attendance_below,marks_courses,marks_low,recorded_by", [pair, "2019-09-01", "Private topic", "Private plan", "none", 0, 0, 0, 0, 0, me.account]);
    const meetings = await fact(hod, "mentor_meetings");
    assert.equal(meetings.value, "1 meeting");
    assert.doesNotMatch(JSON.stringify(meetings), /Private/, "never what was said");

    const project = "department_id,lead_id,title,summary,state,disclosure,created_at";
    await add("research_project", project, [f.department, me.account, "Kept inside", "x", "approved", "department", "2019-07-01"]);
    await add("research_project", project, [f.department, me.account, "Shared", "x", "approved", "institution", "2019-07-01"]);
    await add("research_project", project, [f.department, me.account, "Only proposed", "x", "proposed", "department", "2019-07-01"]);
    const seen = async (who: Scope) => (await fact(who, "projects")).items.map(x => x.title);
    assert.deepEqual([await seen(me), await seen(hod), await seen(principal)], [["Kept inside", "Shared"], ["Kept inside", "Shared"], ["Shared"]]);
    assert.doesNotMatch(JSON.stringify(await fact(principal, "projects")), /Kept/);

    const paper = "account_id,kind,title,year,month";
    for (const [kind, title, year, month] of [["journal", "May paper", 2020, 5], ["conference", "June paper", 2020, 6], ["book", "Some time in 2019", 2019, null], ["patent", "A patent", 2019, 7]] as const)
      await add("faculty_work_item", paper, [me.account, kind, title, year, month]);
    assert.deepEqual((await fact(me, "papers")).items.map(x => x.title), ["May paper", "Some time in 2019"]);
    assert.deepEqual((await fact(me, "papers", 2020)).items.map(x => x.title), ["June paper"]);
    assert.match((await fact(hod, "papers")).href!, new RegExp(`role=hod&teacher=${me.account}&year=2019#work$`));

    await add("delegation", "duty,delegate_id,reason,granted_by,starts_at,expires_at", ["library", me.account, "Made up", principal.account, "2019-10-01", "2019-11-01"]);
    await add("service_activity", "title,description,location,starts_on,ends_on,coordinator_id,coordinator_role,published_by", ["Clean-up", "x", "Campus", "2020-06-01", "2020-06-02", me.account, "faculty", me.account]);
    assert.deepEqual((await fact(me, "roles")).items, [{ title: "Library desk", detail: "" }]);
    assert.deepEqual((await fact(me, "roles", 2020)).items, [{ title: "Service activity coordinator", detail: "Clean-up" }]);
  } finally { for (const [table, row] of made) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND id=$2`, [i, row]); }
});
