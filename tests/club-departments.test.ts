// covers: DH-020, CL-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { changeClub } from "../lib/clubverse";
import { clubDepartment, clubDepartmentRecords, decideClubEventEndorsement, departmentClubCoordination, departmentClubs, linkClubDepartment,
  nameClubCoordinator, replyToDepartmentNote, sendClubDepartmentNote } from "../lib/club-departments";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("only the office links a club to a department; that department's HOD sees it, others do not", async () => {
  const founder = as.get("faculty")!, admin = as.get("admin")!, hod = as.get("hod")!;
  const name = `EEE Association ${randomUUID()}`;
  const club = await changeClub(founder, { operation: "draft", name, purpose: "Talks.", rules: "Monthly.", category: "academic", template: "department-association", joining: "open", audience: "campus" });
  for (const [revision, next, who] of [[0, "submitted", founder], [1, "under_review", admin], [2, "approved", admin]] as const)
    await changeClub(who, { operation: "proposal", id: club, revision, next });
  await changeClub(as.get("student")!, { operation: "join", club });

  for (const who of [founder, hod, as.get("principal")!]) await assert.rejects(linkClubDepartment(who, { club, department: fixtures.department }), /unavailable|out of date|can do this/);
  await assert.rejects(linkClubDepartment({ ...as.get("tenant")!, role: "admin" }, { club, department: fixtures.department }), /unavailable|out of date|can do this/);
  await assert.rejects(linkClubDepartment(admin, { club, department: randomUUID() }), /department of this college/);
  await linkClubDepartment(admin, { club, department: fixtures.department });
  assert.equal((await clubDepartment(admin, club))?.id, fixtures.department);
  assert.equal((await clubDepartment(as.get("student")!,club))?.id,fixtures.department);
  assert.equal(await clubDepartment(as.get("tenant")!,club),null);

  const row = (await departmentClubs(hod)).find(c => c.id === club);
  assert.deepEqual([row?.name, row?.members, row?.state], [name, 2, "active"], "founder and one student are active members");
  for (const alias of ["faculty", "admin", "principal", "student"]) assert.deepEqual(await departmentClubs(as.get(alias)!), [], alias);

  await linkClubDepartment(admin, { club, department: fixtures.otherDepartment });
  assert.ok(!(await departmentClubs(hod)).some(c => c.id === club), "moved to another department");
  await linkClubDepartment(admin, { club, department: "" });
  assert.equal(await clubDepartment(admin, club), null);
  const actions = (await owner.query("SELECT action FROM audit_event WHERE entity_id=$1 AND action LIKE 'club.department%' ORDER BY occurred_at", [club])).rows.map(r => r.action);
  assert.deepEqual(actions, ["club.department_linked", "club.department_linked", "club.department_unlinked"]);
});

const stamp = (offset: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + offset)).replace(" ", "T");

