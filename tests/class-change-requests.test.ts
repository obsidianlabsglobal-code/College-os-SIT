// covers: AGFT-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { classChangeRequests, decideClassChange, decideDutyChange, dutyChangeRequests, requestClassChange, requestDutyChange } from "../lib/class-change-requests";
import { moveMeeting, scheduleMeeting } from "../lib/meetings";
import { notifications, runJobs } from "../lib/automation";
import { agentRun, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { isoDay } from "../lib/aura/catalog/format";
import { fixtures as f } from "../scripts/fixtures";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional records only. A teacher's class-change request (time, approved room or both) and an invigilator's swap or
// reschedule request go to the office after confirmation; only the office's approval makes the change, through its own
// schedule checks. A teacher moves a meeting they organize after confirming, and participants are told in their inbox.
after(async () => { await Promise.all([owner.end(), db.end()]); });

const i = f.institution, tz = "Asia/Kolkata";
const day = isoDay(new Date(Date.now() + 5 * 86_400_000), tz);

test("a teacher's class-change request reaches the office only on confirmation, and only office approval moves the class", async () => {
  const [faculty, replacement, admin, hod, tenantAdmin] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("admin", "admin"),
    actor("hod", "hod"), actor("admin", "admin", f.otherInstitution)]);
  await clearRuns([faculty]);
  const room = randomUUID(), session = randomUUID();
  const slot = async () => (await owner.query<{ start: string; revision: number }>(`SELECT to_char(lower(slot) AT TIME ZONE $3,'YYYY-MM-DD"T"HH24:MI') AS start,revision
    FROM class_session WHERE institution_id=$1 AND id=$2`, [i, session, tz])).rows[0];
  const requests = async () => (await owner.query("SELECT id,state FROM class_change_request WHERE institution_id=$1 AND session_id=$2 ORDER BY created_at", [i, session])).rows;
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Change request room','room','Fictional block')", [i, room]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(($6||' 06:00')::timestamp AT TIME ZONE $7,($6||' 07:00')::timestamp AT TIME ZONE $7),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, session, f.offering, faculty.account, room, day, tz]);

    const input = { session, start: `${day}T20:00`, end: `${day}T21:00`, reason: "Fictional: lab equipment arrives late" };
    const run = await agentRun(faculty, await runAgent(faculty, "faculty-scheduling", input));
    assert.equal(run?.state, "awaiting_confirmation");
    assert.equal(run?.draft?.label, "Class-change request");
    assert.deepEqual(await requests(), [], "nothing is sent before confirmation");
    await assert.rejects(() => runAgent(replacement, "faculty-scheduling", input), /your own scheduled classes/, "another teacher's class cannot be named");
    await assert.rejects(() => runAgent(faculty, "faculty-scheduling", { ...input, end: `${day}T19:00` }), /later end/);

    const saved = await decideAgentRun(faculty, run!.id, "confirmed");
    assert.match(saved!.message, /stays where it is/);
    assert.deepEqual((await requests()).map(row => row.state), ["pending"]);
    assert.equal((await slot()).start, `${day}T06:00`, "the class does not move on request");
    await assert.rejects(() => requestClassChange(faculty, input), /already waiting/);
    await assert.rejects(() => requestClassChange(replacement, input), /your own upcoming/, "a teacher not on this class is refused");
    await assert.rejects(() => requestClassChange({ ...faculty, institution: f.otherInstitution }, input), /unavailable/, "another college is refused");
    await assert.rejects(() => requestClassChange(admin, input), /unavailable/, "the office does not request");

    const request = saved!.entity;
    assert.ok((await classChangeRequests(faculty)).some(row => row.id === request && row.state === "pending"), "the teacher sees their request");
    assert.ok(!(await classChangeRequests(replacement)).some(row => row.id === request), "another teacher does not");
    assert.ok((await classChangeRequests(admin)).some(row => row.id === request), "the office sees it");
    assert.deepEqual(await classChangeRequests(hod), []);
    assert.deepEqual(await classChangeRequests(tenantAdmin), []);

    for (const scope of [faculty, hod, tenantAdmin, { ...admin, role: "faculty" as const }])
      await assert.rejects(() => decideClassChange(scope, { request, decision: "approved" }), /unavailable/, `${scope.role} cannot decide`);
    await assert.rejects(() => decideClassChange(admin, { request, decision: "rejected" }), /reason/);
    await decideClassChange(admin, { request, decision: "rejected", reason: "Fictional: room needed for an exam" });
    assert.deepEqual((await requests()).map(row => row.state), ["rejected"]);
    assert.equal((await slot()).start, `${day}T06:00`, "a declined request changes nothing");
    await assert.rejects(() => decideClassChange(admin, { request, decision: "approved" }), /already been decided/);

    // A class the office changed after the request cannot be moved by approving the stale request.
    const stale = await requestClassChange(faculty, input);
    await owner.query("UPDATE class_session SET revision=revision+1 WHERE institution_id=$1 AND id=$2", [i, session]);
    await assert.rejects(() => decideClassChange(admin, { request: stale, decision: "approved" }), /changed/);
    assert.deepEqual((await requests()).map(row => row.state), ["rejected", "pending"], "a refused approval leaves the request waiting");
    await decideClassChange(admin, { request: stale, decision: "rejected", reason: "Fictional: please send it again" });

    const fresh = await requestClassChange(faculty, input);
    const before = await slot();
    await decideClassChange(admin, { request: fresh, decision: "approved" });
    const after = await slot();
    assert.equal(after.start, `${day}T20:00`, "approval moves the class");
    assert.equal(after.revision, before.revision + 1);
    assert.deepEqual((await requests()).map(row => row.state), ["rejected", "rejected", "approved"]);
    const { rows: events } = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2) ORDER BY id", [i, [request, stale, fresh, session]]);
    assert.ok(events.some(e => e.action === "class_change.requested" && e.actor_id === faculty.account));
    assert.ok(events.some(e => e.action === "class_change.approved" && e.actor_id === admin.account));
    assert.ok(events.some(e => e.action === "class.moved" && e.actor_id === admin.account));
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=$2 OR entity_id IN (SELECT id FROM class_change_request WHERE institution_id=$1 AND session_id=$2))", [i, session]);
    await owner.query("DELETE FROM class_change_request WHERE institution_id=$1 AND session_id=$2", [i, session]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, session]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
    await clearRuns([faculty]);
  }
});

