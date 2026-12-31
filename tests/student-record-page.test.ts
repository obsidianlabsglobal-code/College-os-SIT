// covers: FC-016, FC-031, SA-015, ID-010 (one student on one page: each part only for those who already read it elsewhere)
import "../scripts/environment";
import "./support/css-names";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Pool } from "pg";
import { attendanceExceptions } from "../lib/attendance-exceptions";
import { hodInsights, mentorInsights, studentAttendancePlans, studentInsights, teacherInsights } from "../lib/attendance-insights";
import { notifications } from "../lib/automation";
import { db } from "../lib/db";
import { pointsOverview, reviewQueue } from "../lib/degree-records";
import { menteeMarks, ownMarks } from "../lib/internal-marks";
import { assignMentor } from "../lib/mentoring";
import { proctorRecords } from "../lib/proctor-diary";
import { describeReads, ReadBatch } from "../lib/read-batch";
import { recordOpened, whoOpenedMine } from "../lib/record-access";
import type { Scope } from "../lib/scope";
import { search } from "../lib/search";
import { eligibilityCourses, menteeEligibility, ownEligibility } from "../lib/see-eligibility";
import { recordPeople, studentRecordPage, type StudentRecordPage } from "../lib/student-record-page";
import { demoEmail, fixtures as f, personas } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), tag = randomUUID().slice(0, 8), i = f.institution, id = (name: string) => `rec-${tag}-${name}`;
const q = async (text: string, values: unknown[] = []) => (await owner.query(text, values)).rows;
const section = randomUUID(), room = randomUUID(), signals = randomUUID(), maths = randomUUID(), courses = [randomUUID(), randomUUID()];
const as: Record<string, Scope> = {}, student = id("ana"), bare = id("bare"), classmate = id("ben");
// Words that must reach nobody through this page: reasons, topics, notes, drafts, what the student typed, and what nobody checked.
const PRIVATE = `private-${tag}`;
const page = (who: string, of = student) => studentRecordPage(as[who], of);

