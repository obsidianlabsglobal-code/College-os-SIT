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
import { adminCatalog } from "../lib/academics";
import { submissions } from "../lib/assignments";
import { placementApplicants, resumeDraft } from "../lib/careers";
import { clubView } from "../lib/club-views";
import { corrections } from "../lib/corrections";
import { courseDiscussion } from "../lib/discussions";
import { institutionCatalog } from "../lib/institution";
import { deskBorrowers, libraryDeskLoans } from "../lib/lab-desk";
import { loans } from "../lib/operations";
import { auditEvents } from "../lib/reporting";
import { scholarshipApplications } from "../lib/scholarships";
import { sportProfiles } from "../lib/sport-profiles";
import { sportsOverview } from "../lib/sports";
import { studyGroups } from "../lib/student-life";
import { representatives } from "../lib/student-representatives";
import { volunteeringView } from "../lib/volunteering";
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
const ids = { a1: randomUUID(), a2: randomUUID(), o1: randomUUID(), o2: randomUUID(), session: randomUUID(), otherSession: randomUUID(), room: randomUUID(), pr25: randomUUID() };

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
  for (const table of ["student_representative", "scholarship_application", "opportunity_application", "service_contribution", "team_player", "sport_player_profile", "study_group_member",
    "attendance_correction"]) await owner.query(`DELETE FROM ${table} WHERE student_id=ANY($1)`, [people]);
  await owner.query("DELETE FROM custody_loan WHERE borrower_id=ANY($1)", [people]);
  await owner.query("DELETE FROM course_discussion WHERE author_id=ANY($1)", [people]);
  for (const table of ["club_grant", "club_member"]) await owner.query(`DELETE FROM ${table} WHERE club_id=$1`, [ids.pr25]);
  for (const table of ["club", "club_proposal"]) await owner.query(`DELETE FROM ${table} WHERE id=$1`, [ids.pr25]);
  for (const table of ["scholarship_scheme", "opportunity_listing", "service_activity", "sport_team", "study_group", "library_item"]) await owner.query(`DELETE FROM ${table} WHERE id=$1`, [ids.pr25]);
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

