// covers: ID-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { adoptionAreas, adoptionOffice, changeAdoption, myAdoption } from "../lib/adoption";
import { pilotHealth } from "../lib/pilot-health";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution: string = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const made = { decisions: [] as string[], sessions: [] as string[], requests: [] as string[], membership: null as string | null };

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const alias of ["admin", "faculty", "hod", "principal", "student", "tenant", "replacement"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => {
  const entities = [...made.decisions, ...made.sessions, ...made.requests];
  await owner.query("DELETE FROM audit_event WHERE entity_id=ANY($1::uuid[])", [entities]);
  await owner.query("DELETE FROM training_invitation WHERE session_id=ANY($1::uuid[])", [made.sessions]);
  await owner.query("DELETE FROM training_session WHERE id=ANY($1::uuid[])", [made.sessions]);
  await owner.query("DELETE FROM staff_support_request WHERE id=ANY($1::uuid[])", [made.requests]);
  await owner.query("DELETE FROM adoption_decision WHERE id=ANY($1::uuid[])", [made.decisions]);
  if (made.membership) await owner.query("DELETE FROM membership WHERE id=$1", [made.membership]);
  await Promise.all([db.end(), owner.end()]);
});

const admin = () => as("admin", "admin");
async function decide(area: string, choice: string, ownerAlias: string, reason = "Agreed with the area owner at the rollout meeting") {
  const decision = await changeAdoption(admin(), { operation: "decide", area, choice, system: "Paper register", owner: id.get(ownerAlias), reason });
  made.decisions.push(decision);
  return decision;
}

test("the office records a decision with an owner, only that owner confirms, and a new decision supersedes it with history kept", async () => {
  const office = (await adoptionOffice(admin()))!;
  // Prefer an area with no decision yet, so the pilot health count visibly moves.
  const area = adoptionAreas.find(a => !office.decisions.some(d => d.area === a)) ?? "library";
  const hadArea = office.decisions.some(d => d.area === area);
  const health = (await pilotHealth(admin()))!.adoption;
  assert.equal(health.areas, adoptionAreas.length);

  const first = await decide(area, "overlay", "hod");
  for (const who of [as("faculty", "faculty"), admin(), as("principal", "principal"), as("student", "student")])
    await assert.rejects(changeAdoption(who, { operation: "confirm", decision: first }), /unavailable/, "only the named owner confirms");
  assert.equal((await myAdoption(as("hod", "hod")))!.decisions.find(d => d.id === first)?.confirmed_at, null, "awaiting the owner");
  assert.equal((await myAdoption(as("principal", "principal")))!.decisions.some(d => d.id === first), false, "not shown to someone else");
  const midway = (await pilotHealth(admin()))!.adoption;
  assert.equal(midway.decided, health.decided + (hadArea ? 0 : 1));

  await changeAdoption(as("hod", "hod"), { operation: "confirm", decision: first });
  await assert.rejects(changeAdoption(as("hod", "hod"), { operation: "confirm", decision: first }), /unavailable/, "confirmed only once");
  assert.ok((await myAdoption(as("hod", "hod")))!.decisions.find(d => d.id === first)?.confirmed_at);
  const confirmed = (await pilotHealth(admin()))!.adoption;
  assert.equal(confirmed.confirmed, midway.confirmed + 1);

  const second = await decide(area, "integrate", "principal", "The principal wants NEXUS to read from the existing system");
  const rows = (await adoptionOffice(admin()))!.decisions.filter(d => d.area === area);
  const [now, old] = [rows.find(d => d.id === second)!, rows.find(d => d.id === first)!];
  assert.deepEqual([now.current, now.version, now.choice, now.confirmed_at], [true, old.version + 1, "integrate", null], "the new version is in force, awaiting its owner");
  assert.deepEqual([old.current, old.choice, Boolean(old.confirmed_at)], [false, "overlay", true], "the earlier version is kept as history");
  assert.equal(rows.filter(d => d.current).length, 1, "one current decision per area");
  assert.equal((await myAdoption(as("hod", "hod")))!.decisions.some(d => d.id === first), false, "a superseded decision leaves the owner's list");
  const superseded = (await pilotHealth(admin()))!.adoption;
  assert.equal(superseded.decided, midway.decided);
  assert.equal(superseded.confirmed, confirmed.confirmed - 1, "the new decision waits for its owner");

  const third = await decide(area, "replace", "principal");
  await assert.rejects(changeAdoption(as("principal", "principal"), { operation: "confirm", decision: second }), /unavailable/, "a superseded decision cannot be confirmed");
  await changeAdoption(as("principal", "principal"), { operation: "confirm", decision: third });
  assert.equal((await pilotHealth(admin()))!.adoption.confirmed, confirmed.confirmed);
});