async function person(name: string, role: string, department: string | null = null) {
  await q('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id(name), `Fictional ${name} ${tag}`, `${id(name)}@nexus.example.invalid`]);
  await q("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)", [i, id(name), role, department]);
  as[name] = { institution: i, account: id(name), role: role as Scope["role"] };
}
const enrol = (offering: string, account: string, role = "student") => q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,$4)", [i, offering, account, role]);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) as[alias] = { role, institution: alias === "tenant" ? f.otherInstitution : i, account: (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]))[0].id };
  for (const name of ["mentor", "earlier", "classmentor", "signals", "stranger"]) await person(name, "faculty");
  for (const name of ["ana", "ben", "bare", "gone"]) await person(name, "student");
  await person("mathshead", "hod", f.otherDepartment);
  const office = as.admin.account, teacher = id("signals");
  await q("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `3A ${tag}`]);
  await q("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `Room ${tag}`]);
  for (const [n, [offering, name, department]] of [[signals, "Signals", f.department], [maths, "Maths", f.otherDepartment]].entries()) {
    await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, courses[n], department, `${name} ${tag}`]);
    await q("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, courses[n], section, f.term]);
    for (const who of [student, classmate]) await enrol(offering, who);
  }
  await enrol(signals, teacher, "faculty");
  await q("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4)", [i, section, id("classmentor"), office]);
  await q("INSERT INTO person_detail (institution_id,account_id,usn,phone) VALUES ($1,$2,$3,'0000000000')", [i, student, `4QX${tag}`.toUpperCase()]);
  await q(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,set_by)
    VALUES ($1,$2,(SELECT coalesce(max(revision),0)+1 FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2),50,40,85,75,false,$3)`, [i, f.scheme, office]);
  // Signals: present 10 of 14, one absence agreed. Maths: 9 of 10. One roll was corrected, so the newest counts.
  for (const [offering, present, held] of [[signals, 10, 14], [maths, 9, 10]] as const) for (let n = 0; n < held; n++) {
    const [s] = await q(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,recorded_after)
      VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,tstzrange(now()-make_interval(days=>$6,mins=>50),now()-make_interval(days=>$6,mins=>10)),'conducted',$4,now(),true) RETURNING id`, [i, offering, section, teacher, room, 60 - n - (offering === maths ? 20 : 0)]);
    for (const revision of n === 0 ? [1, 2] : [1]) {
      await q("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id,reason) VALUES ($1,$2,$3,$4,$5)", [i, s.id, revision, teacher, revision > 1 ? "Fictional" : null]);
      await q("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,$3,$4,$5),($1,$2,$3,$6,'present')", [i, s.id, revision, student, n < present && !(n === 0 && revision === 1) ? "present" : "absent", classmate]);
    }
  }
  const absence = (from: number, decided: number, state = "approved") => q(`INSERT INTO attendance_exception (institution_id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,(now()-make_interval(days=>$3))::date,(now()-make_interval(days=>$3))::date,'medical',$4,$5,CASE WHEN $5<>'requested' THEN $6 END,CASE WHEN $5<>'requested' THEN now()-make_interval(days=>$7) END,CASE WHEN $5<>'requested' THEN $4 END)`, [i, student, from, PRIVATE, state, as.hod.account, decided]);
  await absence(47, 40); await absence(3, 1); await absence(2, 0, "requested"); await absence(5, 1, "declined");
  const test = async (offering: string, name: string, marks: number, published = true) => {
    const [a] = await q("INSERT INTO internal_assessment (institution_id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,30,$4,$5,$6) RETURNING id", [i, offering, name, teacher, published ? teacher : null, published ? new Date() : null]);
    await q("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,recorded_by) VALUES ($1,$2,$3,1,$4,$5)", [i, a.id, student, marks, teacher]);
  };
  await test(signals, "IA-1", 9); await test(maths, "IA-1", 24); await test(maths, PRIVATE, 3, false);
  const pair = async (mentor: string, of: string, ended = false) => (await q("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by,ended_at) VALUES ($1,$2,$3,$4,$5) RETURNING id", [i, id(mentor), of, office, ended ? new Date() : null]))[0].id as string;
  for (const [mentor, action, ended] of [["earlier", "Attend the extra class", true], ["mentor", "Meet the Signals teacher", false]] as const) {
    const a = await pair(mentor, student, ended);
    await q(`INSERT INTO proctor_meeting (institution_id,assignment_id,met_on,topic,agreed_action,parent_contact,attendance_present,attendance_recorded,attendance_below,marks_courses,marks_low,recorded_by)
      VALUES ($1,$2,(now()-make_interval(days=>$3))::date,$4,$5,'call',1,2,1,1,1,$6)`, [i, a, ended ? 60 : 4, PRIVATE, `${action} ${tag}`, id(mentor)]);
    await q("INSERT INTO proctor_summary (institution_id,assignment_id,semester,summary,recorded_by) VALUES ($1,$2,3,$3,$4)", [i, a, PRIVATE, id(mentor)]);
    await q("INSERT INTO mentoring_record (institution_id,assignment_id,kind,body,created_by) VALUES ($1,$2,'goal',$3,$4)", [i, a, `Goal of ${mentor} ${tag}`, id(mentor)]);
  }
  await pair("stranger", classmate); await pair("mentor", bare); await pair("mentor", id("gone"));
  await q("UPDATE membership SET ended_at=now() WHERE account_id=$1", [id("gone")]);
  const entry = (kind: string, title: string, state: string, points: number | null, decided: number | null) => q(`INSERT INTO student_record_entry (institution_id,student_id,kind,category,title,organisation,started_on,points_claimed,points_awarded,details,proof_filename,proof_mime,proof_bytes,state,decided_by,decided_at)
    VALUES ($1,$2,$3,'Other',$4,'Fictional Works',(now()-interval '90 days')::date,$5::int,CASE WHEN $6::text='approved' THEN $5::int END,$7,'proof.pdf','application/pdf','x',$6,CASE WHEN $8::int IS NOT NULL THEN $9 END,now()-make_interval(days=>$8))`, [i, student, kind, title, points, state, PRIVATE, decided, teacher]);
  await entry("activity", "Tree planting", "approved", 30, 5); await entry("activity", "Blood donation", "submitted", 20, null);
  await entry("internship", `New internship ${tag}`, "approved", null, 5); await entry("project", `Old project ${tag}`, "approved", null, 50); await entry("internship", PRIVATE, "submitted", null, null);
  const [book] = await q("INSERT INTO library_item (institution_id,title,author,copies,created_by) VALUES ($1,$2,'Fictional Author',3,$3) RETURNING id", [i, `Circuits ${tag}`, office]);
  await q("INSERT INTO custody_loan (institution_id,book_id,borrower_id,due_on,issued_by) VALUES ($1,$2,$3,(now()-interval '6 days')::date,$4)", [i, book.id, student, office]);
  const credential = (title: string, decision: string | null) => q(`INSERT INTO learning_credential (institution_id,student_id,title,issuer,earned_on,evidence_url,decision,reviewed_by,reviewed_at,reason)
    VALUES ($1,$2,$3,'Fictional Board','2026-05-02','https://example.invalid/c',$4,CASE WHEN $4::text IS NOT NULL THEN $5 END,CASE WHEN $4::text IS NOT NULL THEN now() END,CASE WHEN $4::text IS NOT NULL THEN $6 END)`, [i, student, title, decision, office, PRIVATE]);
  await credential(`Circuit course ${tag}`, "verified"); await credential(PRIVATE, null); await credential(PRIVATE, "returned");
  await q(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,room_id,invigilator_id,kind,title,slot,state,created_by,published_at)
    SELECT $1,$2,$3,$4,$5,'internal','IA-2',tstzrange(now()+interval '3 days',now()+interval '3 days 1 hour'),'published',$5,now()`, [i, signals, section, room, teacher]);
  await q("INSERT INTO student_profile (institution_id,student_id,bio,interests,visibility) VALUES ($1,$2,$3,$3,'teachers')", [i, student, PRIVATE]);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

const subject = (p: StudentRecordPage | null, offering: string) => p?.subjects?.find(s => s.id === offering);
const parts = (p: StudentRecordPage | null) => p && { ...Object.fromEntries((["overall", "seat", "points", "works", "meetings", "goals", "absences", "books", "certificates"] as const).map(k => [k, p[k] !== null])),
  subjects: p.subjects?.map(s => [s.id === signals ? "S" : "M", s.attendance ? "attendance" : "", s.tests ? "tests" : "", s.exam ? "exam" : ""].filter(Boolean).join(" ")).join(", ") ?? null };

test("each role gets its parts and no other, and those who may not open the page get nothing", async () => {
  const none = { overall: false, seat: false, points: false, works: false, meetings: false, goals: false, absences: false, books: false, certificates: false };
  assert.deepEqual(parts(await page("ana")), { overall: true, seat: true, points: true, works: true, meetings: false, goals: true, absences: true, books: true, certificates: true, subjects: "M attendance tests exam, S attendance tests exam" });
  assert.deepEqual(parts(await page("mentor")), { ...none, overall: true, meetings: true, goals: true, subjects: "M tests, S tests exam" }, "the mentor alone: marks, the total, and the exam where it is in question");
  assert.deepEqual(parts(await page("classmentor")), { ...none, overall: true, points: true, works: true, subjects: "M attendance, S attendance" });
  assert.deepEqual(parts(await page("hod")), { ...none, overall: true, points: true, works: true, meetings: true, absences: true, subjects: "S attendance exam" }, "only the department's own subject");
  assert.deepEqual(parts(await page("mathshead")), { ...none, overall: true, points: true, works: true, meetings: true, absences: true, subjects: "M attendance exam" });
  assert.deepEqual(parts(await page("principal")), { ...none, points: true, works: true, subjects: null });
  for (const who of ["signals", "stranger", "earlier", "admin", "ben", "outsider", "replacement", "faculty"]) assert.equal(await page(who), null, who);
  // The wrong college, a role the account does not have, a student who left, nobody, and "me" for staff.
  for (const who of ["mentor", "hod", "principal", "ana"]) assert.equal(await studentRecordPage({ ...as[who], institution: f.otherInstitution }, student), null, `${who} elsewhere`);
  assert.equal(await studentRecordPage({ ...as.mentor, role: "hod" }, student), null);
  assert.equal(await studentRecordPage({ ...as.classmentor, role: "principal" }, student), null);
  assert.equal(await studentRecordPage(as.tenant, "me").then(p => p?.name.includes(tag) ?? false), false);
  assert.equal(await page("mentor", id("gone")), null, "a student who left");
  for (const of of ["me", "", "nobody", "x".repeat(200)]) assert.equal(await page("mentor", of), null);
  assert.equal((await page("ana", "me"))?.id, student);
});

test("the figures are those of the pages they come from, for every role", async () => {
  const own = (await page("ana"))!, count = (p: StudentRecordPage | null) => p!.subjects!.flatMap(s => s.attendance ? [[s.id, s.attendance.present, s.attendance.recorded + s.attendance.excused, s.attendance.target]] : []).sort();
  const like = (rows: { offering: string; present: number; recorded: number; target: number }[]) => rows.map(r => [r.offering, r.present, r.recorded, r.target]).sort();
  assert.deepEqual(count(own), like((await studentInsights(as.ana))!.subjects));
  assert.deepEqual([subject(own, signals)!.attendance!.present, subject(own, signals)!.attendance!.recorded, subject(own, signals)!.attendance!.share], [10, 13, 76.9], "one absence was excused, so it is not counted, as on My academics");
  assert.deepEqual(count(await page("classmentor")), like((await mentorInsights(as.classmentor)).find(m => m.student === student)!.subjects));
  assert.deepEqual(count(await page("hod")), like((await hodInsights(as.hod))!.shortage.filter(r => r.student === student)));
  // An exam rule of its own (here 75%) is the minimum on every page of the student, this one too: 76.9% is then no shortage.
  const rule = (percent: number) => q(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,set_by)
    SELECT institution_id,scheme_id,revision+1,cie_max_marks,cie_min_percent,$2,65,confirmed,set_by FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$3 ORDER BY revision DESC LIMIT 1`, [i, percent, f.scheme]);
  await rule(75);
  try {
    const shown = subject((await page("ana"))!, signals)!.attendance!, plan = (await studentAttendancePlans(as.ana)).find(p => p.offering_id === signals)!;
    assert.deepEqual([shown.target, shown.college, shown.below, shown.present, shown.recorded], [75, true, false, plan.present, plan.counted]); assert.equal(plan.minimum, 75);
    assert.ok(!(await page("classmentor"))!.attention.some(text => /attendance/.test(text)));
  } finally { await q("DELETE FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2 AND attendance_min_percent=75", [i, f.scheme]); }
  // Marks: the same published tests as the marks page, never a draft.
  const tests = (list: { offering_id: string; items: { name: string; marks: number | null }[] }[]) => list.map(c => [c.offering_id, c.items.map(t => [t.name, t.marks])]).sort();
  const mine = (p: StudentRecordPage | null) => p!.subjects!.map(s => [s.id, s.tests!.map(t => [t.name, t.marks])]).sort();
  assert.deepEqual(mine(own), tests(await ownMarks(as.ana)));
  assert.deepEqual(mine(await page("mentor")), tests((await menteeMarks(as.mentor)).find(m => m.student_id === student)!.courses));
  // The exam: the same verdict for the student, the head and the mentor, who hears only of the subjects in question.
  const exam = (p: StudentRecordPage | null) => p!.subjects!.flatMap(s => s.exam ? [[s.id, s.exam.status, s.exam.cie]] : []).sort();
  assert.deepEqual(exam(own), (await ownEligibility(as.ana)).map(c => [c.offering_id, c.rows[0].status, c.rows[0].cie_percent]).sort());
  assert.deepEqual(exam(await page("hod")), (await eligibilityCourses(as.hod)).flatMap(c => c.rows.filter(r => r.student_id === student).map(r => [c.offering_id, r.status, r.cie_percent])).sort());
  assert.deepEqual(exam(await page("mentor")), (await menteeEligibility(as.mentor)).filter(r => r.student_id === student).map(r => [r.offering_id, r.status, r.cie_percent]).sort());
  assert.deepEqual([subject(own, signals)!.exam!.status, subject(own, maths)!.exam!.status], ["not_eligible", "eligible"]);
  // Points and internships.
  for (const who of ["classmentor", "hod", "mathshead", "principal"]) {
    const row = (await pointsOverview(as[who])).find(s => s.student === student)!, p = (await page(who))!, recent = (await reviewQueue(as[who], "internship"))!.filter(e => e.student === student && e.state === "approved");
    assert.deepEqual([p.points!.awarded, p.points!.target, p.works!.internships, p.works!.projects], [row.awarded, row.target, row.internships, row.projects], who);
    assert.deepEqual(p.works!.named.map(w => w.title), recent.map(e => e.title), `${who}: only what their own list still names`);
  }
  assert.equal((await pointsOverview(as.mentor)).some(s => s.student === student), false, "and the mentor who teaches nothing here has no such list");
  assert.deepEqual([own.works!.named.length, own.points], [2, { awarded: 30, waiting: 1, target: 100 }]);
  // Meetings and absences.
  for (const who of ["mentor", "hod"]) assert.deepEqual((await page(who))!.meetings!.map(m => m.id).sort(), (await proctorRecords(as[who])).filter(r => r.student_id === student).flatMap(r => r.meetings.map(m => m.id)).sort(), who);
  assert.deepEqual([(await page("mentor"))!.meetings!.length, (await page("hod"))!.meetings!.length, own.meetings, (await proctorRecords(as.ana)).length], [1, 2, null, 0]);
  for (const who of ["ana", "hod"]) assert.deepEqual((await page(who))!.absences, (await attendanceExceptions(as[who])).filter(e => e.student_id === student && e.state === "approved").map(e => ({ from: e.starts_on, to: e.ends_on })), who);
  assert.deepEqual([own.absences!.length, (await page("hod"))!.absences!.length], [2, 1]);
  assert.deepEqual([own.goals!.map(g => g.body), (await page("mentor"))!.goals!.map(g => g.body)], [[`Goal of mentor ${tag}`], [`Goal of mentor ${tag}`]], "an earlier mentor's goals stay with that time");
  assert.deepEqual([own.books![0].overdue, own.certificates!.map(c => c.title), own.seat!.course], [true, [`Circuit course ${tag}`], `Signals ${tag}`]);
  // The teacher of one subject who becomes the mentor sees that subject's attendance too, as in the class list.
  await assignMentor(as.admin, { student: classmate, mentor: id("signals") });
  const both = (await page("signals", classmate))!;
  assert.deepEqual(count(both), like((await teacherInsights(as.signals)).flatMap(o => o.students).filter(s => s.student === classmate)));
  assert.equal(await page("stranger", classmate), null, "the mentor before is out at once");
});