test("the linked department's HOD names a coordinator, endorses or returns upcoming events and writes to the club leads", async () => {
  const lead = as.get("student")!, member = as.get("outsider")!, admin = as.get("admin")!, hod = as.get("hod")!, teacher = as.get("faculty")!;
  const club = await changeClub(lead, { operation: "draft", name: `ECE Signals Society ${randomUUID()}`, purpose: "Talks.", rules: "Monthly.", category: "technical", joining: "open", audience: "campus" });
  for (const [revision, next, who] of [[0, "submitted", lead], [1, "under_review", admin], [2, "approved", admin]] as const)
    await changeClub(who, { operation: "proposal", id: club, revision, next });
  await changeClub(member, { operation: "join", club });
  const draft = (title: string) => changeClub(lead, { operation: "event-draft", club, title, location: "Seminar hall", requirements: "None",
    audience: "eligible", capacity: 40, starts: stamp(48 * 3600000), ends: stamp(50 * 3600000) }) as Promise<string>;
  const event = await draft("Filter design workshop"), dropped = await draft("Cancelled meetup");
  await changeClub(lead, { operation: "event-state", club, id: event, revision: 0, next: "pending_approval" });
  await changeClub(lead, { operation: "event-state", club, id: dropped, revision: 0, next: "cancelled" });

  // Before the club is linked, nobody coordinates it.
  await assert.rejects(nameClubCoordinator(hod, { club, teacher: teacher.account }), /unavailable|out of date|can do this/);
  await linkClubDepartment(admin, { club, department: fixtures.department });

  // Other roles, another institution and an unlinked department are refused.
  for (const who of [teacher, admin, lead, as.get("principal")!, { ...as.get("tenant")!, role: "hod" as const }]) {
    await assert.rejects(nameClubCoordinator(who, { club, teacher: teacher.account }), /unavailable|out of date|can do this/);
    await assert.rejects(decideClubEventEndorsement(who, { club, event, decision: "endorsed" }), /unavailable|out of date|can do this/);
    await assert.rejects(sendClubDepartmentNote(who, { club, kind: "note", body: "Hello" }), /unavailable|out of date|can do this/);
  }
  assert.deepEqual((await departmentClubCoordination(teacher)).clubs, []);

  // Coordinator: only a current teacher of the department.
  for (const person of [as.get("replacement")!.account, lead.account, admin.account])
    await assert.rejects(nameClubCoordinator(hod, { club, teacher: person }), /current teacher of your department/);
  await nameClubCoordinator(hod, { club, teacher: teacher.account });
  assert.equal((await clubDepartment(lead, club))?.coordinator, "Riya Rao");
  const workspace = await departmentClubCoordination(hod);
  assert.equal(workspace.clubs.find(c => c.id === club)?.coordinator_id, teacher.account);
  assert.ok(workspace.teachers.some(t => t.id === teacher.account && t.department_id === fixtures.department));
  assert.ok(!workspace.teachers.some(t => t.id === as.get("replacement")!.account), "a faculty member with no teaching in the department is not offered");

  // Endorsement: upcoming events of this club only, a reason to return, and the event itself is unchanged.
  await assert.rejects(decideClubEventEndorsement(hod, { club, event, decision: "returned" }), /reason/);
  await assert.rejects(decideClubEventEndorsement(hod, { club, event: dropped, decision: "endorsed" }), /upcoming/);
  await assert.rejects(decideClubEventEndorsement(hod, { club, event: randomUUID(), decision: "endorsed" }), /unavailable|out of date|can do this/);
  await decideClubEventEndorsement(hod, { club, event, decision: "returned", reason: "Clashes with the internal assessment week." });
  let position = (await departmentClubCoordination(hod)).events.find(e => e.id === event)?.endorsement;
  assert.deepEqual([position?.decision, position?.reason], ["returned", "Clashes with the internal assessment week."]);
  await decideClubEventEndorsement(hod, { club, event, decision: "endorsed", reason: "" });
  position = (await departmentClubCoordination(hod)).events.find(e => e.id === event)?.endorsement;
  assert.deepEqual([position?.decision, position?.reason], ["endorsed", null], "the latest position counts");
  assert.ok(!(await departmentClubCoordination(hod)).events.some(e => e.id === dropped), "cancelled events are not listed");
  assert.equal((await owner.query("SELECT state FROM club_event WHERE id=$1", [event])).rows[0].state, "pending_approval", "the club's own approval still decides");

  // A note and a request reach the club leads, the coordinator and the office; plain members and other roles see nothing.
  await assert.rejects(sendClubDepartmentNote(hod, { club, kind: "note", body: " " }));
  await sendClubDepartmentNote(hod, { club, kind: "note", body: "Please share the speaker list with the department." });
  await sendClubDepartmentNote(hod, { club, kind: "request", body: "Book the seminar hall through the office." });
  for (const who of [lead, teacher, admin]) {
    const records = await clubDepartmentRecords(who, club, [event, dropped]);
    assert.deepEqual(records?.notes.map(n => n.kind), ["request", "note"], who.role);
    assert.equal(records?.endorsements.get(event)?.decision, "endorsed");
    assert.equal(records?.endorsements.has(dropped), false);
  }
  for (const who of [member, as.get("replacement")!, hod, { ...as.get("tenant")!, role: "admin" as const }])
    assert.equal(await clubDepartmentRecords(who, club, [event]), null, who.role);

  const request=(await clubDepartmentRecords(lead,club,[event]))!.notes.find(n=>n.kind==="request")!;
  for(const who of [member,teacher,admin,hod,{...lead,institution:fixtures.otherInstitution}])await assert.rejects(replyToDepartmentNote(who,{club,note:request.id,body:"Fictional reply"}));
  await replyToDepartmentNote(lead,{club,note:request.id,body:"The hall request is ready for review."});
  assert.equal((await departmentClubCoordination(hod)).notes.find(n=>n.id===request.id)?.replies[0].body,"The hall request is ready for review.");
  await owner.query("UPDATE club SET state='archived' WHERE institution_id=$1 AND id=$2",[fixtures.institution,club]);
  try{await assert.rejects(replyToDepartmentNote(lead,{club,note:request.id,body:"Archived club"}));}finally{await owner.query("UPDATE club SET state='active' WHERE institution_id=$1 AND id=$2",[fixtures.institution,club]);}
  await owner.query(`CREATE FUNCTION fail_department_reply_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='club.department_reply_sent' THEN RAISE EXCEPTION 'Fictional audit failure'; END IF; RETURN NEW; END $$`);
  await owner.query("CREATE TRIGGER fail_department_reply_audit BEFORE INSERT ON audit_event FOR EACH ROW EXECUTE FUNCTION fail_department_reply_audit()");
  try{await assert.rejects(replyToDepartmentNote(lead,{club,note:request.id,body:"Unconfirmed reply"}));}finally{await owner.query("DROP TRIGGER fail_department_reply_audit ON audit_event");await owner.query("DROP FUNCTION fail_department_reply_audit()");}
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM club_department_reply WHERE institution_id=$1 AND note_id=$2",[fixtures.institution,request.id])).rows[0].n,1,"an audit failure leaves no reply record");
  await owner.query("UPDATE club_grant SET ended_at=now() WHERE institution_id=$1 AND club_id=$2 AND account_id=$3",[fixtures.institution,club,lead.account]);
  try{await assert.rejects(replyToDepartmentNote(lead,{club,note:request.id,body:"Revoked reply"}));}finally{await owner.query("UPDATE club_grant SET ended_at=NULL WHERE institution_id=$1 AND club_id=$2 AND account_id=$3",[fixtures.institution,club,lead.account]);}
  await owner.query("UPDATE department SET active=false WHERE institution_id=$1 AND id=$2",[fixtures.institution,fixtures.department]);
  try{await assert.rejects(replyToDepartmentNote(lead,{club,note:request.id,body:"Disabled department"}));assert.equal(await clubDepartmentRecords(lead,club,[event]),null);}finally{await owner.query("UPDATE department SET active=true WHERE institution_id=$1 AND id=$2",[fixtures.institution,fixtures.department]);}

  for(let n=0;n<11;n++)await replyToDepartmentNote(lead,{club,note:request.id,body:`Fictional follow-up ${n}`});
  const first=(await clubDepartmentRecords(lead,club,[event],{note:request.id,replyPage:1}))!.notes.find(n=>n.id===request.id)!;
  const second=(await clubDepartmentRecords(lead,club,[event],{note:request.id,replyPage:2}))!.notes.find(n=>n.id===request.id)!;
  assert.equal(first.replies.length,11,"bounded page includes one look-ahead reply");
  assert.equal(second.replies.length,2);assert.ok(second.replies.some(r=>r.body==="The hall request is ready for review."));
  assert.equal((await clubDepartmentRecords(lead,club,[event],{note:request.id,replyPage:99}))!.notes.find(n=>n.id===request.id)!.replies.length,0);
  await assert.rejects(clubDepartmentRecords(lead,club,[event],{note:request.id,replyPage:0}));
  await assert.rejects(departmentClubCoordination(hod,{note:request.id,replyPage:-1}));

  // Moving the club to another department ends this HOD's coordination and clears the coordinator.
  await linkClubDepartment(admin, { club, department: fixtures.department });
  assert.equal((await clubDepartment(admin, club))?.coordinator_id, teacher.account, "saving the same department keeps the coordinator");
  await linkClubDepartment(admin, { club, department: fixtures.otherDepartment });
  assert.equal((await clubDepartment(admin, club))?.coordinator, null);
  await assert.rejects(replyToDepartmentNote(lead,{club,note:request.id,body:"Stale department thread"}));
  await assert.rejects(sendClubDepartmentNote(hod, { club, kind: "note", body: "Still here?" }), /unavailable|out of date|can do this/);
  assert.equal(await clubDepartmentRecords(teacher, club, [event]), null, "the old coordinator no longer reads department records");
  assert.deepEqual((await clubDepartmentRecords(lead, club, [event]))?.notes, [], "the new department has sent nothing");

  const actions = (await owner.query(`SELECT action FROM audit_event WHERE actor_id=$1 AND (entity_id IN ($2,$3)
    OR entity_id IN (SELECT id FROM club_department_note WHERE club_id=$2)) ORDER BY occurred_at`, [hod.account, club, event])).rows.map(r => r.action);
  assert.deepEqual(actions, ["club.coordinator_named", "club.event_returned", "club.event_endorsed", "club.department_note_sent", "club.department_request_sent"]);
  await linkClubDepartment(admin, { club, department: "" });
});
