// covers: AD-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { decideNameCorrection, findStudents, requestNameCorrection } from "../lib/student-records";
import { classRoster } from "../lib/class-roster";
import { sessionDetail } from "../lib/academic-day";
import { evaluationQueue, missingWork } from "../lib/faculty";
import { sectionRequests } from "../lib/student-admission";
import { mentorOptions, mentorships } from "../lib/mentoring";
import { unteamedStudents } from "../lib/teams";
import { sectionBatches } from "../lib/lab-batches";
import { attendanceExceptions, requestException } from "../lib/attendance-exceptions";
import { cases, openCase, supportStudents } from "../lib/cases";
import { requests, createRequest } from "../lib/connected";
import { departmentSections } from "../lib/department";
import { officeExport } from "../lib/exports";
import { feeRecords } from "../lib/fee-office";
import { guardianStudentOptions, officeGuardianLinks } from "../lib/guardian";
import { search } from "../lib/search";
import { fixtures as f, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// AD-005: an approved college-record name is what teachers and the office see on their rosters in that college. A waiting
// correction changes nothing, another college keeps seeing the sign-in account's name, and the account's name is never changed.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = f.institution, other = f.otherInstitution;
const tag = randomUUID().slice(0, 8);
const word = tag.replace(/[0-9]/g, c => "abcdefghij"[Number(c)]);
const learner = randomUUID(), waiting = randomUUID(), teacher = randomUUID();
const signInName = `Pooja Nair ${word}`, corrected = `Pooja Lakshmi Nair ${word}`;
const waitingName = `Arjun Hegde ${word}`, waitingCorrected = `Arjun K Hegde ${word}`;
const ids = { a1: randomUUID(), a2: randomUUID(), o1: randomUUID(), o2: randomUUID(), session: randomUUID(), otherSession: randomUUID(), room: randomUUID() };

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? other : i });
  }
  const riya = as.get("faculty")!.account, admin = as.get("admin")!.account;
  for (const [id, name] of [[learner, signInName], [waiting, waitingName], [teacher, `Other college teacher ${word}`]])
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, name, `${id}@nexus.example.invalid`]);
  // The same sign-in account studies at both colleges; another teacher teaches the same course at the other college.
  await owner.query(`INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$3,'student'),($1,$4,'student'),($2,$3,'student'),($2,$5,'faculty')`,
    [i, other, learner, waiting, teacher]);
  await owner.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$3,$4,'student'),($1,$3,$5,'student'),($2,$3,$4,'student'),($2,$3,$6,'faculty')`,
    [i, other, f.offering, learner, waiting, teacher]);
  // Grading: one past-deadline assignment with submissions, one with none (missing work), in each college.
  const assignment = `INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,$4,'Fictional',now()-interval '1 day',10,now()-interval '3 days')`;
  for (const [place, id, title] of [[i, ids.a1, "Submitted"], [i, ids.a2, "Missing"], [other, ids.o1, "Submitted"], [other, ids.o2, "Missing"]])
    await owner.query(assignment, [place, id, f.offering, `${title} work ${tag}`]);
  const submission = "INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,'Fictional answer',now()-interval '2 days',gen_random_uuid())";
  for (const [place, id, student] of [[i, ids.a1, learner], [i, ids.a1, waiting], [other, ids.o1, learner]]) await owner.query(submission, [place, id, student]);
  // Attendance marking: a published class in each college.
  for (const place of [i, other]) await owner.query("INSERT INTO campus_resource(institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [place, ids.room, `Name room ${tag}`]);
  for (const [place, id, by] of [[i, ids.session, riya], [other, ids.otherSession, teacher]])
    await owner.query(`INSERT INTO class_session(institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,revision,created_by,published_at)
      VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()+interval '2 days',now()+interval '2 days 1 hour','[)'),'published',1,$5,now())`, [place, id, f.offering, f.section, by, ids.room]);
  // Sign-up approvals: requests in a section each teacher teaches.
  const signup = "INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id) VALUES ($1,$2,$3,$4,3,$5,$6)";
  const usn = (n: number) => `DN${tag.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6)}${n}`;
  for (const [place, student, typed, n] of [[i, learner, `pooja nair ${word}`, 1], [i, waiting, waitingName, 2], [other, learner, signInName, 3]] as const)
    await owner.query(signup, [place, student, typed, usn(n), f.section, f.term]);
  // Mentoring: Riya mentors both here; the other college's teacher mentors the shared account there.
  await owner.query("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$4),($1,$2,$5,$4)", [i, riya, learner, admin, waiting]);
  await owner.query("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$2)", [other, teacher, learner]);
  // The office corrects one name (approved by the principal) and asks to correct another (still waiting).
  const approved = await requestNameCorrection(as.get("admin")!, { account: learner, name: corrected, reason: "Spelling on the admission letter" });
  await decideNameCorrection(as.get("principal")!, { correction: approved, decision: "approve", reason: "Admission letter checked" });
  await requestNameCorrection(as.get("admin")!, { account: waiting, name: waitingCorrected, reason: "Initial missing" });
});

after(async () => {
  const people = [learner, waiting, teacher];
  for (const table of ["guardian_link", "fee_record", "attendance_exception", "service_request"]) await owner.query(`DELETE FROM ${table} WHERE student_id=ANY($1)`, [people]);
  await owner.query("DELETE FROM case_record WHERE subject_id=ANY($1)", [people]);
  await owner.query("DELETE FROM submission WHERE student_id=ANY($1)", [people]);
  await owner.query("DELETE FROM assignment WHERE id=ANY($1)", [[ids.a1, ids.a2, ids.o1, ids.o2]]);
  await owner.query("DELETE FROM class_session WHERE id=ANY($1)", [[ids.session, ids.otherSession]]);
  await owner.query("DELETE FROM campus_resource WHERE id=$1", [ids.room]);
  await owner.query("DELETE FROM signup_request WHERE account_id=ANY($1)", [people]);
  await owner.query("DELETE FROM mentor_assignment WHERE student_id=ANY($1)", [people]);
  await owner.query("DELETE FROM record_name WHERE account_id=ANY($1)", [people]);
  await owner.query("DELETE FROM name_correction WHERE account_id=ANY($1)", [people]);
  await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE actor_id=ANY($1))", [people]);
  await owner.query("DELETE FROM audit_event WHERE subject_id=ANY($1) OR actor_id=ANY($1)", [people]);
  await owner.query("DELETE FROM roster WHERE account_id=ANY($1)", [people]);
  await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [people]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [people]);
  await Promise.all([db.end(), owner.end()]);
});

test("staff rosters show the approved college-record name in that college only; a waiting correction and other colleges keep the account name", async () => {
  const riya = as.get("faculty")!, admin = as.get("admin")!, student = as.get("student")!;
  const there: Scope = { institution: other, account: teacher, role: "faculty" };
  const nameOf = <T extends { id?: string; name?: string }>(rows: T[], id: string) => rows.find(r => r.id === id)?.name;

  // Course class list (course page).
  const roster = (await classRoster(riya, f.offering))!;
  assert.equal(nameOf(roster.members, learner), corrected);
  assert.equal(nameOf(roster.members, waiting), waitingName, "a waiting correction does not change the class list");
  assert.equal(nameOf((await classRoster(there, f.offering))!.members, learner), signInName, "the other college sees the account name");

  // Attendance marking for a class.
  const learners = (await sessionDetail(riya, ids.session))!.learners;
  assert.equal(learners.find(l => l.student === learner)?.name, corrected);
  assert.equal(learners.find(l => l.student === waiting)?.name, waitingName);
  assert.equal((await sessionDetail(there, ids.otherSession))!.learners.find(l => l.student === learner)?.name, signInName);

  // Grading lists: the evaluation queue (also sorted by student name) and missing work.
  for (const sort of ["oldest", "student"] as const) {
    const { items } = await evaluationQueue(riya, { status: "all", sort, assignment: ids.a1 });
    assert.deepEqual(items.map(x => x.student).sort(), [corrected, waitingName].sort());
  }
  assert.deepEqual((await evaluationQueue(there, { status: "all", assignment: ids.o1 })).items.map(x => x.student), [signInName]);
  const missing = (await missingWork(riya, { offering: f.offering })).filter(m => m.assignment === ids.a2);
  assert.equal(missing.find(m => m.student_id === learner)?.student, corrected);
  assert.equal(missing.find(m => m.student_id === waiting)?.student, waitingName);
  assert.equal((await missingWork(there, { offering: f.offering })).find(m => m.assignment === ids.o2 && m.student_id === learner)?.student, signInName);

  // Section-teacher sign-up approvals: the record name, with what the student typed kept beside it.
  const requests = await sectionRequests(riya);
  const mine = requests.find(r => r.usn.endsWith("1"))!;
  assert.deepEqual([mine.name, mine.typed_name], [corrected, `pooja nair ${word}`]);
  assert.deepEqual(requests.filter(r => r.typed_name === waitingName).map(r => r.name), [waitingName]);
  const elsewhere = (await sectionRequests(there)).find(r => r.usn.endsWith("3"))!;
  assert.deepEqual([elsewhere.name, elsewhere.typed_name], [signInName, signInName]);

  // Mentor lists: a teacher's mentees, and the office's pairing lists.
  const mentees = await mentorships(riya);
  assert.equal(mentees.find(m => m.student_id === learner)?.student, corrected);
  assert.equal(mentees.find(m => m.student_id === waiting)?.student, waitingName);
  assert.equal((await mentorships(there)).find(m => m.student_id === learner)?.student, signInName);
  const options = (await mentorOptions(admin))!;
  assert.equal(nameOf(options.students, learner), corrected);
  assert.equal(nameOf(options.students, waiting), waitingName);
  assert.ok(options.pairs.some(p => p.student === corrected) && !options.pairs.some(p => p.student === signInName));

  // Students without a team (course page) and the office's lab batch lists.
  const unteamed = await unteamedStudents(riya, f.offering);
  assert.equal(nameOf(unteamed, learner), corrected);
  assert.equal(nameOf(unteamed, waiting), waitingName);
  const sectionA = (await sectionBatches(admin)).find(s => s.id === f.section)!;
  assert.equal(nameOf(sectionA.students, learner), corrected);
  assert.equal(nameOf(sectionA.students, waiting), waitingName);

  // The office's student list already shows the record name.
  assert.equal((await findStudents(admin, word)).find(s => s.account_id === learner)?.name, corrected);

  // The shared sign-in account keeps its own name, and the other college has no record name.
  assert.equal((await owner.query('SELECT name FROM "user" WHERE id=$1', [learner])).rows[0].name, signInName);
  assert.equal(Number((await owner.query("SELECT count(*) FROM record_name WHERE institution_id=$1 AND account_id=$2", [other, learner])).rows[0].count), 0);

  // Denials are unchanged: the wrong role, the wrong college or a teacher who does not teach the course sees nothing.
  const outside = { ...riya, institution: other };
  for (const who of [student, admin, as.get("hod")!, as.get("replacement")!, outside]) assert.equal(await classRoster(who, f.offering), null);
  for (const who of [student, admin, outside]) {
    assert.deepEqual((await evaluationQueue(who, { status: "all", assignment: ids.a1 })).items, []);
    assert.deepEqual((await missingWork(who, { offering: f.offering })).filter(m => m.assignment === ids.a2), []);
    assert.deepEqual(await unteamedStudents(who, f.offering), []);
  }
  assert.equal(await sessionDetail(outside, ids.session), null);
  assert.deepEqual((await sessionDetail(student, ids.session))?.learners ?? [], []);
  for (const who of [student, outside]) assert.deepEqual(await sectionRequests(who), []);
  // The office decides any student's request as a backup to the class teacher, so it sees them with the record name too.
  assert.equal((await sectionRequests(admin)).find(r => r.id === mine.id)?.name, corrected);
  assert.deepEqual(await mentorships(admin), []);
  assert.equal(await mentorOptions(riya), null);
  assert.deepEqual(await sectionBatches(riya), []);
  assert.equal((await sectionBatches({ ...admin, institution: other })).some(s => s.students.some(x => x.id === learner)), false);
});

test("PR-017: requests, cases, attendance exceptions, fees, department and guardian lists, search and the office file agree on the corrected name", async () => {
  const admin = as.get("admin")!, hod = as.get("hod")!, today = new Date().toISOString().slice(0, 10);
  const own = (account: string): Scope => ({ institution: i, account, role: "student" });
  const shown = [corrected, waitingName].sort();
  const ours = (names: (string | null | undefined)[]) => [...new Set(names.filter((n): n is string => !!n?.includes(word)))].sort();
  for (const account of [learner, waiting]) {
    await createRequest(own(account), `Fictional letter ${tag}`);
    await openCase(own(account), { kind: "facility", title: `Fictional repair ${tag}`, body: "Fictional" });
    await requestException(own(account), { from: today, to: today, kind: "medical", reason: "Fictional reason for the test" });
    await owner.query("INSERT INTO fee_record (institution_id,student_id,code,label,amount_paise,due_on,recorded_by) VALUES ($1,$2,$3,'Fictional fee',10000,$4,$5)", [i, account, `N-${tag.toUpperCase()}`, today, admin.account]);
    await owner.query("INSERT INTO guardian_link (institution_id,student_id,guardian_email,relationship,initiated_by,created_by,student_confirmed_at) VALUES ($1,$2,$3,'parent','student',$2,now())",
      [i, account, `${account}@nexus.example.invalid`]);
  }
  assert.deepEqual(ours((await requests(admin)).map(r => r.student)), shown);
  const repairs = (await cases(admin, "facility")).filter(k => k.title.includes(tag));
  assert.deepEqual(ours(repairs.map(k => k.subject)), shown);
  assert.deepEqual(ours(repairs.map(k => k.opener)), shown);
  assert.deepEqual(ours(repairs.flatMap(k => k.history.map(h => h.actor))), shown);
  assert.deepEqual(ours((await supportStudents(hod)).map(s => s.name)), shown);
  assert.deepEqual(ours((await attendanceExceptions(hod)).map(e => e.student)), shown);
  assert.deepEqual(ours((await feeRecords(admin)).map(r => r.student)), shown);
  assert.deepEqual(ours((await departmentSections(hod)).flatMap(s => s.students)), shown);
  assert.deepEqual(ours((await officeGuardianLinks(admin)).map(l => l.student)), shown);
  assert.deepEqual(ours((await guardianStudentOptions(admin)).map(s => s.name)), shown);
  // Search finds the person by the corrected name and opens the office's record, which finds the same name; the downloaded file has it too.
  const hit = (await search(admin, "Lakshmi " + word)).hits.find(h => h.kind === "Person");
  assert.equal(hit?.title, corrected);
  assert.equal((await findStudents(admin, corrected))[0]?.account_id, learner);
  const file = (await officeExport(admin, "students"))!;
  assert.ok(file.includes(corrected) && file.includes(waitingName) && !file.includes(signInName));
});