test("at most three lines say what needs attention, with the number; nothing private and no verdict on the person is anywhere", async () => {
  const own = (await page("ana"))!, dueIn = `Library: 1 book is past the return date`;
  assert.deepEqual(own.attention, [`Signals ${tag}: attendance 76.9%, minimum 85%`, `Signals ${tag}: internal marks 30%, the exam needs 40%`, dueIn]);
  assert.deepEqual((await page("classmentor"))!.attention, [`Signals ${tag}: attendance 76.9%, minimum 85%`]);
  assert.match((await page("mentor"))!.attention[0], /attendance [\d.]+%, the exam needs 85%$/, "a mentor who is not class mentor hears it from the exam list");
  for (const who of ["ana", "mentor", "classmentor", "hod", "mathshead", "principal"]) {
    const p = (await page(who))!, text = JSON.stringify(p);
    assert.ok(!text.includes(PRIVATE), `${who}: a reason, a topic, a draft or an unchecked record`);
    assert.doesNotMatch(text, /medical|0000000000|@nexus|weak|at.risk|"risk|predict|score/i, who);
    assert.ok(p.attention.length <= 3);
  }
  // The USN and the mentor's name only where the reader has them on another page.
  const head = Object.fromEntries(await Promise.all(["ana", "mentor", "classmentor", "hod", "principal"].map(async who => { const p = (await page(who))!; return [who, [!!p.usn, !!p.mentor]]; })));
  assert.deepEqual(head, { ana: [true, true], mentor: [true, true], classmentor: [false, false], hod: [true, true], principal: [false, false] });
});

test("a student with no records at all has a calm page, and the list offers exactly the pages that open", async () => {
  const empty = (await page("mentor", bare))!;
  assert.deepEqual([empty.subjects, empty.attention, empty.overall, empty.meetings, empty.classes], [[], [], null, [], []]);
  const { Sheet } = await import("../app/mentoring/record/sheet");
  const draw = (record: StudentRecordPage) => renderToStaticMarkup(createElement(Sheet, { record, query: "institution=x&role=y" }));
  assert.match(draw(empty), /Nothing is recorded yet\. Attendance and marks appear once teachers enter them\./);
  assert.match(draw(empty), /No meeting recorded yet/);
  assert.match(draw((await studentRecordPage(as.bare, "me"))!), /My record.*No goal yet.*No book is out in your name/s);
  for (const who of ["mentor", "classmentor", "hod", "mathshead", "principal", "signals", "stranger", "earlier"]) {
    const { rows } = await recordPeople(as[who], tag), listed = rows.map(r => r.id).sort(), opened = [];
    for (const of of [student, classmate, bare, id("gone")]) if (await page(who, of)) opened.push(of);
    assert.deepEqual(listed, opened.sort(), who);
  }
  for (const who of ["ana", "admin", "tenant"]) assert.deepEqual((await recordPeople(as[who])).rows, []);
  assert.deepEqual((await recordPeople(as.mentor, `4qx${tag}`)).rows.map(r => r.id), [student]);
  assert.deepEqual((await recordPeople(as.principal, `4qx${tag}`)).rows, [], "a principal cannot find a USN here, nor read one");
  assert.ok((await search(as.signals, `Fictional ben ${tag}`)).hits.some(h => h.kind === "Person" && h.path === `/mentoring/record/${classmate}`), "search opens the page of one's own mentee");
  assert.ok((await search(as.signals, `Fictional ana ${tag}`)).hits.some(h => h.kind === "Person" && h.path === `/courses/${signals}`), "and the class of any other student");
});

test("the page is asked for in one round of few statements", async () => {
  const query = db.query;
  for (const [who, most] of [["ana", 12], ["mentor", 12], ["classmentor", 12], ["hod", 12], ["principal", 3]] as const) {
    let asked = 0, answered = 0, late = 0;
    db.query = ((text: string, values: unknown[]) => {
      asked++; if (answered) late++;
      return (query as (t: string, v: unknown[]) => Promise<unknown>).call(db, text, values).then(r => { answered++; return r; });
    }) as typeof db.query;
    try { assert.ok(await page(who)); } finally { db.query = query; }
    assert.deepEqual([asked, late], [most, 0], `${who}: ${asked} statements, ${late} after the first answer`);
  }
  // As the app sends them (lib/read-batch.ts): the second view of a page is one request, with the same answer.
  let requests = 0;
  const pool = new Pool({ connectionString: process.env.DATABASE_URL }), direct = ((text: string, values?: unknown[]) => { requests++; return pool.query(text, values); }) as ConstructorParameters<typeof ReadBatch>[0];
  try {
    for (const who of ["ana", "mentor", "hod", "principal"]) {
      const plain = await page(who), batch = new ReadBatch(direct, texts => describeReads(pool, texts));
      db.query = ((text: string, values: unknown[]) => batch.read(text, values)) as unknown as typeof db.query;
      await page(who); requests = 0;
      assert.deepEqual(await page(who), plain, who);
      assert.equal(requests, 1, `${who}: ${requests} requests`);
      db.query = query;
    }
  } finally { db.query = query; await pool.end(); }
});

test("an opening is one line in the log; a class of sixty one by one is no alert for its mentor and one for the principal", async t => {
  const people = Array.from({ length: 60 }, (_, n) => id(`p${n}`));
  t.after(() => q("DELETE FROM record_access WHERE reader_id=ANY($1)", [[id("classmentor"), as.principal.account]]));
  await q(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT x,'Fictional '||x,x||'@nexus.example.invalid',true FROM unnest($1::text[]) x`, [people]);
  await q("INSERT INTO membership (institution_id,account_id,role) SELECT $1,x,'student' FROM unnest($2::text[]) x", [i, people]);
  await q("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,x,'student' FROM unnest($3::text[]) x", [i, maths, people]);
  const told = async () => (await notifications(as.admin)).filter(n => n.kind === "record_watch").length, open = async (who: string) => { for (const p of people) { const r = (await page(who, p))!; await recordOpened(as[who], "record", [r.id]); } };
  const start = await told();
  await open("classmentor");
  assert.equal(await told(), start, "the mentor's own class is the work itself");
  await open("principal");
  assert.equal(await told(), start + 1, "sixty by one person is noted once");
  await recordOpened(as.mentor, "record", [student]); await recordOpened(as.mentor, "record", [student]); await recordOpened(as.ana, "record", [student]);
  assert.deepEqual((await whoOpenedMine(as.ana)).map(o => [o.role, o.what]), [["faculty", "record"]], "opened, refreshed and printed is one line, and one's own page none");
  const source = readFileSync("app/mentoring/record/[student]/page.tsx", "utf8");
  assert.ok(source.indexOf("notFound()") < source.indexOf('await recordOpened(current, "record"') && source.indexOf("await recordOpened(") < source.indexOf("return <Chrome"), "written before the page is shown");
});

test("the printed page holds everything the screen holds", async () => {
  const { Sheet } = await import("../app/mentoring/record/sheet");
  const html = renderToStaticMarkup(createElement(Sheet, { record: (await page("ana"))!, query: "institution=x&role=y" })), css = readFileSync("app/mentoring/record/record.module.css", "utf8"), print = css.slice(css.indexOf("@media print {") + 14);
  for (const words of ["What needs attention", "Subjects this semester", "10 of 13, minimum 85%", "IA-1: 9 of 30", "Next exam", "30 of 100", "New internship", "Circuit course", "Circuits", "Absences agreed", "Goal of mentor", "Printed "]) assert.ok(html.includes(words), words);
  // Hidden on paper: the menu, the buttons, the cards (the table says the same) and the two lines about the screen. Nothing else.
  assert.deepEqual([...print.matchAll(/([^{}]+)\{[^}]*display: none/g)].map(m => m[1].trim().replace(/\s+/g, " ")), [":global(body):has(.sheet) :is(:global(.nx-rail), :global(.app-top), :global(nav), :global(.nx-hero-actions))", ".screen, .sheet :global(.only-phone)"]);
  assert.match(print, /:global\(\.only-laptop\) \{ display: block !important; overflow: visible !important; \}/);
  assert.match(css, /@page record \{ size: A4; margin: 12mm; \}/);
  const phone = html.slice(html.indexOf("only-phone"), html.indexOf("only-laptop")), table = html.slice(html.indexOf("only-laptop"));
  for (const words of [`Signals ${tag}`, `Maths ${tag}`, "76.9%", "24 of 30", "Eligible"]) assert.ok(phone.includes(words) && table.includes(words), words);
  assert.equal([...html.matchAll(/<h1/g)].length, 1);
});
