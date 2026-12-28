// covers: AD-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { advanceRequest, purchaseRequests, recordProposal, requestDepartments, requestPurchase } from "../lib/procurement";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});

after(async () => {
  const ids = (await owner.query("SELECT id FROM procurement_request WHERE institution_id=$1 AND item LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, ids]);
  await owner.query("UPDATE procurement_request SET chosen_proposal=NULL,state='declined' WHERE institution_id=$1 AND id=ANY($2) AND chosen_proposal IS NOT NULL", [i, ids]);
  await owner.query("DELETE FROM procurement_proposal WHERE institution_id=$1 AND request_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM procurement_request WHERE institution_id=$1 AND id=ANY($2)", [i, ids]);
  await Promise.all([db.end(), owner.end()]);
});

test("a teacher requests goods, the office compares proposals and only the principal authorizes one", async () => {
  const faculty = as.get("faculty")!, hod = as.get("hod")!, admin = as.get("admin")!, principal = as.get("principal")!;
  assert.deepEqual((await requestDepartments(faculty)).map(d => d.id), [fixtures.department]);
  const ask = { department: fixtures.department, item: `Oscilloscope probes ${tag}`, quantity: 10, purpose: "Power electronics lab.", needed_by: date(30) };
  for (const alias of ["student", "admin", "principal", "tenant", "outsider"]) await rejects(() => requestPurchase(as.get(alias)!, ask), /unavailable|out of date|can do this/);
  await rejects(() => requestPurchase(faculty, { ...ask, department: fixtures.otherDepartment }), /unavailable|out of date|can do this/);
  await rejects(() => requestPurchase(hod, { ...ask, department: fixtures.otherDepartment }), /unavailable|out of date|can do this/);
  await rejects(() => requestPurchase(faculty, { ...ask, needed_by: date(-1) }), /not passed/);
  await rejects(() => requestPurchase(faculty, { ...ask, quantity: 0 }));
  const request = await requestPurchase(faculty, ask);
  const other = await requestPurchase(faculty, { ...ask, item: `Spare fuses ${tag}` });

  assert.ok((await purchaseRequests(hod)).some(r => r.id === request), "the department head sees the department's requests");
  for (const alias of ["replacement", "student", "tenant", "principal"]) assert.ok(!(await purchaseRequests(as.get(alias)!)).some(r => r.id === request), alias);

  const quote = { request, vendor: "Fictional Instruments", amount: "18500.00", delivery_days: 14 };
  for (const alias of ["faculty", "hod", "principal", "tenant"]) await rejects(() => recordProposal(as.get(alias)!, quote), /unavailable|out of date|can do this/);
  await rejects(() => recordProposal(admin, { ...quote, amount: "-5" }));
  await rejects(() => recordProposal(admin, { ...quote, amount: "10.555" }));
  await recordProposal(admin, quote);
  await rejects(() => advanceRequest(admin, { operation: "submit", request, recommendation: "Cheapest" }), /at least 2/);
  const cheaper = await recordProposal(admin, { ...quote, vendor: "Fictional Labs Supply", amount: "16999.50", delivery_days: 21, note: "Slower delivery" });
  for (const alias of ["faculty", "hod", "principal"]) await rejects(() => advanceRequest(as.get(alias)!, { operation: "submit", request, recommendation: "Go" }), /unavailable|out of date|can do this/);
  await rejects(() => advanceRequest(principal, { operation: "authorize", request, proposal: cheaper, reason: "Early" }), /moved on/);
  await advanceRequest(admin, { operation: "submit", request, recommendation: "Lower price; delivery is still before the lab starts." });
  await rejects(() => recordProposal(admin, { ...quote, vendor: "Late quote" }), /only while the request is open/);

  const seen = (await purchaseRequests(principal)).find(r => r.id === request)!;
  assert.equal(seen.state, "submitted");
  assert.deepEqual(seen.proposals.map(p => [p.vendor, p.amount, p.lowest]), [["Fictional Labs Supply", "16999.50", true], ["Fictional Instruments", "18500.00", false]]);

  const foreign = (await owner.query("SELECT id FROM procurement_proposal WHERE institution_id=$1 AND request_id<>$2 LIMIT 1", [i, request])).rows[0]?.id ?? randomUUID();
  for (const alias of ["admin", "faculty", "hod", "tenant"]) await rejects(() => advanceRequest(as.get(alias)!, { operation: "authorize", request, proposal: cheaper, reason: "Yes" }), /unavailable|out of date|can do this/);
  await rejects(() => advanceRequest(principal, { operation: "authorize", request, proposal: foreign, reason: "Yes" }), /this request's proposals/);
  await rejects(() => advanceRequest(principal, { operation: "authorize", request, proposal: cheaper, reason: "" }));
  await advanceRequest(principal, { operation: "authorize", request, proposal: cheaper, reason: "Lower price meets the lab date." });
  await rejects(() => advanceRequest(principal, { operation: "decline", request, reason: "Changed mind" }), /moved on/);
  await rejects(() => advanceRequest(faculty, { operation: "withdraw", request }), /moved on/);

  const done = (await purchaseRequests(faculty)).find(r => r.id === request)!;
  assert.equal(done.state, "authorized");
  assert.equal(done.decided_by, "Leela Varma");
  assert.deepEqual(done.proposals.filter(p => p.chosen).map(p => p.vendor), ["Fictional Labs Supply"]);
  const { rows } = await owner.query("SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY occurred_at", [i, request]);
  assert.deepEqual(rows.map(r => r.action), ["procurement_request.created", "procurement_request.proposal_recorded", "procurement_request.proposal_recorded",
    "procurement_request.submitted", "procurement_request.authorized"]);
  assert.equal(rows[4].subject_id, faculty.account);

  await rejects(() => advanceRequest(as.get("replacement")!, { operation: "withdraw", request: other }), /unavailable|out of date|can do this/);
  await rejects(() => advanceRequest(hod, { operation: "withdraw", request: other }), /unavailable|out of date|can do this/);
  await advanceRequest(faculty, { operation: "withdraw", request: other });
  assert.ok(!(await purchaseRequests(principal)).some(r => r.id === other), "withdrawn requests never reach the principal");
});
