// Batch P: proctor diary, department parent–teacher meetings, anti-ragging reports with a sealed reporter identity.
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addProctorMeeting, proctorRecord, proctorRecords, saveProctorSummary } from "../lib/proctor-diary";
import { cancelParentMeeting, editParentMeeting, meetingSections, parentMeetings, recordParentMeetingOutcome, scheduleParentMeeting } from "../lib/parent-teacher";
import { addRaggingNote, changeCommittee, closeRaggingReport, committee, committeeCandidates, ownRaggingReports, raggingReports,
  recordUndertaking, reportRagging, revealRaggingReporter, undertakings } from "../lib/anti-ragging";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const i = f.institution;
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "hod", "principal", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

async function endMembership(alias: string, role: string, run: () => Promise<void>) {
  const { rows } = await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL RETURNING id",
    [i, id.get(alias), role]);
  try { await run(); } finally { await owner.query("UPDATE membership SET ended_at=NULL WHERE id=ANY($1::uuid[])", [rows.map(r => r.id)]); }
}
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());

test("a mentor keeps a dated diary with a snapshot; the HOD reads their department only; others are refused", async () => {
  const riya = as("faculty", "faculty"), rohan = as("replacement", "faculty"), hod = as("hod", "hod");
  const made: string[] = [];
  const pairs = (await owner.query<{ id: string }>(`INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES
    ($1,$2,$3,$4),($1,$5,$6,$4) RETURNING id`, [i, riya.account, id.get("student"), id.get("admin"), rohan.account, id.get("outsider")])).rows.map(r => r.id);
  const [asha, neel] = pairs;
  const assessment = (await owner.query<{ id: string }>(`INSERT INTO internal_assessment (institution_id,offering_id,name,max_marks,created_by,published_by,published_at)
    VALUES ($1,$2,'Diary test IA',30,$3,$3,clock_timestamp()) RETURNING id`, [i, f.offering, riya.account])).rows[0].id;
  try {
    await owner.query("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,recorded_by) VALUES ($1,$2,$3,1,5,$4)",
      [i, assessment, id.get("student"), riya.account]);
    const entry = { assignment: asha, met_on: today(), topic: "Attendance in the lab course", agreed_action: "Attend every lab next week", parent_contact: "call" };
    // Denials: a mentor of someone else, wrong role, other college, ended membership, future date, invalid contact method.
    await assert.rejects(addProctorMeeting(rohan, entry), /unavailable/);
    for (const who of [hod, as("admin", "admin"), as("student", "student"), as("faculty", "faculty", f.otherInstitution)])
      await assert.rejects(addProctorMeeting(who, entry), /unavailable/);
    await endMembership("faculty", "faculty", async () => { await assert.rejects(addProctorMeeting(riya, entry), /unavailable/); });
    await assert.rejects(addProctorMeeting(riya, { ...entry, met_on: "2999-01-01" }), /future/);
    await assert.rejects(addProctorMeeting(riya, { ...entry, parent_contact: "sms" }));

    const standing = (await owner.query<{ present: number; recorded: number }>(`SELECT coalesce(sum(s.present),0)::int AS present,coalesce(sum(s.recorded),0)::int AS recorded
      FROM attendance_standing s JOIN roster r ON (r.institution_id,r.offering_id,r.account_id)=(s.institution_id,s.offering_id,s.student_id)
      WHERE s.institution_id=$1 AND s.student_id=$2 AND r.role='student' AND r.ended_at IS NULL`, [i, id.get("student")])).rows[0];
    made.push(await addProctorMeeting(riya, entry));
    // The snapshot keeps what the mentor saw: a later correction of the mark does not change it.
    await owner.query("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,reason,recorded_by) VALUES ($1,$2,$3,2,25,'Re-totalled',$4)",
      [i, assessment, id.get("student"), riya.account]);
    const [mine] = await proctorRecords(riya);
    assert.equal(mine.id, asha, "a mentor sees only their own mentees");
    assert.equal((await proctorRecords(riya)).length, 1);
    const [meeting] = mine.meetings;
    assert.deepEqual([meeting.parent_contact, meeting.marks_courses, meeting.marks_low, meeting.attendance_present, meeting.attendance_recorded],
      ["call", 1, 1, standing.present, standing.recorded]);
    assert.equal(Object.keys(meeting).some(k => /phone/.test(k)), false, "no parent phone number is stored");

    assert.equal(await saveProctorSummary(riya, { assignment: asha, semester: 3, summary: "Steady progress; lab attendance improved." }), 1);
    assert.equal(await saveProctorSummary(riya, { assignment: asha, semester: 3, summary: "Revised: lab attendance now on track." }), 2);
    await assert.rejects(saveProctorSummary(rohan, { assignment: asha, semester: 3, summary: "x" }), /unavailable/);
    await assert.rejects(saveProctorSummary(hod, { assignment: asha, semester: 3, summary: "x" }), /unavailable/);

    // HOD: both students are on rolls in their department. Move Neel to the other department only and he drops out.
    assert.deepEqual((await proctorRecords(hod)).map(r => r.id).sort(), [...pairs].sort());
    assert.equal((await proctorRecord(hod, asha))?.summaries[0].summary, "Revised: lab attendance now on track.");
    await owner.query("UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, f.otherOffering, id.get("outsider")]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, f.otherDepartmentOffering, id.get("outsider")]);
    try {
      assert.deepEqual((await proctorRecords(hod)).map(r => r.id), [asha]);
      assert.equal(await proctorRecord(hod, neel), null, "another department's student");
    } finally {
      await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, f.otherDepartmentOffering, id.get("outsider")]);
      await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, f.otherOffering, id.get("outsider")]);
    }
    assert.equal(await proctorRecord(rohan, asha), null);
    assert.equal(await proctorRecord(as("hod", "hod", f.otherInstitution), asha), null);
    assert.deepEqual(await proctorRecords(as("student", "student")), [], "students do not read the diary");
    await endMembership("hod", "hod", async () => { assert.deepEqual(await proctorRecords(hod), []); });
    const audits = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]) ORDER BY id", [i, [...made, asha]]);
    assert.deepEqual(audits.rows.map(r => r.action), ["proctor.meeting_recorded", "proctor.summary_saved", "proctor.summary_saved"]);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, [...made, ...pairs]]);
    await owner.query("DELETE FROM proctor_meeting WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[])", [i, pairs]);
    await owner.query("DELETE FROM proctor_summary WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[])", [i, pairs]);
    await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, pairs]);
    await owner.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id=$2", [i, assessment]);
    await owner.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND id=$2", [i, assessment]);
  }
});