test("the owner must be a current staff member of this college, a reason is required, and only the office decides", async () => {
  for (const who of ["student", "tenant"])
    await assert.rejects(changeAdoption(admin(), { operation: "decide", area: "fees", choice: "replace", owner: id.get(who), reason: "x" }), /current staff member/);
  await assert.rejects(changeAdoption(admin(), { operation: "decide", area: "fees", choice: "replace", owner: "no-such-account", reason: "x" }), /current staff member/);
  await assert.rejects(changeAdoption(admin(), { operation: "decide", area: "fees", choice: "replace", owner: id.get("hod"), reason: "  " }), { name: "ZodError" });
  await assert.rejects(changeAdoption(admin(), { operation: "decide", area: "hostel", choice: "replace", owner: id.get("hod"), reason: "x" }), { name: "ZodError" });
  await assert.rejects(changeAdoption(admin(), { operation: "decide", area: "fees", choice: "maybe", owner: id.get("hod"), reason: "x" }), { name: "ZodError" });
  for (const who of [as("student", "student"), as("faculty", "faculty"), as("hod", "hod"), as("principal", "principal"), as("faculty", "admin"), as("admin", "admin", f.otherInstitution)])
    await assert.rejects(changeAdoption(who, { operation: "decide", area: "fees", choice: "replace", owner: id.get("hod"), reason: "x" }), /unavailable/);
  assert.equal((await owner.query("SELECT 1 FROM adoption_decision WHERE institution_id=$1 AND area='fees' AND reason='x'", [f.institution])).rowCount, 0);
  assert.equal(await adoptionOffice(as("faculty", "faculty")), null);
  assert.equal(await myAdoption(as("student", "student")), null);
});

test("training sessions record attendance, and members see only their own invitations and help requests", async () => {
  const before = (await pilotHealth(admin()))!.adoption;
  const trainedBefore = (await owner.query(`SELECT 1 FROM training_invitation WHERE institution_id=$1 AND member_id=$2 AND attendance='attended'`,
    [f.institution, id.get("faculty")])).rowCount;
  const session = { operation: "session", topic: "Taking attendance in NEXUS", day: "2026-12-02", runBy: "Obsidian Labs onboarding team" };
  for (const who of ["student", "tenant"])
    await assert.rejects(changeAdoption(admin(), { ...session, members: [id.get("faculty"), id.get(who)] }), /current staff members/);
  await assert.rejects(changeAdoption(admin(), { ...session, members: [] }), { name: "ZodError" });
  await assert.rejects(changeAdoption(as("hod", "hod"), { ...session, members: [id.get("faculty")] }), /unavailable/);
  const training = await changeAdoption(admin(), { ...session, members: [id.get("faculty"), id.get("hod"), id.get("faculty")] });
  made.sessions.push(training);

  await changeAdoption(admin(), { operation: "attendance", session: training, member: id.get("faculty"), attendance: "attended" });
  await changeAdoption(admin(), { operation: "attendance", session: training, member: id.get("hod"), attendance: "missed" });
  await assert.rejects(changeAdoption(admin(), { operation: "attendance", session: training, member: id.get("principal"), attendance: "attended" }), /unavailable/, "not invited");
  await assert.rejects(changeAdoption(as("faculty", "faculty"), { operation: "attendance", session: training, member: id.get("faculty"), attendance: "attended" }), /unavailable/);

  const mine = (await myAdoption(as("faculty", "faculty")))!.invitations.filter(i => i.session_id === training);
  assert.deepEqual(mine.map(i => [i.member_id, i.attendance, i.held_on]), [[id.get("faculty"), "attended", "2026-12-02"]], "a member sees only their own invitation");
  assert.deepEqual((await myAdoption(as("hod", "hod")))!.invitations.filter(i => i.session_id === training).map(i => i.attendance), ["missed"]);
  assert.equal((await myAdoption(as("principal", "principal")))!.invitations.some(i => i.session_id === training), false);
  assert.equal((await adoptionOffice(admin()))!.invitations.filter(i => i.session_id === training).length, 2, "the office sees everyone invited");

  await assert.rejects(changeAdoption(as("student", "student"), { operation: "request", body: "I need help" }), /unavailable/);
  await assert.rejects(changeAdoption(as("faculty", "faculty"), { operation: "request", body: " " }), { name: "ZodError" });
  const asked = await changeAdoption(as("faculty", "faculty"), { operation: "request", body: "Marking attendance for a lab batch" });
  const other = await changeAdoption(as("principal", "principal"), { operation: "request", body: "Reading the fees overlay" });
  made.requests.push(asked, other);
  const waiting = (await pilotHealth(admin()))!.adoption;
  assert.equal(waiting.waiting, before.waiting + 2);
  assert.deepEqual((await myAdoption(as("faculty", "faculty")))!.requests.filter(r => [asked, other].includes(r.id)).map(r => r.id), [asked], "only their own requests");
  const office = (await adoptionOffice(admin()))!.requests;
  assert.ok([asked, other].every(r => office.some(o => o.id === r)), "the office sees every request");

  await assert.rejects(changeAdoption(as("faculty", "faculty"), { operation: "answer", request: asked, answer: "Done" }), /unavailable/);
  await changeAdoption(admin(), { operation: "answer", request: asked, answer: "Open the class, choose the batch, then mark." });
  await assert.rejects(changeAdoption(admin(), { operation: "answer", request: asked, answer: "Again" }), /unavailable/, "answered only once");
  const answered = (await myAdoption(as("faculty", "faculty")))!.requests.find(r => r.id === asked)!;
  assert.deepEqual([answered.answer, answered.answered_by], ["Open the class, choose the batch, then mark.", "Mira Bose"]);

  const after = (await pilotHealth(admin()))!.adoption;
  assert.equal(after.waiting, before.waiting + 1);
  assert.equal(after.trained, before.trained + (trainedBefore ? 0 : 1), "the teacher who attended counts as trained");
  assert.ok(after.trained <= after.staff);
});

