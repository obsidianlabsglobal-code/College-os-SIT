// covers: GU-001, GU-002, GU-003, GU-004, GU-005, GU-006, GU-007, GU-008, GU-009, GU-010, GU-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { draftNotice, notices, publishNotice, requests } from "../lib/connected";
import {
  acceptGuardianInvitation, cancelGuardianMeeting, checkGuardianIdentity, confirmGuardianLink, decideGuardianMeeting, endGuardianLink, grantGuardianAccess,
  guardianAttendance, guardianHome, guardianMeetings, guardianMessages, guardianNotices, guardianOverview, guardianPolicy, guardianProgress, guardianRequests,
  guardianTransport, inviteGuardian, leaveGuardianLink, myGuardianLinks, officeGuardianLinks, raiseGuardianRequest, recordGuardianMeeting,
  recordGuardianPolicyApproval, recordGuardianRelationship, replyToGuardian, requestGuardianMeeting, revokeGuardianGrant, sendGuardianMessage,
  teacherGuardianInbox, withdrawGuardianPolicy, type GuardianActor,
} from "../lib/guardian";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { demoEmail, fixtures, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { publishedMarksOf, type PublishedMarks } from "../lib/published-marks";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

// Fictional people and records only. Built against the PROPOSED policy in docs/GUARDIAN_POLICY_PROPOSAL.md.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const guardians: GuardianActor[] = [];
const decisions: string[] = [];
const cleanup = { assignment: randomUUID(), room: randomUUID(), series: randomUUID(), trip: "" , route: `GU-${tag}`, bus: `Guardian bus ${tag}` };
let office: { account: string; granted: boolean };
// Other test files may leave published results or classes for the seeded student, so expectations are relative to them.
let baseline: PublishedMarks;
let session = { day: "", time: "" };
const refused = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const notShared = (run: () => Promise<unknown>) => refused(run, /not available/);
const localAt = (days: number, hour: number) =>
  `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000))}T${String(hour).padStart(2, "0")}:00`;

async function newGuardian(name: string) {
  const id = `guardian-${tag}-${guardians.length}`;
  const email = `${id}@nexus.example.invalid`;
  await owner.query('INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())', [id, "", email]);
  const actor = { id, email };
  guardians.push(actor);
  return { ...actor, name };
}
const gateOn = async () => decisions.push(await recordGuardianPolicyApproval(as.get("admin")!, { approvedBy: "Fictional Principal",
  approvedOn: localAt(0, 0).slice(0, 10), version: "NEXUS-GU-PROPOSAL-1", reference: `Fictional governing body minute ${tag}` }));
const gateOff = async () => decisions.push(await withdrawGuardianPolicy(as.get("admin")!, { reason: `Fictional pause ${tag}` }));
/** Invitation by the student, acceptance by the guardian, identity verified by the office. */
async function activeLink(student: Scope, guardian: { id: string; email: string; name: string }) {
  // A student may hold three open links; close this file's earlier ones first.
  await owner.query(`UPDATE guardian_link SET ended_at=now(),ended_by=student_id,end_reason='student_ended'
    WHERE student_id=$1 AND guardian_email LIKE $2 AND ended_at IS NULL`, [student.account, `guardian-${tag}-%`]);
  const link = await inviteGuardian(student, { email: guardian.email, relationship: "parent" });
  await acceptGuardianInvitation(guardian, { link, name: guardian.name });
  await checkGuardianIdentity(as.get("admin")!, { link, evidence: "government_photo_id", outcome: "verified" });
  return link;
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  // A published result and a conducted class for Asha Sen on the seeded course.
  const student = as.get("student")!.account, faculty = as.get("faculty")!.account;
  baseline = await publishedMarksOf(owner, i, student);
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',20,now()-interval '5 days')`, [i, cleanup.assignment, fixtures.offering, `Guardian lab ${tag}`]);
  const { rows: [submission] } = await owner.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
    VALUES ($1,$2,$3,'x',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [i, cleanup.assignment, student]);
  await owner.query(`INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,15,'Private feedback ${tag}',now())`, [i, submission.id]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional',40)", [i, cleanup.room, `Guardian room ${tag}`]);
  const minute = Math.floor(Math.random() * 50);
  const { rows: [created] } = await owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    VALUES ($1,$2,$3,$4,$5,$6,tstzrange(date_trunc('day',now())-interval '9 days'+make_interval(hours=>2,mins=>$7),date_trunc('day',now())-interval '9 days'+make_interval(hours=>2,mins=>$7+5)),
      'conducted',$5,now()-interval '9 days') RETURNING id,to_char(lower(slot) AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS day,
      to_char(lower(slot) AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS time`, [i, cleanup.series, fixtures.offering, fixtures.section, faculty, cleanup.room, minute]);
  session = { day: created.day, time: created.time };
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, created.id, faculty]);
  await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,'present')", [i, created.id, student]);
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id,reason) VALUES ($1,$2,2,$3,'Corrected')", [i, created.id, faculty]);
  await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,2,$3,'absent')", [i, created.id, student]);
  // A published route with today's trip, chosen by Asha Sen.
  office = await grantFakeTransportOffice(owner);
  const transport: Scope = { institution: i, account: office.account, role: "transport" };
  const route = await changeTransportCatalog(transport, { operation: "create-route", code: cleanup.route, title: `Guardian line ${tag}`, direction: "inbound" });
  await changeTransportCatalog(transport, { operation: "publish-stops", route, expected: 0, stops: [
    { label: `Private stop ${tag}`, offset: 0, lat: 12.3, lon: 76.6 }, { label: `College gate ${tag}`, offset: 25, lat: 12.31, lon: 76.61 }] });
  const vehicle = await changeTransportCatalog(transport, { operation: "create-vehicle", title: cleanup.bus, seats: 30, capacity: 35 });
  const schedule = await changeTransportCatalog(transport, { operation: "create-schedule", route, vehicle, weekday: 3, departure: "07:00" });
  const stops = (await transportCatalog(transport))!.routes.find(r => r.id === route)!.stops;
  await owner.query("INSERT INTO transport_choice (institution_id,student_id,route_id,stop_id) VALUES ($1,$2,$3,$4)", [i, student, route, stops[0].id]);
  const { rows: [trip] } = await owner.query(`INSERT INTO transport_trip (institution_id,schedule_id,route_id,revision,vehicle_id,service_on,scheduled_departure_at,mode,state,created_by)
    VALUES ($1,$2,$3,1,$4,(now() AT TIME ZONE 'Asia/Kolkata')::date,((now() AT TIME ZONE 'Asia/Kolkata')::date+time '23:40') AT TIME ZONE 'Asia/Kolkata','simulated','scheduled',$5) RETURNING id`,
  [i, schedule, route, vehicle, office.account]);
  cleanup.trip = trip.id;
});

after(async () => {
  try {
    const links = "SELECT id FROM guardian_link WHERE guardian_email LIKE $1";
    const like = `guardian-${tag}-%`;
    await owner.query(`DELETE FROM service_request WHERE guardian_link_id IN (${links})`, [like]);
    await owner.query(`DELETE FROM guardian_meeting WHERE link_id IN (${links})`, [like]);
    await owner.query(`DELETE FROM guardian_message WHERE link_id IN (${links})`, [like]);
    await owner.query(`DELETE FROM guardian_grant WHERE link_id IN (${links})`, [like]);
    await owner.query("DELETE FROM guardian_link WHERE guardian_email LIKE $1", [like]);
    await owner.query("DELETE FROM guardian_policy_decision WHERE id=ANY($1) OR policy_reference LIKE $2", [decisions, `%${tag}`]);
    await owner.query("DELETE FROM notice WHERE title LIKE $1", [`% ${tag}`]);
    await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [i, cleanup.assignment]);
    await owner.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=$2", [i, cleanup.assignment]);
    await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [i, cleanup.assignment]);
    const sessions = "SELECT id FROM class_session WHERE institution_id=$1 AND series_id=$2";
    await owner.query(`DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id IN (${sessions})`, [i, cleanup.series]);
    await owner.query(`DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id IN (${sessions})`, [i, cleanup.series]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND series_id=$2", [i, cleanup.series]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, cleanup.room]);
    await owner.query("DELETE FROM account_suspension WHERE reason LIKE $1", [`% ${tag}`]);
    await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [i, cleanup.trip || null]);
    await clearTransportFixture(owner, [cleanup.route], [cleanup.bus], office);
    await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [guardians.map(g => g.id)]);
  } finally {
    await Promise.all([db.end(), owner.end()]);
  }
});

test("the switch: off by default, only the office records an approval or a withdrawal, and while off nothing can start", async () => {
  const admin = as.get("admin")!, student = as.get("student")!;
  const guardian = await newGuardian("Kiran Sen");
  assert.equal((await guardianPolicy(student)).on, false, "guardian access starts off");
  await refused(() => inviteGuardian(student, { email: guardian.email, relationship: "parent" }), /switched off/);
  await refused(() => recordGuardianRelationship(admin, { student: student.account, email: guardian.email, relationship: "parent" }), /switched off/);
  await refused(() => recordGuardianPolicyApproval(student, { approvedBy: "Me", approvedOn: localAt(0, 0).slice(0, 10), version: "1", reference: `x ${tag}` }));
  await refused(() => recordGuardianPolicyApproval(as.get("principal")!, { approvedBy: "Me", approvedOn: localAt(0, 0).slice(0, 10), version: "1", reference: `x ${tag}` }));
  await refused(() => recordGuardianPolicyApproval(admin, { approvedBy: "Fictional Principal", approvedOn: localAt(3, 0).slice(0, 10), version: "1", reference: `x ${tag}` }), /future/);
  await refused(() => withdrawGuardianPolicy(admin, { reason: "not on" }), /switched off/);
  await gateOn();
  const policy = await guardianPolicy(admin);
  assert.equal(policy.on, true);
  assert.deepEqual([policy.history[0].approved_by, policy.history[0].policy_version], ["Fictional Principal", "NEXUS-GU-PROPOSAL-1"]);
  assert.deepEqual((await guardianPolicy(student)).history, [], "only the office sees who decided");
  assert.equal((await guardianPolicy({ ...as.get("tenant")!, role: "admin" })).on, false, "another college stays off");
  const audit = (await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, decisions.at(-1)])).rows;
  assert.deepEqual(audit, [{ action: "guardian.policy_approved", actor_id: admin.account }]);
});

test("GU-001 / GU-002: a guardian uses a separate verified account, the student confirms, and the office records only the check outcome", async () => {
  const student = as.get("student")!, admin = as.get("admin")!;
  const guardian = await newGuardian("Kiran Sen"), stranger = await newGuardian("Not invited");
  await refused(() => inviteGuardian(student, { email: demoEmail("student"), relationship: "parent" }), /your/);
  await refused(() => inviteGuardian(student, { email: demoEmail("faculty"), relationship: "parent" }), /college account/);
  await refused(() => inviteGuardian(as.get("faculty")!, { email: guardian.email, relationship: "parent" }));
  await refused(() => inviteGuardian({ ...as.get("tenant")!, institution: i }, { email: guardian.email, relationship: "parent" }), /not available/);
  const link = await inviteGuardian(student, { email: guardian.email.toUpperCase(), relationship: "parent" });
  await refused(() => inviteGuardian(student, { email: guardian.email, relationship: "parent" }), /already invited/);
  await refused(() => checkGuardianIdentity(admin, { link, evidence: "government_photo_id", outcome: "verified" }), /not waiting/);
  assert.deepEqual((await guardianHome(stranger)).invitations, [], "only the invited email sees the invitation");
  await notShared(() => acceptGuardianInvitation(stranger, { link, name: "Not invited" }));
  await owner.query('UPDATE "user" SET "emailVerified"=false WHERE id=$1', [guardian.id]);
  await notShared(() => acceptGuardianInvitation(guardian, { link, name: guardian.name }));
  await owner.query('UPDATE "user" SET "emailVerified"=true WHERE id=$1', [guardian.id]);
  assert.equal((await guardianHome(guardian)).invitations[0]?.student, "Asha Sen");
  await acceptGuardianInvitation(guardian, { link, name: guardian.name });
  await notShared(() => acceptGuardianInvitation(guardian, { link, name: guardian.name }));
  assert.equal((await myGuardianLinks(student)).find(l => l.id === link)?.state, "waiting_for_check");
  await refused(() => grantGuardianAccess(student, { link, types: ["progress"], purpose: "Fees planning", days: 30 }), /not active/);
  await refused(() => checkGuardianIdentity({ ...as.get("tenant")!, role: "admin" }, { link, evidence: "government_photo_id", outcome: "verified" }));
  await refused(() => checkGuardianIdentity(as.get("faculty")!, { link, evidence: "government_photo_id", outcome: "verified" }));
  assert.ok((await officeGuardianLinks(admin)).some(l => l.id === link && l.state === "waiting_for_check" && l.guardian_name === "Kiran Sen"));
  await checkGuardianIdentity(admin, { link, evidence: "government_photo_id", outcome: "verified" });
  const row = (await owner.query("SELECT evidence_type,identity_outcome,identity_checked_by FROM guardian_link WHERE id=$1", [link])).rows[0];
  assert.deepEqual(row, { evidence_type: "government_photo_id", identity_outcome: "verified", identity_checked_by: admin.account });
  assert.equal((await guardianHome(guardian)).links.find(l => l.id === link)?.state, "active");

  // An office-recorded relationship needs the student's own confirmation; a failed identity check ends the link.
  const second = await newGuardian("Uma Sen");
  const recorded = await recordGuardianRelationship(admin, { student: student.account, email: second.email, relationship: "legal_guardian" });
  await refused(() => recordGuardianRelationship(admin, { student: as.get("faculty")!.account, email: `x-${second.email}`, relationship: "parent" }), /current student/);
  await acceptGuardianInvitation(second, { link: recorded, name: second.name });
  await checkGuardianIdentity(admin, { link: recorded, evidence: "college_admission_record", outcome: "verified" });
  assert.equal((await myGuardianLinks(student)).find(l => l.id === recorded)?.state, "waiting_for_student");
  await notShared(() => confirmGuardianLink(as.get("outsider")!, recorded));
  await confirmGuardianLink(student, recorded);
  assert.equal((await myGuardianLinks(student)).find(l => l.id === recorded)?.state, "active");
  await endGuardianLink(student, recorded);

  const third = await newGuardian("Not who they say");
  const doubtful = await inviteGuardian(student, { email: third.email, relationship: "other_family" });
  await acceptGuardianInvitation(third, { link: doubtful, name: third.name });
  await checkGuardianIdentity(admin, { link: doubtful, evidence: "other", outcome: "not_verified" });
  assert.equal((await myGuardianLinks(student)).find(l => l.id === doubtful)?.state, "ended");
  const actions = (await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, link])).rows.map(r => r.action);
  assert.deepEqual(actions, ["guardian.invited", "guardian.accepted", "guardian.identity_verified"]);

  // A guardian account must stay separate: once it holds a college membership, nothing is active.
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, guardian.id]);
  assert.equal((await guardianHome(guardian)).links.find(l => l.id === link)?.state, "paused");
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [i, guardian.id]);
  await endGuardianLink(student, link);
});

test("GU-003 / GU-004: grants are record-specific, purpose-bound and at most 180 days; revoking stops the next read", async () => {
  const student = as.get("student")!;
  const guardian = await newGuardian("Kiran Sen");
  const link = await activeLink(student, guardian);
  await notShared(() => guardianProgress(guardian, link));
  await refused(() => grantGuardianAccess(student, { link, types: ["progress"], purpose: "Planning", days: 181 }));
  await refused(() => grantGuardianAccess(student, { link, types: ["grades"], purpose: "Planning", days: 30 }));
  await refused(() => grantGuardianAccess(student, { link, types: ["service_requests"], purpose: "Planning", days: 30 }), /which kinds/);
  await refused(() => grantGuardianAccess(as.get("outsider")!, { link, types: ["progress"], purpose: "Planning", days: 30 }), /not active/);
  const grant = await grantGuardianAccess(student, { link, types: ["progress"], purpose: "Planning next semester", days: 30 });
  const overview = await guardianOverview(guardian, link);
  assert.deepEqual(overview?.types, ["progress"]);
  assert.equal((await guardianProgress(guardian, link)).marks, baseline.marks + 15);
  await notShared(() => guardianAttendance(guardian, link));
  const history = (await myGuardianLinks(student)).find(l => l.id === link)!.grants;
  assert.equal(history[0].purpose, "Planning next semester");
  assert.ok(history[0].last_used, "the student sees when a grant was last used");

  // Revoked mid-session: the next read is refused, with no cached answer.
  await refused(() => revokeGuardianGrant(as.get("outsider")!, grant), /not active/);
  await revokeGuardianGrant(student, grant);
  await notShared(() => guardianProgress(guardian, link));
  assert.equal(await guardianOverview(guardian, link), null);
  await refused(() => revokeGuardianGrant(student, grant), /not active/);

  // Expired grants give nothing.
  const expiring = await grantGuardianAccess(student, { link, types: ["progress"], purpose: "Short look", days: 1 });
  await guardianProgress(guardian, link);
  await owner.query("UPDATE guardian_grant SET starts_at=now()-interval '2 days',expires_at=now()-interval '1 second' WHERE id=$1", [expiring]);
  await notShared(() => guardianProgress(guardian, link));

  // The switch off stops every read at once; on again, the live grant works again.
  await grantGuardianAccess(student, { link, types: ["progress"], purpose: "Again", days: 10 });
  await gateOff();
  await notShared(() => guardianProgress(guardian, link));
  await refused(() => grantGuardianAccess(student, { link, types: ["progress"], purpose: "While off", days: 10 }), /not active/);
  await gateOn();
  assert.equal((await guardianProgress(guardian, link)).results, baseline.results + 1);

  // A suspended or departed student shares nothing.
  await owner.query("INSERT INTO account_suspension (institution_id,account_id,reason,suspended_by) VALUES ($1,$2,$3,$4)",
    [i, student.account, `Fictional hold ${tag}`, as.get("admin")!.account]);
  await notShared(() => guardianProgress(guardian, link));
  await owner.query("UPDATE account_suspension SET lifted_at=now() WHERE account_id=$1 AND reason=$2", [student.account, `Fictional hold ${tag}`]);
  assert.equal((await guardianProgress(guardian, link)).results, baseline.results + 1);

  // Ending the link (by the guardian) stops everything; uses are audited with metadata only.
  const uses = (await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, grant])).rows;
  assert.deepEqual(uses.map(u => u.action).sort(), ["guardian.grant_given", "guardian.grant_revoked", "guardian.used.progress.read"]);
  await leaveGuardianLink(guardian, link);
  await notShared(() => guardianProgress(guardian, link));
});

test("GU-005 / GU-006: progress is the published summary only; attendance is each class's latest record on current courses", async () => {
  const student = as.get("student")!;
  const guardian = await newGuardian("Kiran Sen"), other = await newGuardian("Other parent");
  const link = await activeLink(student, guardian);
  await grantGuardianAccess(student, { link, types: ["progress", "attendance"], purpose: "Follow studies", days: 60 });
  const progress = await guardianProgress(guardian, link);
  assert.deepEqual([progress.results, progress.marks, progress.max], [baseline.results + 1, baseline.marks + 15, baseline.max + 20]);
  assert.equal(progress.percent, (Math.floor((1000 * progress.marks) / progress.max) / 10).toFixed(1));
  assert.ok(!JSON.stringify(progress).includes("Private feedback"), "feedback is never included");
  const attendance = await guardianAttendance(guardian, link);
  assert.deepEqual(attendance.filter(a => a.day === session.day && a.time === session.time).map(a => [a.course, a.status]),
    [["Introduction to Programming", "absent"]], "the corrected revision wins");
  // Another student's guardian cannot use this link; another student's link gives nothing to this guardian.
  const outsiderLink = await activeLink(as.get("outsider")!, other);
  await grantGuardianAccess(as.get("outsider")!, { link: outsiderLink, types: ["progress"], purpose: "x x x", days: 5 });
  await notShared(() => guardianProgress(other, link));
  await notShared(() => guardianProgress(guardian, outsiderLink));
  assert.equal((await guardianProgress(other, outsiderLink)).results, 0);
  await notShared(() => guardianProgress(guardian, "not-a-uuid"));
});

test("GU-007: only published, current office notices shared with guardians, from the student's own college", async () => {
  const student = as.get("student")!, admin = as.get("admin")!;
  const guardian = await newGuardian("Kiran Sen");
  const link = await activeLink(student, guardian);
  await grantGuardianAccess(student, { link, types: ["notices"], purpose: "College news", days: 30 });
  const shared = await draftNotice(admin, `Parents meeting ${tag}`, "Fictional parents meeting on Saturday.", undefined, { forGuardians: true });
  const draft = await draftNotice(admin, `Draft for parents ${tag}`, "Not yet.", undefined, { forGuardians: true });
  const internal = await draftNotice(admin, `Staff only ${tag}`, "Internal.", undefined, {});
  await publishNotice(admin, shared);
  await publishNotice(admin, internal);
  await refused(() => draftNotice(as.get("faculty")!, `Teacher to parents ${tag}`, "x", fixtures.offering, { forGuardians: true }), /whole college/);
  await owner.query(`INSERT INTO notice (institution_id,author_id,author_role,title,body,published_at,for_guardians) VALUES ($1,$2,'admin',$3,'x',now(),true)`,
    [fixtures.otherInstitution, admin.account, `Other college parents ${tag}`]);
  const titles = (await guardianNotices(guardian, link)).map(n => n.title);
  assert.ok(titles.includes(`Parents meeting ${tag}`));
  for (const hidden of [`Draft for parents ${tag}`, `Staff only ${tag}`, `Other college parents ${tag}`]) assert.ok(!titles.includes(hidden), hidden);
  assert.ok((await notices(student, "published")).some(n => n.id === shared && n.for_guardians), "students see what guardians are told");
  await notShared(() => guardianAttendance(guardian, link));
  assert.ok(draft);
});

test("GU-008: messages go only to the student's current teachers, in the app, while the grant is live", async () => {
  const student = as.get("student")!, faculty = as.get("faculty")!, replacement = as.get("replacement")!;
  const guardian = await newGuardian("Kiran Sen");
  const link = await activeLink(student, guardian);
  const grant = await grantGuardianAccess(student, { link, types: ["messages"], purpose: "Talk to teachers", days: 30 });
  const threads = await guardianMessages(guardian, link);
  assert.ok(threads.some(t => t.name === "Riya Rao" && t.role === "Teacher"), "the course teacher is offered");
  assert.ok(!threads.some(t => t.name === "Rohan Roy"), "a teacher who does not teach the student is not");
  await refused(() => sendGuardianMessage(guardian, { link, faculty: replacement.account, body: "Hello" }), /current teachers/);
  await refused(() => replyToGuardian(faculty, { link, body: "Unprompted" }), /closed/);
  await sendGuardianMessage(guardian, { link, faculty: faculty.account, body: `How is Asha doing? ${tag}` });
  const inbox = await teacherGuardianInbox(faculty);
  assert.equal(inbox.threads.find(t => t.link === link)?.messages[0].body, `How is Asha doing? ${tag}`);
  assert.deepEqual((await teacherGuardianInbox(replacement)).threads.filter(t => t.link === link), [], "a teacher who does not teach the student sees nothing");
  await refused(() => replyToGuardian(replacement, { link, body: "Not mine" }), /closed/);
  await refused(() => replyToGuardian(student, { link, body: "Not a teacher" }));
  await replyToGuardian(faculty, { link, body: "Doing well." });
  assert.deepEqual((await guardianMessages(guardian, link)).find(t => t.faculty === faculty.account)!.messages.map(m => [m.mine, m.body]), [[true, `How is Asha doing? ${tag}`], [false, "Doing well."]]);
  await revokeGuardianGrant(student, grant);
  assert.deepEqual((await teacherGuardianInbox(faculty)).threads.filter(t => t.link === link), [], "revoking closes the conversation for the teacher too");
  await refused(() => replyToGuardian(faculty, { link, body: "After revoke" }), /closed/);
  await notShared(() => sendGuardianMessage(guardian, { link, faculty: faculty.account, body: "After revoke" }));
});

test("GU-009: a guardian raises only delegated request kinds, as the student's request in the office queue", async () => {
  const student = as.get("student")!, admin = as.get("admin")!;
  const guardian = await newGuardian("Kiran Sen");
  const link = await activeLink(student, guardian);
  await grantGuardianAccess(student, { link, types: ["service_requests"], categories: ["enrollment_letter"], purpose: "Scholarship paperwork", days: 30 });
  await refused(() => raiseGuardianRequest(guardian, { link, category: "fees", description: "Fee receipt" }), /not delegated/);
  const id = await raiseGuardianRequest(guardian, { link, category: "enrollment_letter", description: `Bonafide for scholarship ${tag}` });
  assert.deepEqual((await guardianRequests(guardian, link)).requests.map(r => [r.id, r.status]), [[id, "submitted"]]);
  assert.ok((await requests(student)).some(r => r.id === id && r.by_guardian), "the student sees it with their own requests");
  assert.ok((await requests(admin)).some(r => r.id === id && r.by_guardian && r.student === "Asha Sen"));
  const job = (await owner.query("SELECT j.rule_key FROM job j JOIN audit_event e ON e.id=j.event_id WHERE e.entity_id=$1", [id])).rows;
  assert.ok(job.some(r => r.rule_key === "request-submitted-route"), "it is routed like any other request");
  await refused(() => raiseGuardianRequest(guardian, { link, category: "enrollment_letter", description: "" }));
});

test("GU-010: transport shows the route and today's trips only, never the stop", async () => {
  const student = as.get("student")!;
  const guardian = await newGuardian("Kiran Sen");
  const link = await activeLink(student, guardian);
  await notShared(() => guardianTransport(guardian, link));
  await grantGuardianAccess(student, { link, types: ["transport"], purpose: "Pickup planning", days: 30 });
  const view = await guardianTransport(guardian, link);
  assert.equal(view.route, `Guardian line ${tag}`);
  assert.deepEqual(view.trips, [{ departs: "23:40", arrives: "00:05", status: "scheduled" }]);
  assert.ok(!JSON.stringify(view).includes("Private stop"), "the student's stop is never shown");
});

test("GU-011: a guardian requests a meeting, the teacher accepts with a place and records attendance", async () => {
  const student = as.get("student")!, faculty = as.get("faculty")!;
  const guardian = await newGuardian("Kiran Sen");
  const link = await activeLink(student, guardian);
  await grantGuardianAccess(student, { link, types: ["meetings"], purpose: "Parent-teacher meeting", days: 30 });
  const teachers = (await guardianMeetings(guardian, link)).teachers.map(t => t.name);
  assert.ok(teachers.includes("Riya Rao") && !teachers.includes("Rohan Roy"));
  await refused(() => requestGuardianMeeting(guardian, { link, faculty: as.get("replacement")!.account, topic: "Progress", at: localAt(3, 10) }), /current teachers/);
  await refused(() => requestGuardianMeeting(guardian, { link, faculty: faculty.account, topic: "Progress", at: localAt(-1, 10) }), /12 hours/);
  const meeting = await requestGuardianMeeting(guardian, { link, faculty: faculty.account, topic: `Progress ${tag}`, at: localAt(3, 10) });
  const declined = await requestGuardianMeeting(guardian, { link, faculty: faculty.account, topic: `Second ${tag}`, at: localAt(4, 10) });
  await refused(() => decideGuardianMeeting(as.get("replacement")!, { meeting, decision: "accept", place: "Room 1" }), /not waiting/);
  await decideGuardianMeeting(faculty, { meeting, decision: "accept", place: "Staff room 2" });
  await decideGuardianMeeting(faculty, { meeting: declined, decision: "decline", note: "Please pick another week." });
  await refused(() => recordGuardianMeeting(faculty, { meeting, held: true }), /cannot be recorded/);
  const mine = (await guardianMeetings(guardian, link)).meetings;
  assert.deepEqual(mine.map(m => [m.topic, m.state, m.place]).sort(), [[`Progress ${tag}`, "accepted", "Staff room 2"], [`Second ${tag}`, "declined", null]]);
  await owner.query("UPDATE guardian_meeting SET starts_at=now()-interval '1 hour' WHERE id=$1", [meeting]);
  await refused(() => cancelGuardianMeeting(guardian, { link, meeting }), /cannot be cancelled/);
  await recordGuardianMeeting(faculty, { meeting, held: true });
  assert.equal((await guardianMeetings(guardian, link)).meetings.find(m => m.id === meeting)?.state, "held");
  const third = await requestGuardianMeeting(guardian, { link, faculty: faculty.account, topic: `Third ${tag}`, at: localAt(5, 11) });
  await cancelGuardianMeeting(guardian, { link, meeting: third });
  assert.ok((await teacherGuardianInbox(faculty)).meetings.some(m => m.id === third && m.state === "cancelled"));
  const actions = (await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, meeting])).rows.map(r => r.action);
  assert.deepEqual(actions, ["guardian.meeting_requested", "guardian.meeting_accepted", "guardian.meeting_held"]);
});

test("other colleges: a verified link and grant at a college whose switch is off give nothing, and no office reaches across", async () => {
  const tenant = as.get("tenant")!;
  const guardian = await newGuardian("Far away");
  const { rows: [link] } = await owner.query(`INSERT INTO guardian_link (institution_id,student_id,guardian_email,relationship,initiated_by,created_by,student_confirmed_at,
      guardian_id,guardian_name,guardian_accepted_at,evidence_type,identity_outcome,identity_checked_by,identity_checked_at)
    VALUES ($1,$2,$3,'parent','student',$2,now(),$4,'Far away',now(),'other','verified',$5,now()) RETURNING id`,
  [fixtures.otherInstitution, tenant.account, guardian.email, guardian.id, as.get("admin")!.account]);
  await owner.query(`INSERT INTO guardian_grant (institution_id,link_id,record_types,purpose,granted_by,expires_at) VALUES ($1,$2,'{progress,notices}','Fictional',$3,now()+interval '5 days')`,
    [fixtures.otherInstitution, link.id, tenant.account]);
  await notShared(() => guardianProgress(guardian, link.id));
  assert.equal((await guardianHome(guardian)).links[0]?.state, "paused");
  await notShared(() => endGuardianLink(as.get("admin")!, link.id));
  await refused(() => checkGuardianIdentity(as.get("admin")!, { link: link.id, evidence: "other", outcome: "not_verified" }), /not waiting/);
  assert.ok(!(await officeGuardianLinks(as.get("admin")!)).some(l => l.id === link.id));
  // Once that college switches on (by its own record), only its own notices reach the guardian.
  const { rows: [decision] } = await owner.query(`INSERT INTO guardian_policy_decision (institution_id,state,approved_by,approved_on,policy_version,policy_reference,recorded_by)
    VALUES ($1,'approved','Fictional chair',current_date,'P1',$2,$3) RETURNING id`, [fixtures.otherInstitution, `Other college ${tag}`, as.get("admin")!.account]);
  decisions.push(decision.id);
  await draftNotice(as.get("admin")!, `Home college parents ${tag}`, "x", undefined, { forGuardians: true }).then(id => publishNotice(as.get("admin")!, id));
  assert.ok(!(await guardianNotices(guardian, link.id)).some(n => n.title === `Home college parents ${tag}`));
  assert.equal((await guardianProgress(guardian, link.id)).results, 0);
});