test("the class mentor or HOD schedules a section PTM, records outcomes; students of that section see it", async () => {
  const riya = as("faculty", "faculty"), rohan = as("replacement", "faculty"), hod = as("hod", "hod");
  await owner.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4)", [i, f.section, riya.account, id.get("admin")]);
  const tomorrow = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 86400000));
  const input = { section: f.section, date: tomorrow, time: "10:30", place: "Seminar hall", agenda: "Mid-semester progress" };
  const made: string[] = [];
  try {
    assert.deepEqual((await meetingSections(riya)).map(s => s.id), [f.section]);
    assert.deepEqual((await meetingSections(rohan)), []);
    // Denials: a teacher who does not mentor the section, a section mentor for another section, wrong role, other college, ended membership, the past.
    for (const who of [rohan, as("student", "student"), as("admin", "admin"), as("faculty", "faculty", f.otherInstitution)])
      await assert.rejects(scheduleParentMeeting(who, input), /unavailable/);
    await assert.rejects(scheduleParentMeeting(riya, { ...input, section: f.otherSection }), /unavailable/);
    await endMembership("faculty", "faculty", async () => { await assert.rejects(scheduleParentMeeting(riya, input), /unavailable/); });
    await assert.rejects(scheduleParentMeeting(riya, { ...input, date: "2020-01-01" }), /future/);

    made.push(await scheduleParentMeeting(riya, input));
    made.push(await scheduleParentMeeting(hod, { ...input, section: f.otherSection, agenda: "Section B progress" }));
    const studentView = await parentMeetings(as("student", "student"));
    assert.deepEqual(studentView.map(m => m.id), [made[0]], "Asha sees Section A's meeting only");
    assert.deepEqual((await parentMeetings(as("outsider", "student"))).map(m => m.id), [made[1]]);
    assert.deepEqual(await parentMeetings(as("tenant", "student", f.otherInstitution)), []);
    const staffView = (await parentMeetings(riya)).find(m => m.id === made[0])!;
    assert.deepEqual(staffView.students.map(s => s.id), [id.get("student")]);
    assert.equal((await parentMeetings(rohan)).length, 0);

    // Outcomes: attended needs the meeting to have started; rescheduled can be recorded before.
    const outcome = { meeting: made[0], student: id.get("student"), status: "attended" };
    await assert.rejects(recordParentMeetingOutcome(riya, outcome), /started/);
    await recordParentMeetingOutcome(riya, { ...outcome, status: "rescheduled", note: "Parent asked for next week" });
    await assert.rejects(recordParentMeetingOutcome(rohan, { ...outcome, status: "rescheduled" }), /unavailable/);
    await assert.rejects(recordParentMeetingOutcome(riya, { ...outcome, student: id.get("outsider"), status: "rescheduled" }), /unavailable/, "student not in the section");
    await assert.rejects(recordParentMeetingOutcome(riya, { meeting: made[1], student: id.get("outsider"), status: "rescheduled" }), /unavailable/, "another section");
    await owner.query("UPDATE parent_teacher_meeting SET starts_at=clock_timestamp()-interval '1 hour' WHERE id=$1", [made[0]]);
    await recordParentMeetingOutcome(hod, outcome);
    const row = (await owner.query("SELECT status,note,revision FROM parent_teacher_outcome WHERE meeting_id=$1", [made[0]])).rows[0];
    assert.deepEqual([row.status, row.note, row.revision], ["attended", null, 2]);
    assert.equal((await parentMeetings(riya)).find(m => m.id === made[0])!.students[0].status, "attended");
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM parent_teacher_outcome WHERE institution_id=$1 AND meeting_id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM parent_teacher_meeting WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM section_mentor WHERE institution_id=$1 AND section_id=$2 AND account_id=$3", [i, f.section, riya.account]);
  }
});

