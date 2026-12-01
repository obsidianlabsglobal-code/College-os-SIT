// covers: OP-006, OP-015, OP-013, OP-011, OP-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { addCaseNote, assignCase, cases, caseStaff, closeCase, confirmCase, decideResponseWindow, openCase, proposeResponseWindow, reopenCase,
  responsePolicy, startCase } from "../lib/cases";
import { notifications, runJobs } from "../lib/automation";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
let hadPolicy = false;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const find = async (scope: Scope, kind: "facility" | "safety", id: string) => (await cases(scope, kind)).find(c => c.id === id);

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  hadPolicy = !!(await owner.query("SELECT 1 FROM incident_response_policy WHERE institution_id=$1", [i])).rowCount;
  assert.equal(hadPolicy, false, "the demo college starts on the default response window");
});
after(async () => {
  const caseIds = (await owner.query("SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, caseIds]);
  await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [i, as.get("replacement")!.account]);
  if (!hadPolicy) await owner.query("DELETE FROM incident_response_policy WHERE institution_id=$1", [i]);
  await Promise.all([db.end(), owner.end()]);
});

test("a repair is assigned, worked and resolved; only its reporter confirms it, and a confirmed repair cannot be reopened", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const id = await openCase(faculty, { kind: "facility", title: `Fan not turning ${tag}`, body: "Ceiling fan in Room 101 is stuck" });
  await rejects(() => confirmCase(faculty, id), /unavailable/);  // not resolved yet
  await rejects(() => assignCase(as.get("hod")!, { case: id, assignee: admin.account }), /unavailable/);
  await assignCase(admin, { case: id, assignee: admin.account });
  await startCase(admin, id);
  await closeCase(admin, { case: id, outcome: "resolved", reason: "Replaced the capacitor" });
  for (const scope of [admin, student, as.get("hod")!, as.get("principal")!, { ...as.get("tenant")!, role: "faculty" as const }, { ...faculty, role: "student" as const }])
    await rejects(() => confirmCase(scope, id), /unavailable/);
  await confirmCase(faculty, id);
  await rejects(() => confirmCase(faculty, id), /unavailable/);
  await rejects(() => reopenCase(faculty, { case: id, reason: "Changed my mind" }), /unavailable/);
  const done = (await find(admin, "facility", id))!;
  assert.equal(done.state, "resolved");
  assert.ok(done.confirmed_at, "the confirmation is stored");
  const { rows: [{ revision }] } = await owner.query("SELECT revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='case.confirmed'", [i, id]);
  assert.equal(revision, 5, "opened 1, assigned 2, started 3, closed 4, confirmed 5");
  const declined = await openCase(faculty, { kind: "facility", title: `Paint the corridor ${tag}`, body: "Walls are faded" });
  await assignCase(admin, { case: declined, assignee: admin.account });
  await closeCase(admin, { case: declined, outcome: "declined", reason: "Scheduled for the summer break" });
  await rejects(() => confirmCase(faculty, declined), /unavailable/);
  await assert.rejects(owner.query("UPDATE case_record SET confirmed_at=now() WHERE institution_id=$1 AND id=$2", [i, declined]), /case_record_confirmed/);
});

test("repairs go only to current office staff, and a case whose owner has left is flagged for reassignment", async () => {
  const admin = as.get("admin")!, faculty = as.get("faculty")!, replacement = as.get("replacement")!;
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')", [i, replacement.account]);
  const deputy: Scope = { ...replacement, role: "admin" };
  const id = await openCase(faculty, { kind: "facility", title: `Door lock jammed ${tag}`, body: "Lab 2 door does not lock" });
  await rejects(() => assignCase(admin, { case: id, assignee: as.get("student")!.account }), /current staff/);
  await rejects(() => assignCase(admin, { case: id, assignee: as.get("faculty")!.account }), /current staff/);
  await assignCase(admin, { case: id, assignee: replacement.account });
  assert.equal((await find(admin, "facility", id))?.owner_current, true);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [i, replacement.account]);
  assert.equal((await find(admin, "facility", id))?.owner_current, false, "flagged once the owner's office membership ends");
  assert.ok(!(await caseStaff(admin, "facility")).some(p => p.id === replacement.account), "no longer offered as an owner");
  await rejects(() => startCase(deputy, id), /unavailable/);
  await rejects(() => closeCase(deputy, { case: id, outcome: "resolved", reason: "x" }), /unavailable/);
  await rejects(() => assignCase(admin, { case: id, assignee: replacement.account }), /unavailable/);
  await assignCase(admin, { case: id, assignee: admin.account });
  assert.equal((await find(admin, "facility", id))?.owner_current, true);
});