test("PR-025: scholarships, representatives, careers, sports, clubs, volunteering, study groups, loans, discussions, corrections, grading and the office's people lists show the corrected name", async () => {
  const admin = as.get("admin")!, riya = as.get("faculty")!, both = [learner, waiting], id = ids.pr25, shown = [corrected, waitingName].sort();
  const ours = (names: (string | null | undefined)[]) => [...new Set(names.filter((n): n is string => !!n?.includes(word)))].sort();
  const put = (table: string, row: Record<string, unknown>) => owner.query(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map((_, n) => `$${n + 1}`).join(",")})`, Object.values(row));
  const [ahead, before] = [30, -1].map(n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)), now = new Date(), a = admin.account, r = riya.account;
  await put("scholarship_scheme", { institution_id: i, id, name: `Aid ${tag}`, sponsor: "Fictional", summary: "Fictional", min_semester: 1, max_semester: 8, closes_on: ahead, posted_by: a });
  await put("opportunity_listing", { institution_id: i, id, kind: "placement", title: `Post ${tag}`, sponsor: "Fictional", eligibility: "Fictional", source_url: "https://example.invalid", deadline: ahead, verified_by: a });
  await put("service_activity", { institution_id: i, id, coordinator_id: r, coordinator_role: "faculty", published_by: a, title: `Drive ${tag}`, description: "Fictional", location: "Fictional", starts_on: before, ends_on: ahead });
  await put("sport_team", { institution_id: i, id, sport: "Chess", name: `Chess ${tag}`, created_by: a });
  await put("study_group", { institution_id: i, id, offering_id: f.offering, capacity: 5, name: `Group ${tag}`, created_by: learner });
  await put("library_item", { institution_id: i, id, title: `Book ${tag}`, author: "Fictional", copies: 1, created_by: a });
  // A club led by another student, who sees its member list.
  const leader = as.get("student")!;
  await put("club_proposal", { institution_id: i, id, founder_id: leader.account, category_id: "technical", name: `Club ${tag}`, purpose: "Fictional", rules: "Fictional", joining: "open", audience: "campus", state: "approved" });
  await put("club", { institution_id: i, id });
  await put("club_member", { institution_id: i, club_id: id, account_id: leader.account, state: "active" });
  await put("club_grant", { institution_id: i, club_id: id, account_id: leader.account, kind: "lead" });
  for (const student_id of both) {
    await put("student_representative", { institution_id: i, student_id, position: `Member ${student_id}`, basis: "appointed", reason: "Fictional", recorded_by: a });
    await put("scholarship_application", { institution_id: i, scheme_id: id, student_id, statement: "Fictional", checks: "[]", eligible: true });
    await put("opportunity_application", { institution_id: i, listing_id: id, student_id, state: "submitted", submitted_at: now, statement: "Fictional" });
    await put("service_contribution", { institution_id: i, activity_id: id, student_id, served_on: before, hours: 1, summary: "Fictional" });
    await put("team_player", { institution_id: i, team_id: id, student_id });
    await put("sport_player_profile", { institution_id: i, student_id, sport: "Chess", position: "First board", visible: true, audience: "college" });
    await put("study_group_member", { institution_id: i, group_id: id, student_id });
    await put("course_discussion", { institution_id: i, offering_id: f.offering, author_id: student_id, author_role: "student", title: `Question ${tag}`, body: "Fictional" });
    await put("attendance_correction", { institution_id: i, session_id: ids.session, student_id, challenged_revision: 1, reason: "Fictional" }).catch(error => { if (error.code !== "23503") throw error; });
    await put("club_member", { institution_id: i, club_id: id, account_id: student_id, state: "active" });
  }
  await put("custody_loan", { institution_id: i, book_id: id, borrower_id: learner, issued_by: a, due_on: ahead });
  const student: Scope = { institution: i, account: learner, role: "student" };
  const lists: Record<string, (string | null | undefined)[]> = {
    scholarships: (await scholarshipApplications(admin)).map(x => x.student),
    representatives: (await representatives(admin)).map(x => x.student),
    careers: (await placementApplicants(admin)).map(x => x.name),
    volunteering: (await volunteeringView(riya)).coordinating.flatMap(x => x.entries.map(e => e.student)),
    "sport teams": (await sportsOverview(admin)).teams.flatMap(t => t.requests.map(p => p.name)),
    "player profiles": (await sportProfiles(admin)).map(p => p.name),
    "study groups": (await studyGroups(student)).flatMap(g => g.members.map(m => m.name)),
    discussion: ((await courseDiscussion(riya, f.offering)) ?? []).map(t => t.author),
    grading: (await submissions(riya, ids.a1)).map(x => x.name),
    "desk borrowers": (await deskBorrowers(admin)).map(p => p.name),
    "office people": (await institutionCatalog(admin)).grants.map(g => g.account_name),
    "office rosters": (await adminCatalog(admin)).roster.map(x => x.person),
  };
  for (const [list, names] of Object.entries(lists)) assert.deepEqual(ours(names), shown, list);
  for (const [list, names] of Object.entries({ loans: (await loans(admin)).map(l => l.borrower), "library desk": (await libraryDeskLoans(admin)).map(l => l.borrower) })) assert.deepEqual(ours(names), [corrected], list);
  assert.deepEqual(ours(((await clubView(leader, id))?.people ?? []).map(m => m.name)), shown, "club members");
  assert.ok((await resumeDraft(student))!.startsWith(corrected), "the resume draft starts with the corrected name");
  assert.ok((await corrections(riya)).every(c => !c.student.includes(signInName)));
  // The audit log shows the corrected name and finds the person by either name.
  await owner.query("INSERT INTO audit_event (institution_id,actor_id,action,entity_id) VALUES ($1,$2,'test.named',$3)", [i, learner, id]);
  for (const actor of [corrected, signInName]) assert.deepEqual((await auditEvents(admin, { action: "test.named", actor, page: 1 }))!.rows.map(e => e.actor), [corrected]);
});