test("the people who schedule a PTM can change or cancel it before it starts; students see the change; others are refused", async () => {
  const riya = as("faculty", "faculty"), rohan = as("replacement", "faculty"), hod = as("hod", "hod");
  await owner.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4)", [i, f.section, riya.account, id.get("admin")]);
  const day = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
  const made: string[] = [];
  try {
    made.push(await scheduleParentMeeting(riya, { section: f.section, date: day(2), time: "10:30", place: "Seminar hall", agenda: "Mid-semester progress" }));
    made.push(await scheduleParentMeeting(hod, { section: f.otherSection, date: day(2), time: "11:00", place: "Room 12", agenda: "Section B progress" }));
    const edit = { meeting: made[0], date: day(3), time: "14:00", place: "EEE seminar hall", agenda: "Progress and attendance" };
    // Denials: a teacher who does not mentor the section, wrong roles, other college, ended membership, another section's meeting, the past, bad input.
    for (const who of [rohan, as("student", "student"), as("admin", "admin"), as("faculty", "faculty", f.otherInstitution)]) {
      await assert.rejects(editParentMeeting(who, edit), /unavailable/);
      await assert.rejects(cancelParentMeeting(who, { meeting: made[0], reason: "Clash with exams" }), /unavailable/);
    }
    await endMembership("faculty", "faculty", async () => {
      await assert.rejects(editParentMeeting(riya, edit), /unavailable/);
      await assert.rejects(cancelParentMeeting(riya, { meeting: made[0], reason: "Clash with exams" }), /unavailable/);
    });
    await assert.rejects(editParentMeeting(riya, { ...edit, meeting: made[1] }), /unavailable/, "another section's meeting");
    await assert.rejects(editParentMeeting(riya, { ...edit, date: "2020-01-01" }), /future/);
    await assert.rejects(cancelParentMeeting(riya, { meeting: made[0], reason: "  " }));
    assert.equal((await owner.query("SELECT changed_at FROM parent_teacher_meeting WHERE id=$1", [made[0]])).rows[0].changed_at, null, "nothing changed by a refusal");

    await editParentMeeting(riya, edit);
    const [moved] = await parentMeetings(as("student", "student"));
    assert.deepEqual([moved.id, moved.place, moved.changed, moved.cancelled], [made[0], "EEE seminar hall", true, false]);
    assert.equal(new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }).format(moved.starts_at), `${day(3)} 14:00`);

    await cancelParentMeeting(hod, { meeting: made[0], reason: "Clash with the university exam timetable" });
    const [cancelled] = await parentMeetings(as("student", "student"));
    assert.deepEqual([cancelled.id, cancelled.cancelled, cancelled.cancel_reason], [made[0], true, "Clash with the university exam timetable"], "students see Cancelled with the reason");
    await assert.rejects(editParentMeeting(riya, edit), /cancelled/);
    await assert.rejects(cancelParentMeeting(riya, { meeting: made[0], reason: "Again" }), /cancelled/);
    await assert.rejects(recordParentMeetingOutcome(riya, { meeting: made[0], student: id.get("student"), status: "rescheduled" }), /unavailable/, "no outcomes on a cancelled meeting");

    await owner.query("UPDATE parent_teacher_meeting SET starts_at=clock_timestamp()-interval '1 hour' WHERE id=$1", [made[1]]);
    await assert.rejects(editParentMeeting(hod, { ...edit, meeting: made[1] }), /started/);
    await assert.rejects(cancelParentMeeting(hod, { meeting: made[1], reason: "Too late" }), /started/);

    const audits = await owner.query("SELECT actor_id,action,revision,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, made[0]]);
    assert.deepEqual(audits.rows.map(r => [r.actor_id, r.action, r.revision, r.subject_id]),
      [[riya.account, "ptm.scheduled", null, null], [riya.account, "ptm.changed", null, null], [hod.account, "ptm.cancelled", null, null]], "metadata only");
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM parent_teacher_meeting WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM section_mentor WHERE institution_id=$1 AND section_id=$2 AND account_id=$3", [i, f.section, riya.account]);
  }
});