test("another college sees none of it and cannot act on it", async () => {
  const { rows: [row] } = await owner.query<{ id: string }>("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin') RETURNING id",
    [f.otherInstitution, id.get("tenant")]);
  made.membership = row.id;
  const otherOffice = as("tenant", "admin", f.otherInstitution);
  const seen = (await adoptionOffice(otherOffice))!;
  assert.equal(seen.decisions.some(d => made.decisions.includes(d.id)), false);
  assert.equal(seen.invitations.some(i => made.sessions.includes(i.session_id)), false);
  assert.equal(seen.requests.some(r => made.requests.includes(r.id)), false);
  assert.equal(seen.staff.some(s => s.id === id.get("hod")), false);
  await assert.rejects(changeAdoption(otherOffice, { operation: "answer", request: made.requests[1], answer: "x" }), /unavailable/);
  await assert.rejects(changeAdoption(otherOffice, { operation: "attendance", session: made.sessions[0], member: id.get("faculty"), attendance: "missed" }), /unavailable/);
  await assert.rejects(changeAdoption(otherOffice, { operation: "decide", area: "fees", choice: "replace", owner: id.get("hod"), reason: "x" }), /current staff member/);
  await assert.rejects(changeAdoption(as("hod", "hod", f.otherInstitution), { operation: "confirm", decision: made.decisions[0] }), /unavailable/);
  assert.equal(await adoptionOffice(as("tenant", "admin")), null, "no admin membership in this college");
  assert.equal(await pilotHealth({ ...as("tenant", "admin") }), null);
});

test("every change is audited with metadata only", async () => {
  const { rows } = await owner.query<{ action: string; actor_id: string; subject_id: string | null; ref: string | null; institution_id: string }>(
    "SELECT action,actor_id,subject_id,ref,institution_id FROM audit_event WHERE entity_id=ANY($1::uuid[]) ORDER BY id", [[...made.decisions, ...made.sessions, ...made.requests]]);
  const count = (action: string) => rows.filter(r => r.action === action).length;
  assert.deepEqual([count("adoption.decide"), count("adoption.confirm"), count("training.session"), count("training.attendance"), count("support.request"), count("support.answer")],
    [3, 2, 1, 2, 2, 1]);
  assert.ok(rows.every(r => r.institution_id === f.institution && r.ref === null), "tenant-scoped, no free text");
  assert.equal(rows.find(r => r.action === "adoption.confirm")!.actor_id, id.get("hod"), "the owner confirms as themselves");
  assert.deepEqual(rows.filter(r => r.action === "training.attendance").map(r => r.subject_id).sort(), [id.get("faculty"), id.get("hod")].sort());
});