const later = isoDay(new Date(Date.now() + 8 * 86_400_000), tz);
const drain = async () => { for (let n = 0; n < 50 && Object.values(await runJobs({ worker: "test" })).some(Boolean); n++); };

test("a class-change request may name an approved room; only office approval moves it, after the room is free and seats the class", async () => {
  const [faculty, replacement, admin, tenantAdmin] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("admin", "admin"),
    actor("admin", "admin", f.otherInstitution)]);
  await clearRuns([faculty]);
  const [home, spare, unlisted, small] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const session = randomUUID(), blocker = randomUUID();
  const current = async () => (await owner.query<{ room_id: string; revision: number; start: string }>(`SELECT room_id,revision,
    to_char(lower(slot) AT TIME ZONE $3,'YYYY-MM-DD"T"HH24:MI') AS start FROM class_session WHERE institution_id=$1 AND id=$2`, [i, session, tz])).rows[0];
  const requests = async () => (await owner.query("SELECT id,state,room_id FROM class_change_request WHERE institution_id=$1 AND session_id=$2 ORDER BY created_at", [i, session])).rows;
  try {
    for (const [id, name, capacity] of [[home, "Room-change home", 500], [spare, "Room-change spare", 500], [unlisted, "Room-change unlisted", 500], [small, "Room-change small", null]] as const)
      await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',$4)", [i, id, name, capacity]);
    await owner.query("INSERT INTO teaching_room_alternative (institution_id,source_room_id,replacement_room_id) VALUES ($1,$2,$3),($1,$2,$4)", [i, home, spare, small]);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(($6||' 06:00')::timestamp AT TIME ZONE $7,($6||' 07:00')::timestamp AT TIME ZONE $7),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, session, f.offering, faculty.account, home, day, tz]);

    const input = { session, room: spare, reason: "Fictional: projector broken in the usual room" };
    const run = await agentRun(faculty, await runAgent(faculty, "faculty-scheduling", input));
    assert.equal(run?.state, "awaiting_confirmation");
    assert.equal(run?.draft?.label, "Class-change request");
    assert.match(String(run?.draft?.fields.room), /Room-change spare/);
    assert.deepEqual(await requests(), [], "nothing is sent before confirmation");
    await assert.rejects(() => runAgent(faculty, "faculty-scheduling", { ...input, room: unlisted }), /approved as an alternative/);
    await assert.rejects(() => runAgent(faculty, "faculty-scheduling", { session, duty: randomUUID(), reason: "x" }), /one change at a time/);
    await assert.rejects(() => requestClassChange(faculty, { session, room: unlisted, reason: "Fictional" }), /approved as an alternative/, "an unapproved room is refused");
    await assert.rejects(() => requestClassChange(replacement, input), /your own upcoming/, "another teacher's class is refused");
    await assert.rejects(() => requestClassChange({ ...faculty, institution: f.otherInstitution }, input), /unavailable/, "another college is refused");

    const saved = await decideAgentRun(faculty, run!.id, "confirmed");
    assert.match(saved!.message, /stays where it is/);
    assert.deepEqual((await requests()).map(row => [row.state, row.room_id]), [["pending", spare]]);
    assert.equal((await current()).room_id, home, "the room does not change on request");
    const listed = (await classChangeRequests(admin)).find(row => row.id === saved!.entity)!;
    assert.equal(listed.requested_room, "Room-change spare");
    assert.equal(listed.requested_start, null);
    assert.deepEqual(await classChangeRequests(tenantAdmin), []);
    await assert.rejects(() => decideClassChange(tenantAdmin, { request: saved!.entity, decision: "approved" }), /unavailable/, "another college's office cannot decide");

    // The spare room is taken by another class at that time: approval is refused and the request keeps waiting.
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(($6||' 06:00')::timestamp AT TIME ZONE $7,($6||' 07:00')::timestamp AT TIME ZONE $7),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, blocker, f.otherOffering, replacement.account, spare, day, tz]);
    await assert.rejects(() => decideClassChange(admin, { request: saved!.entity, decision: "approved" }), /no longer an approved, available alternative/);
    assert.deepEqual((await requests()).map(row => row.state), ["pending"], "a clashing approval leaves the request waiting");
    assert.equal((await current()).room_id, home);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, blocker]);

    // A stale request (the class changed after it was sent) is refused too.
    await owner.query("UPDATE class_session SET revision=revision+1 WHERE institution_id=$1 AND id=$2", [i, session]);
    await assert.rejects(() => decideClassChange(admin, { request: saved!.entity, decision: "approved" }), /changed/);
    assert.deepEqual((await requests()).map(row => row.state), ["pending"]);
    await decideClassChange(admin, { request: saved!.entity, decision: "rejected", reason: "Fictional: please send it again" });

    // A room without enough recorded seats (here none recorded) is refused.
    const tooSmall = await requestClassChange(faculty, { session, room: small, reason: "Fictional: smaller room" });
    await assert.rejects(() => decideClassChange(admin, { request: tooSmall, decision: "approved" }), /sufficient recorded capacity/);
    await decideClassChange(admin, { request: tooSmall, decision: "rejected", reason: "Fictional: too small" });

    // Time and room together: approval moves both, in one transaction.
    const both = await requestClassChange(faculty, { session, start: `${day}T20:00`, end: `${day}T21:00`, room: spare, reason: "Fictional: evening lab" });
    const before = await current();
    await decideClassChange(admin, { request: both, decision: "approved" });
    const after = await current();
    assert.deepEqual([after.room_id, after.start, after.revision], [spare, `${day}T20:00`, before.revision + 2]);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM class_room_change WHERE institution_id=$1 AND session_id=$2 AND to_room_id=$3", [i, session, spare])).rows[0].n, 1);
    const { rows: events } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, session]);
    assert.deepEqual(events.map(e => e.action).filter(a => a.startsWith("class.")), ["class.moved", "class.room_changed"]);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=$2 OR entity_id IN (SELECT id FROM class_change_request WHERE institution_id=$1 AND session_id=$2))", [i, session]);
    await owner.query("DELETE FROM class_change_request WHERE institution_id=$1 AND session_id=$2", [i, session]);
    await owner.query("DELETE FROM class_room_change WHERE institution_id=$1 AND session_id=$2", [i, session]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [session, blocker]]);
    await owner.query("DELETE FROM teaching_room_alternative WHERE institution_id=$1 AND source_room_id=$2", [i, home]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [home, spare, unlisted, small]]);
    await clearRuns([faculty]);
  }
});