test("anti-ragging: a configurable committee; anonymous reporters stay sealed until the principal reveals with a reason", async () => {
  const admin = as("admin", "admin"), principal = as("principal", "principal"), riya = as("faculty", "faculty"), rohan = as("replacement", "faculty");
  const asha = as("student", "student");
  const reports: string[] = [];
  try {
    // Committee: office or principal names current staff; nobody else can.
    for (const who of [riya, as("hod", "hod"), asha, as("admin", "admin", f.otherInstitution)])
      await assert.rejects(changeCommittee(who, { operation: "add", account: riya.account }), /unavailable/);
    await assert.rejects(changeCommittee(admin, { operation: "add", account: asha.account }), /current staff/);
    await endMembership("admin", "admin", async () => { await assert.rejects(changeCommittee(admin, { operation: "add", account: riya.account }), /unavailable/); });
    assert.equal((await committeeCandidates(admin)).some(c => c.id === riya.account), true);
    await changeCommittee(admin, { operation: "add", account: riya.account });
    await assert.rejects(changeCommittee(principal, { operation: "add", account: riya.account }), /already/);
    assert.deepEqual((await committee(asha)).map(c => c.name), ["Riya Rao"], "everyone can see who is on the committee");
    assert.deepEqual(await committee(as("tenant", "student", f.otherInstitution)), []);

    const anonymous = await reportRagging(asha, { what_happened: "Seniors made me stand outside the hostel at night.", where_when: "Hostel, last Friday", anonymous: true });
    const named = await reportRagging(as("outsider", "student"), { what_happened: "I saw a junior being mocked in the canteen.", anonymous: false });
    reports.push(anonymous, named);
    await assert.rejects(reportRagging(as("student", "student", f.otherInstitution), { what_happened: "x", anonymous: true }), /unavailable/);

    // The committee sees the report without the anonymous reporter; the named reporter is named.
    const seen = await raggingReports(riya);
    const a = seen.find(r => r.id === anonymous)!, n = seen.find(r => r.id === named)!;
    assert.deepEqual([a.anonymous, a.reporter], [true, null]);
    assert.equal(n.reporter, "Neel Das");
    assert.equal(JSON.stringify(seen).includes(asha.account), false, "the anonymous reporter's id appears nowhere in the committee view");
    // No audit event names the anonymous reporter; the app role cannot read the sealed table.
    assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE entity_id=$1 AND actor_id=$2", [anonymous, asha.account])).rowCount, 0);
    await assert.rejects(db.query("SELECT reporter_id FROM ragging_reporter"), /permission denied/);
    // Not on the committee: nothing.
    for (const who of [rohan, admin, as("hod", "hod"), asha, as("faculty", "faculty", f.otherInstitution)])
      assert.equal((await raggingReports(who)).length, 0);
    // The reporter follows their own reports, by state only.
    assert.deepEqual((await ownRaggingReports(asha)).map(r => [r.id, r.anonymous, r.state]), [[anonymous, true, "open"]]);
    assert.deepEqual((await ownRaggingReports(rohan)), []);

    // Committee work, with denials for non-members.
    await assert.rejects(addRaggingNote(rohan, { report: anonymous, body: "x" }), /unavailable/);
    await assert.rejects(addRaggingNote(principal, { report: anonymous, body: "x" }), /unavailable/, "the principal reads but is not on the committee");
    await addRaggingNote(riya, { report: anonymous, body: "Spoke to the hostel warden; patrols increased." });
    assert.equal((await ownRaggingReports(asha))[0].state, "in_review");
    await endMembership("faculty", "faculty", async () => { await assert.rejects(closeRaggingReport(riya, { report: anonymous, outcome: "x" }), /unavailable/); });

    // Reveal: only a current principal, with a reason; committee members still never see it.
    const reveal = { report: anonymous, reason: "Needed to arrange protection for the student." };
    for (const who of [admin, riya, as("hod", "hod"), as("principal", "principal", f.otherInstitution)])
      await assert.rejects(revealRaggingReporter(who, reveal), /unavailable/);
    await assert.rejects(revealRaggingReporter(principal, { ...reveal, reason: "short" }));
    await assert.rejects(revealRaggingReporter(principal, { ...reveal, report: named }), /unavailable/, "named reports have nothing to reveal");
    await endMembership("principal", "principal", async () => { await assert.rejects(revealRaggingReporter(principal, reveal), /unavailable/); });
    assert.equal((await raggingReports(principal)).find(r => r.id === anonymous)!.reporter, null, "hidden until revealed");
    assert.equal(await revealRaggingReporter(principal, reveal), asha.account);
    assert.equal((await raggingReports(principal)).find(r => r.id === anonymous)!.reporter, "Asha Sen");
    const afterReveal = (await raggingReports(riya)).find(r => r.id === anonymous)!;
    assert.deepEqual([afterReveal.reporter, afterReveal.revealed], [null, true]);
    const audit = await owner.query("SELECT actor_id FROM audit_event WHERE entity_id=$1 AND action='ragging.identity_revealed'", [anonymous]);
    assert.deepEqual(audit.rows.map(r => r.actor_id), [principal.account]);
    assert.equal((await owner.query("SELECT reason FROM ragging_reveal WHERE report_id=$1", [anonymous])).rows[0].reason, reveal.reason);

    await closeRaggingReport(riya, { report: anonymous, outcome: "Action taken by the committee. Reach out any time." });
    await assert.rejects(closeRaggingReport(riya, { report: anonymous, outcome: "again" }), /unavailable/);
    assert.equal((await ownRaggingReports(asha))[0].outcome, "Action taken by the committee. Reach out any time.");

    // Removing a member ends their access.
    const member = (await committee(admin))[0].id;
    await assert.rejects(changeCommittee(riya, { operation: "remove", member }), /unavailable/);
    await changeCommittee(principal, { operation: "remove", member });
    assert.equal((await raggingReports(riya)).length, 0);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=ANY($2::uuid[]) OR action LIKE 'ragging.committee%')", [i, reports]);
    for (const table of ["ragging_note", "ragging_reveal", "ragging_reporter"])
      await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND report_id=ANY($2::uuid[])`, [i, reports]);
    await owner.query("DELETE FROM ragging_report WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, reports]);
    await owner.query("DELETE FROM ragging_committee_member WHERE institution_id=$1", [i]);
  }
});

test("the office records each student's undertaking status; students read their own", async () => {
  const admin = as("admin", "admin"), asha = as("student", "student");
  try {
    assert.equal((await undertakings(asha)).length, 1);
    assert.equal((await undertakings(asha))[0].submitted_on, null);
    for (const who of [asha, as("faculty", "faculty"), as("principal", "principal"), as("admin", "admin", f.otherInstitution)])
      await assert.rejects(recordUndertaking(who, { student: asha.account, submitted: "yes", submitted_on: today() }), /unavailable/);
    await assert.rejects(recordUndertaking(admin, { student: id.get("faculty"), submitted: "yes", submitted_on: today() }), /unavailable/, "not a student");
    await assert.rejects(recordUndertaking(admin, { student: asha.account, submitted: "yes" }));
    await assert.rejects(recordUndertaking(admin, { student: asha.account, submitted: "yes", submitted_on: "2999-01-01" }), /future/);
    await endMembership("admin", "admin", async () => {
      await assert.rejects(recordUndertaking(admin, { student: asha.account, submitted: "yes", submitted_on: today() }), /unavailable/); });
    await recordUndertaking(admin, { student: asha.account, submitted: "yes", submitted_on: today() });
    assert.equal((await undertakings(asha))[0].submitted_on, today());
    assert.equal((await undertakings(as("principal", "principal"))).find(u => u.student_id === asha.account)?.submitted_on, today());
    await recordUndertaking(admin, { student: asha.account, submitted: "no" });
    assert.equal((await undertakings(admin)).find(u => u.student_id === asha.account)?.submitted_on, null);
    assert.deepEqual(await undertakings(as("faculty", "faculty")), []);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND action='ragging.undertaking_recorded'", [i]);
    await owner.query("DELETE FROM ragging_undertaking WHERE institution_id=$1", [i]);
  }
});
