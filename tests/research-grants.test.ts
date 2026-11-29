// covers: CR-034
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { categories, changeGrant, changeGrantCall, grantApplications, grantCalls, rupees, stateLabels, stepLabels } from "../lib/research-grants";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const calls: string[] = [];
after(async () => {
  await owner.query("DELETE FROM grant_step WHERE institution_id=$1 AND application_id IN (SELECT id FROM grant_application WHERE institution_id=$1 AND call_id=ANY($2))", [f.institution, calls]);
  await owner.query("DELETE FROM grant_budget_line WHERE institution_id=$1 AND application_id IN (SELECT id FROM grant_application WHERE institution_id=$1 AND call_id=ANY($2))", [f.institution, calls]);
  await owner.query("DELETE FROM grant_application WHERE institution_id=$1 AND call_id=ANY($2)", [f.institution, calls]);
  await owner.query("DELETE FROM grant_call WHERE institution_id=$1 AND id=ANY($2)", [f.institution, calls]);
  await Promise.all([owner.end(), db.end()]);
});

const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});
const plain = (value: string) => assert.doesNotMatch(value, /\b[a-z]+_[a-z_]+\b|undefined|null|NaN/);

test("CR-034: a grant application moves from draft through the department head and principal to the funder's recorded decision", async () => {
  const [office, lead, peer, hod, principal, student] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("replacement", "faculty"),
    actor("hod", "hod"), actor("principal", "principal"), actor("student", "student")]);
  const elsewhere = { ...lead, institution: f.otherInstitution };
  const tag = randomUUID().slice(0, 8);
  const future = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const past = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const call = { operation: "create", funder: "Fictional Science Board " + tag, title: "Fictional early career call", closes: future, max: "500000" };

  // Calls: only the office records them; amounts are whole rupees.
  await assert.rejects(() => changeGrantCall(lead, call), /unavailable/);
  await assert.rejects(() => changeGrantCall(office, { ...call, closes: past }), /closing date/);
  for (const max of ["0", "12.5", "-4", "five", "12345678901"]) await assert.rejects(() => changeGrantCall(office, { ...call, max }), { name: "ZodError" });
  const id = await changeGrantCall(office, call);
  calls.push(id);
  const listed = (await grantCalls(lead)).find(row => row.id === id)!;
  assert.deepEqual([listed.max_paise, listed.open, listed.closes_on], [50000000, true, future]);
  assert.deepEqual(await grantCalls(student), []);
  assert.deepEqual(await grantCalls(elsewhere), []);

  // Drafting: a teacher in the department, against an open call.
  const draft = { operation: "create", call: id, department: f.department, title: "Fictional soil sensor network " + tag, summary: "Fictional twelve-month study." };
  await assert.rejects(() => changeGrant(peer, draft), /open call and a department you teach in/);
  await assert.rejects(() => changeGrant(lead, { ...draft, department: f.otherDepartment }), /open call and a department you teach in/);
  await assert.rejects(() => changeGrant(hod, draft), /unavailable/);
  await assert.rejects(() => changeGrant(elsewhere, draft), /open call/);
  const app = await changeGrant(lead, draft);
  const mine = async (who: Scope = lead) => (await grantApplications(who)).find(row => row.id === app);
  assert.equal((await mine())!.state, "draft");
  for (const reader of [hod, principal, office, student, peer, elsewhere]) assert.equal(await mine(reader), undefined, "a draft that was never sent stays with the applicant");

  // Budget: integer paise, total checked against the call's limit, stale revisions refused.
  let revision = (await mine())!.revision;
  await assert.rejects(() => changeGrant(lead, { operation: "submit", application: app, expected: revision }), /at least one budget line/);
  const line = (category: string, description: string, amount: string) => ({ operation: "add-line", application: app, category, description, amount });
  await changeGrant(lead, { ...line("equipment", "Fictional soil sensors (20)", "300000"), expected: revision++ });
  await assert.rejects(() => changeGrant(lead, { ...line("travel", "Stale", "1000"), expected: revision - 1 }), /changed\. Refresh/);
  await assert.rejects(() => changeGrant(lead, { ...line("snacks", "Bad category", "1000"), expected: revision }), { name: "ZodError" });
  await assert.rejects(() => changeGrant(lead, { ...line("travel", "Bad amount", "99.50"), expected: revision }), { name: "ZodError" });
  await changeGrant(lead, { ...line("travel", "Fictional field visits", "250000"), expected: revision++ });
  assert.equal((await mine())!.total_paise, 55000000);
  await assert.rejects(() => changeGrant(lead, { operation: "submit", application: app, expected: revision }), /total ₹5,50,000 is above this call's limit of ₹5,00,000/);
  await changeGrant(lead, { operation: "remove-line", application: app, expected: revision++, line: 2 });
  await changeGrant(lead, { ...line("travel", "Fictional field visits, fewer trips", "150000"), expected: revision++ });
  let current = (await mine())!;
  assert.deepEqual(current.lines.map(l => [l.line, l.category, l.amount_paise]), [[1, "equipment", 30000000], [2, "travel", 15000000]]);
  assert.equal(rupees(current.total_paise), "₹4,50,000");

  // Internal approval: department head first, then the principal; a return sends it back as a draft with the note kept.
  await assert.rejects(() => changeGrant(student, { operation: "submit", application: app, expected: revision }), /unavailable/);
  await changeGrant(lead, { operation: "submit", application: app, expected: revision++ });
  await assert.rejects(() => changeGrant(lead, { operation: "edit", application: app, expected: revision, title: "Late edit", summary: "x" }), /Only a draft/);
  assert.equal((await mine(hod))!.state, "hod_review");
  assert.equal(await mine(principal), undefined);
  await assert.rejects(() => changeGrant(peer, { operation: "approve", application: app, expected: revision }), /unavailable/);
  await assert.rejects(() => changeGrant(principal, { operation: "approve", application: app, expected: revision }), /not at that step/);
  await assert.rejects(() => changeGrant(office, { operation: "award", application: app, expected: revision, amount: "1000", note: "Early" }), /not at that step/);
  await assert.rejects(() => changeGrant(hod, { operation: "return", application: app, expected: revision }), { name: "ZodError" }, "a return needs a note");
  await changeGrant(hod, { operation: "return", application: app, expected: revision++, note: "Add the data management plan." });
  assert.equal((await mine(hod))!.state, "draft", "the head still sees a returned application");
  await changeGrant(lead, { operation: "edit", application: app, expected: revision++, title: draft.title, summary: "Fictional study with a data management plan." });
  await changeGrant(lead, { operation: "submit", application: app, expected: revision++ });
  const race = await Promise.allSettled([changeGrant(hod, { operation: "approve", application: app, expected: revision }),
    changeGrant(hod, { operation: "approve", application: app, expected: revision })]);
  assert.equal(race.filter(r => r.status === "fulfilled").length, 1, "a repeated approval is refused");
  revision++;
  assert.equal((await mine(principal))!.state, "principal_review");
  await assert.rejects(() => changeGrant(hod, { operation: "approve", application: app, expected: revision }), /not at that step/);
  await changeGrant(principal, { operation: "approve", application: app, expected: revision++, note: "Within the research budget." });

  // The office records the funder's decision; no more than requested.
  assert.equal((await mine(office))!.state, "approved");
  await assert.rejects(() => changeGrant(lead, { operation: "award", application: app, expected: revision, amount: "400000", note: "Self" }), /unavailable/);
  await assert.rejects(() => changeGrant(office, { operation: "award", application: app, expected: revision, amount: "450001", note: "Too much" }), /more than the ₹4,50,000 requested/);
  await assert.rejects(() => changeGrant(office, { operation: "award", application: app, expected: revision, amount: "400000" }), { name: "ZodError" });
  await changeGrant(office, { operation: "award", application: app, expected: revision++, amount: "400000", note: "Fictional sanction letter 17" });
  await assert.rejects(() => changeGrant(office, { operation: "not-award", application: app, expected: revision, note: "Again" }), /not at that step/);
  current = (await mine())!;
  assert.deepEqual([current.state, current.awarded_paise, current.revision], ["awarded", 40000000, revision]);
  assert.deepEqual(current.steps.map(s => [s.action, s.actor, s.note]), [
    ["submitted", "Riya Rao", null], ["hod_returned", "Dev Iyer", "Add the data management plan."], ["submitted", "Riya Rao", null],
    ["hod_approved", "Dev Iyer", null], ["principal_approved", "Leela Varma", "Within the research budget."], ["awarded", "Mira Bose", "Fictional sanction letter 17"],
  ]);
  assert.deepEqual((await mine(office))!.steps.length, 6);
  const { rows } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, app]);
  assert.deepEqual(rows.map(r => r.action), ["grant.drafted", "grant.line_added", "grant.line_added", "grant.line_removed", "grant.line_added", "grant.submitted",
    "grant.hod_returned", "grant.edited", "grant.submitted", "grant.hod_approved", "grant.principal_approved", "grant.awarded"]);

  // A second application is not awarded; a third is stopped by a withdrawn call and then withdrawn by its applicant.
  const second = await changeGrant(lead, { ...draft, title: "Fictional second proposal " + tag });
  await changeGrant(lead, { ...line("other", "Fictional analysis", "10000"), application: second, expected: 1 });
  for (const [who, operation] of [[lead, "submit"], [hod, "approve"], [principal, "approve"]] as const)
    await changeGrant(who, { operation, application: second, expected: (await grantApplications(who)).find(r => r.id === second)!.revision });
  await changeGrant(office, { operation: "not-award", application: second, expected: 5, note: "Fictional regret letter" });
  const lost = (await grantApplications(lead)).find(r => r.id === second)!;
  assert.deepEqual([lost.state, lost.awarded_paise], ["not_awarded", null]);

  const third = await changeGrant(lead, { ...draft, title: "Fictional third proposal " + tag });
  await changeGrant(lead, { ...line("consumables", "Fictional reagents", "5000"), application: third, expected: 1 });
  await assert.rejects(() => changeGrantCall(lead, { operation: "withdraw", call: id }), /unavailable/);
  await changeGrantCall(office, { operation: "withdraw", call: id });
  await assert.rejects(() => changeGrantCall(office, { operation: "withdraw", call: id }), /unavailable/);
  assert.equal((await grantCalls(lead)).find(row => row.id === id), undefined);
  await assert.rejects(() => changeGrant(lead, draft), /open call/);
  await assert.rejects(() => changeGrant(lead, { operation: "submit", application: third, expected: 2 }), /closed or was withdrawn/);
  await changeGrant(lead, { operation: "withdraw", application: third, expected: 2 });
  await assert.rejects(() => changeGrant(lead, { operation: "submit", application: third, expected: 3 }), /not at that step/);
  assert.equal((await grantApplications(lead)).find(r => r.id === third)!.state, "withdrawn");
  assert.equal((await grantApplications(hod)).find(r => r.id === third), undefined, "an application never sent stays with the applicant");
  assert.equal((await grantApplications(hod)).find(r => r.id === second)?.state, "not_awarded");

  // Everything shown on screen is plain language.
  for (const label of [...Object.values(stateLabels), ...Object.values(stepLabels), ...Object.values(categories), rupees(123456789)]) plain(label);
  assert.equal(rupees(100), "₹1");
});