test("an invigilator's swap or reschedule request reaches the exam cell only on confirmation, and only its approval changes the duty", async () => {
  const [faculty, replacement, admin, hod, tenantAdmin] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("admin", "admin"),
    actor("hod", "hod"), actor("admin", "admin", f.otherInstitution)]);
  await clearRuns([faculty, replacement]);
  const room = randomUUID(), swapExam = randomUUID(), moveExam = randomUUID(), blocker = randomUUID();
  const sitting = async (id: string) => (await owner.query<{ invigilator_id: string; start: string; revision: number }>(`SELECT invigilator_id,revision,
    to_char(lower(slot) AT TIME ZONE $3,'YYYY-MM-DD"T"HH24:MI') AS start FROM exam_sitting WHERE institution_id=$1 AND id=$2`, [i, id, tz])).rows[0];
  const states = async (id: string) => (await owner.query("SELECT state FROM exam_duty_request WHERE institution_id=$1 AND sitting_id=$2 ORDER BY created_at", [i, id])).rows.map(r => r.state);
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,'Duty exam room','room','Fictional block',500)", [i, room]);
    const exam = `INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
      SELECT $1,$2,o.id,o.section_id,'internal',$4,tstzrange(($5||' '||$6)::timestamp AT TIME ZONE $7,($5||' '||$8)::timestamp AT TIME ZONE $7),$9,$10,'published',$11,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`;
    await owner.query(exam, [i, swapExam, f.offering, "Fictional duty swap test", later, "05:00", tz, "06:00", room, faculty.account, admin.account]);
    await owner.query(exam, [i, moveExam, f.offering, "Fictional duty move test", later, "22:00", tz, "23:00", room, faculty.account, admin.account]);

    const input = { duty: swapExam, swap: replacement.account, reason: "Fictional: conference that morning" };
    const run = await agentRun(faculty, await runAgent(faculty, "faculty-scheduling", input));
    assert.equal(run?.state, "awaiting_confirmation");
    assert.equal(run?.draft?.label, "Invigilation request");
    const partner = (await owner.query<{ name: string }>('SELECT name FROM "user" WHERE id=$1', [replacement.account])).rows[0].name;
    assert.equal(run?.draft?.fields.change, `Swap with ${partner}`);
    assert.deepEqual(await states(swapExam), [], "nothing is sent before confirmation");
    await assert.rejects(() => runAgent(replacement, "faculty-scheduling", { ...input, swap: faculty.account }), /your own upcoming invigilation/, "another teacher's duty cannot be named");
    await assert.rejects(() => runAgent(faculty, "faculty-scheduling", { ...input, start: `${later}T07:00`, end: `${later}T08:00` }), /either a teacher to swap with or a new time/);

    const saved = await decideAgentRun(faculty, run!.id, "confirmed");
    assert.match(saved!.message, /stays as it is/);
    assert.deepEqual(await states(swapExam), ["pending"]);
    assert.equal((await sitting(swapExam)).invigilator_id, faculty.account, "the duty does not change on request");
    await assert.rejects(() => requestDutyChange(faculty, { sitting: swapExam, swap: replacement.account, reason: "again" }), /already waiting/);
    await assert.rejects(() => requestDutyChange(replacement, { sitting: swapExam, swap: faculty.account, reason: "x" }), /your own upcoming invigilation/);
    await assert.rejects(() => requestDutyChange({ ...faculty, institution: f.otherInstitution }, { sitting: swapExam, swap: replacement.account, reason: "x" }), /unavailable/);
    await assert.rejects(() => requestDutyChange(admin, { sitting: swapExam, swap: replacement.account, reason: "x" }), /unavailable/, "the office does not request");
    await assert.rejects(() => requestDutyChange(faculty, { sitting: moveExam, swap: faculty.account, reason: "x" }), /another current teacher/, "a teacher cannot swap with themselves");

    const request = saved!.entity;
    assert.ok((await dutyChangeRequests(faculty)).some(row => row.id === request && row.kind === "swap"), "the teacher sees their request");
    assert.ok(!(await dutyChangeRequests(replacement)).some(row => row.id === request), "another teacher does not");
    assert.ok((await dutyChangeRequests(admin)).some(row => row.id === request), "the exam cell sees it");
    assert.deepEqual(await dutyChangeRequests(hod), []);
    assert.deepEqual(await dutyChangeRequests(tenantAdmin), []);
    for (const scope of [faculty, replacement, hod, tenantAdmin])
      await assert.rejects(() => decideDutyChange(scope, { request, decision: "approved" }), /unavailable/, `${scope.role} cannot decide`);

    // The swap partner teaches a class at that time: approval is refused and the request keeps waiting.
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),o.id,o.section_id,$4,$5,tstzrange(($6||' 05:00')::timestamp AT TIME ZONE $7,($6||' 06:00')::timestamp AT TIME ZONE $7),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`, [i, blocker, f.otherOffering, replacement.account, room, later, tz]);
    await assert.rejects(() => decideDutyChange(admin, { request, decision: "approved" }), /class at this time/);
    assert.deepEqual(await states(swapExam), ["pending"]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, blocker]);

    // A sitting changed after the request cannot be changed by approving the stale request.
    await owner.query("UPDATE exam_sitting SET revision=revision+1 WHERE institution_id=$1 AND id=$2", [i, swapExam]);
    await assert.rejects(() => decideDutyChange(admin, { request, decision: "approved" }), /changed/);
    assert.deepEqual(await states(swapExam), ["pending"], "a stale approval leaves the request waiting");
    await assert.rejects(() => decideDutyChange(admin, { request, decision: "rejected" }), /reason/);
    await decideDutyChange(admin, { request, decision: "rejected", reason: "Fictional: please send it again" });
    assert.equal((await sitting(swapExam)).invigilator_id, faculty.account, "a declined request changes nothing");
    await assert.rejects(() => decideDutyChange(admin, { request, decision: "approved" }), /already been decided/);

    const fresh = await requestDutyChange(faculty, { sitting: swapExam, swap: replacement.account, reason: "Fictional: conference that morning" });
    const before = await sitting(swapExam);
    await decideDutyChange(admin, { request: fresh, decision: "approved" });
    assert.deepEqual([(await sitting(swapExam)).invigilator_id, (await sitting(swapExam)).revision], [replacement.account, before.revision + 1], "approval swaps the invigilator");

    const move = await requestDutyChange(faculty, { sitting: moveExam, start: `${later}T21:00`, end: `${later}T22:00`, reason: "Fictional: earlier sitting suits students" });
    assert.equal((await sitting(moveExam)).start, `${later}T22:00`);
    await decideDutyChange(admin, { request: move, decision: "approved" });
    assert.equal((await sitting(moveExam)).start, `${later}T21:00`, "approval moves the sitting");
    const { rows: events } = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]) ORDER BY id", [i, [request, fresh, move, swapExam, moveExam]]);
    assert.ok(events.some(e => e.action === "exam_duty.requested" && e.actor_id === faculty.account));
    assert.ok(events.some(e => e.action === "exam_duty.approved" && e.actor_id === admin.account));
    assert.equal(events.filter(e => e.action === "exam.changed").length, 2);
  } finally {
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=ANY($2::uuid[]) OR entity_id IN (SELECT id FROM exam_duty_request WHERE institution_id=$1 AND sitting_id=ANY($2::uuid[])))",
      [i, [swapExam, moveExam]]);
    await owner.query("DELETE FROM exam_duty_request WHERE institution_id=$1 AND sitting_id=ANY($2::uuid[])", [i, [swapExam, moveExam]]);
    await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [swapExam, moveExam]]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, blocker]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
    await clearRuns([faculty, replacement]);
  }
});

test("the organizer moves their own meeting after confirming, with a recorded length, and participants are told in their inbox", async () => {
  const [faculty, replacement, hod] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("hod", "hod")]);
  await clearRuns([faculty, replacement]);
  const made: string[] = [];
  const row = async (id: string) => (await owner.query<{ start: string; duration_minutes: number }>(`SELECT to_char(starts_at AT TIME ZONE $3,'YYYY-MM-DD"T"HH24:MI') AS start,
    duration_minutes FROM meeting WHERE institution_id=$1 AND id=$2`, [i, id, tz])).rows[0];
  try {
    made.push(await scheduleMeeting(faculty, { title: "Fictional timetable sync", start: `${day}T15:00`, agenda: "Fictional agenda", participants: [replacement.account, hod.account], length: 30 }));
    made.push(await scheduleMeeting(replacement, { title: "Fictional meeting Riya attends", start: `${day}T16:00`, agenda: "Fictional", participants: [faculty.account] }));
    assert.equal((await row(made[0])).duration_minutes, 30, "the length is recorded");
    assert.equal((await row(made[1])).duration_minutes, 60, "one hour when no length is given");

    const input = { meeting: made[0], start: `${day}T17:00`, end: `${day}T17:45` };
    const run = await agentRun(faculty, await runAgent(faculty, "faculty-scheduling", input));
    assert.equal(run?.state, "awaiting_confirmation");
    assert.equal(run?.draft?.label, "Meeting time");
    assert.match(run!.draft!.target, /2 participants are told in their inbox/);
    assert.equal((await row(made[0])).start, `${day}T15:00`, "nothing moves before confirmation");
    await assert.rejects(() => runAgent(replacement, "faculty-scheduling", input), /meeting you organize/, "a participant cannot move the organizer's meeting");
    await assert.rejects(() => runAgent(faculty, "faculty-scheduling", { ...input, meeting: made[1] }), /meeting you organize/, "nor another organizer's meeting");
    const was = new Date((await owner.query("SELECT starts_at FROM meeting WHERE institution_id=$1 AND id=$2", [i, made[0]])).rows[0].starts_at).toISOString();
    await assert.rejects(() => moveMeeting(replacement, { meeting: made[0], start: `${day}T18:00`, end: `${day}T18:30`, was }), /Only the organizer/);
    await assert.rejects(() => moveMeeting({ ...faculty, institution: f.otherInstitution }, { meeting: made[0], start: `${day}T18:00`, end: `${day}T18:30`, was }), /Only the organizer/);
    await assert.rejects(() => moveMeeting(faculty, { meeting: made[0], start: `${day}T18:00`, end: `${day}T18:05`, was }), /15 minutes to 8 hours/);

    const saved = await decideAgentRun(faculty, run!.id, "confirmed");
    assert.match(saved!.message, /Participants are told/);
    assert.deepEqual(await row(made[0]), { start: `${day}T17:00`, duration_minutes: 45 });
    // The run's preview saw the old time: a second move from the same view is refused as stale.
    await assert.rejects(() => moveMeeting(faculty, { meeting: made[0], start: `${day}T18:00`, end: `${day}T18:30`, was }), /changed/);

    await drain();
    const told = async (scope: typeof faculty) => (await notifications(scope)).filter(n => n.entity_id === made[0]);
    const [toReplacement] = await told(replacement);
    assert.equal(toReplacement?.kind, "meeting");
    assert.match(toReplacement.title, /^Meeting moved: Fictional timetable sync · now .* for 45 minutes$/);
    assert.equal((await told(hod)).length, 1, "every participant is told");
    assert.deepEqual(await told(faculty), [], "the organizer is not told about their own change");
    const { rows: events } = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, made[0]]);
    assert.ok(events.some(e => e.action === "meeting.moved" && e.actor_id === faculty.account));
  } finally {
    await owner.query("DELETE FROM meeting_participant WHERE institution_id=$1 AND meeting_id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, made]);
    await owner.query("DELETE FROM meeting WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, made]);
    await clearRuns([faculty, replacement]);
  }
});