test("the history of a report lists its steps; the reporter sees staff steps without names and no notes", async () => {
  const admin = as.get("admin")!, student = as.get("student")!;
  const id = await openCase(student, { kind: "facility", title: `Broken bench ${tag}`, body: "Bench in Room 101 row 3 is cracked" });
  await assignCase(admin, { case: id, assignee: admin.account });
  await addCaseNote(admin, { case: id, body: "Carpenter booked for Friday" });
  const staffView = (await find(admin, "facility", id))!.history;
  assert.deepEqual(staffView.map(h => h.action), ["case.opened", "case.assigned", "case.noted"]);
  assert.deepEqual(staffView.map(h => h.actor), ["Asha Sen", "Mira Bose", "Mira Bose"]);
  const own = (await find(student, "facility", id))!.history;
  assert.deepEqual(own.map(h => [h.action, h.actor]), [["case.opened", "Asha Sen"], ["case.assigned", null]]);
  assert.equal(await find(as.get("outsider")!, "facility", id), undefined, "other members do not see the report or its history");
  assert.equal(await find({ ...as.get("tenant")!, role: "admin" }, "facility", id), undefined);
  assert.deepEqual((await cases(admin, "grievance")).flatMap(c => c.history), [], "history is limited to repair and safety reports");
});

test("the safety response window is proposed by the office, approved by the principal, and drives the flag and the in-app alert", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, student = as.get("student")!;
  const { rows: [{ started }] } = await owner.query("SELECT clock_timestamp() AS started");
  assert.equal((await responsePolicy(admin))?.escalate_hours, 24);
  for (const alias of ["student", "faculty", "hod"]) assert.equal(await responsePolicy(as.get(alias)!), null, alias);
  assert.equal(await responsePolicy({ ...as.get("tenant")!, role: "admin" }), null);
  const id = await openCase(student, { kind: "safety", title: `Wet floor near stairs ${tag}`, body: "Water leaking at Block A stairs" });
  await owner.query("UPDATE case_record SET created_at=now()-interval '3 hours' WHERE institution_id=$1 AND id=$2", [i, id]);
  assert.equal((await find(admin, "safety", id))?.escalated, false, "within the default 24 hours");

  await rejects(() => proposeResponseWindow(principal, { hours: 2, reason: "x" }), /unavailable/);
  await rejects(() => proposeResponseWindow(student, { hours: 2, reason: "x" }), /unavailable/);
  await rejects(() => proposeResponseWindow({ ...as.get("tenant")!, role: "admin" }, { hours: 2, reason: "x" }), /unavailable/);
  await rejects(() => proposeResponseWindow(admin, { hours: 0, reason: "x" }));
  await rejects(() => proposeResponseWindow(admin, { hours: 24, reason: "Same" }), /already/);
  await proposeResponseWindow(admin, { hours: 2, reason: "Hazards need a same-morning response" });
  const pending = (await responsePolicy(principal))!;
  assert.deepEqual([pending.escalate_hours, pending.proposed_hours, pending.proposer], [24, 2, "Mira Bose"]);
  assert.equal((await find(admin, "safety", id))?.escalated, false, "a proposal changes nothing until approved");
  await rejects(() => decideResponseWindow(admin, { decision: "approved", revision: pending.revision }), /unavailable/);
  await rejects(() => decideResponseWindow({ ...as.get("tenant")!, role: "principal" }, { decision: "approved", revision: pending.revision }));
  await rejects(() => decideResponseWindow(principal, { decision: "approved", revision: pending.revision + 5 }), /changed/);
  await decideResponseWindow(principal, { decision: "approved", revision: pending.revision });
  const approved = (await responsePolicy(admin))!;
  assert.deepEqual([approved.escalate_hours, approved.proposed_hours, approved.approved_by], [2, null, "Leela Varma"]);
  await rejects(() => decideResponseWindow(principal, { decision: "approved", revision: approved.revision }), /changed/);  // nothing left to approve
  assert.equal((await find(admin, "safety", id))?.escalated, true, "past the approved 2 hours");
  assert.equal((await find(principal, "safety", id))?.escalated, true);

  const alerted = async () => (await owner.query("SELECT count(*)::int AS n FROM notification WHERE institution_id=$1 AND entity_id=$2 AND kind='case'", [i, id])).rows[0].n;
  for (let n = 0; n < 40 && !(await alerted()); n++) { await runJobs({ worker: "facility-test" }); await new Promise(r => setTimeout(r, 100)); }
  for (const scope of [admin, principal]) assert.ok((await notifications(scope)).some(m => m.entity_id === id && m.title === "A safety report has no owner past the response window"));
  assert.ok(!(await notifications(student)).some(m => m.entity_id === id && m.title.startsWith("A safety report")), "the reporter is not paged");

  await proposeResponseWindow(admin, { hours: 48, reason: "Too many alerts" });
  await decideResponseWindow(principal, { decision: "declined", revision: (await responsePolicy(principal))!.revision });
  assert.equal((await responsePolicy(admin))?.escalate_hours, 2, "a declined proposal keeps the approved window");
  await assignCase(admin, { case: id, assignee: admin.account });
  assert.equal((await find(admin, "safety", id))?.escalated, false);
  const actions = (await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$1 AND action LIKE 'incident_policy.%' AND occurred_at>=$2 ORDER BY id", [i, started])).rows;
  assert.deepEqual(actions.map(a => a.action), ["incident_policy.proposed", "incident_policy.approved", "incident_policy.proposed", "incident_policy.declined"]);
});
