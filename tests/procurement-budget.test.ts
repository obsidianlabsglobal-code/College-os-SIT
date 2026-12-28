// covers: AD-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { budgets, chargeRequest, decideBudget, draftBudget, recordExpenditure } from "../lib/budgets";
import { advanceRequest, purchaseRequests, recordProposal, requestPurchase } from "../lib/procurement";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const year = () => { const [y, m] = date(0).split("-").map(Number); const start = m >= 4 ? y : y - 1; return `${start}-${String((start + 1) % 100).padStart(2, "0")}`; };
const mine = "SELECT id FROM budget WHERE institution_id=$1 AND title LIKE 'Budget check %'";
const cleanup = async () => {
  const requests = (await owner.query("SELECT id FROM procurement_request WHERE institution_id=$1 AND item LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query(`DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND (entity_id=ANY($2)
    OR entity_id IN (${mine}) OR entity_id IN (SELECT id FROM budget_head WHERE budget_id IN (${mine})) OR entity_id IN (SELECT id FROM budget_expenditure WHERE budget_id IN (${mine}))))`, [i, requests]);
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${mine}) OR entity_id IN (SELECT id FROM budget_head WHERE budget_id IN (${mine}))
    OR entity_id IN (SELECT id FROM budget_expenditure WHERE budget_id IN (${mine})) OR entity_id=ANY($2))`, [i, requests]);
  await owner.query(`DELETE FROM budget_expenditure WHERE institution_id=$1 AND budget_id IN (${mine})`, [i]);
  await owner.query(`DELETE FROM budget_commitment WHERE institution_id=$1 AND (budget_id IN (${mine}) OR request_id=ANY($2))`, [i, requests]);
  await owner.query(`DELETE FROM budget_head WHERE institution_id=$1 AND budget_id IN (${mine})`, [i]);
  await owner.query("DELETE FROM budget WHERE institution_id=$1 AND title LIKE 'Budget check %'", [i]);
  await owner.query("UPDATE procurement_request SET chosen_proposal=NULL,state='declined' WHERE institution_id=$1 AND id=ANY($2) AND chosen_proposal IS NOT NULL", [i, requests]);
  await owner.query("DELETE FROM procurement_proposal WHERE institution_id=$1 AND request_id=ANY($2)", [i, requests]);
  await owner.query("DELETE FROM procurement_request WHERE institution_id=$1 AND id=ANY($2)", [i, requests]);
};

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM budget WHERE institution_id=$1 AND financial_year=$2", [i, year()])).rows[0].n, 0,
    "another test left a budget for this financial year");
});
after(async () => { await cleanup(); await owner.end(); await db.end(); });

/** A request from the department head, with the given quotes, sent to the principal. Returns the request and its proposals by amount. */
async function submitted(item: string, ...amounts: string[]) {
  const request = await requestPurchase(as.get("hod")!, { department: fixtures.department, item: `${item} ${tag}`, quantity: 1, purpose: "Lab work.", needed_by: date(30) });
  const proposals: Record<string, string> = {};
  for (const [n, amount] of amounts.entries()) proposals[amount] = await recordProposal(as.get("admin")!, { request, vendor: `Fictional vendor ${n + 1}`, amount, delivery_days: 7 });
  await advanceRequest(as.get("admin")!, { operation: "submit", request, recommendation: "Compared." });
  return { request, proposals };
}
const seen = async (alias: string, request: string) => (await purchaseRequests(as.get(alias)!)).find(r => r.id === request);
const recorded = async (request: string) => (await owner.query("SELECT budget_check,budget_available_paise::text FROM procurement_request WHERE institution_id=$1 AND id=$2", [i, request])).rows[0];
async function approve(heads: { name: string; department?: string; amount: string }[]) {
  const id = await draftBudget(as.get("admin")!, { financial_year: year(), title: `Budget check ${tag}`, heads });
  await decideBudget(as.get("principal")!, { budget: id, revision: 1, decision: "approve" });
  return id;
}

test("the principal sees the remaining head balance and cannot authorize a proposal above it", async () => {
  const principal = as.get("principal")!, admin = as.get("admin")!;
  try {
    // No approved budget for the year: the principal is told, and the authorization is recorded as outside a budget.
    const none = await submitted("Bench supplies", "1000", "1200");
    assert.deepEqual((await seen("principal", none.request))!.balance, { approved: false, head: null, available_paise: null });
    await advanceRequest(principal, { operation: "authorize", request: none.request, proposal: none.proposals["1000"], reason: "Small purchase." });
    assert.deepEqual(await recorded(none.request), { budget_check: "no_budget", budget_available_paise: null });
    assert.equal((await seen("hod", none.request))!.budget_check, "no_budget");

    // An approved budget with no head for this department: nothing can be authorized.
    await approve([{ name: "Workshop tools", department: fixtures.otherDepartment, amount: "100000" }]);
    const uncovered = await submitted("Multimeters", "5000", "6000");
    assert.deepEqual((await seen("principal", uncovered.request))!.balance, { approved: true, head: null, available_paise: null });
    await rejects(() => advanceRequest(principal, { operation: "authorize", request: uncovered.request, proposal: uncovered.proposals["5000"], reason: "Go" }), /No head/);
    await cleanup();

    // The department's head of ₹50,000 and a college-wide head of ₹15,000: the larger balance is the one a purchase can be charged to.
    await approve([{ name: "Laboratory consumables", department: fixtures.department, amount: "50000" }, { name: "General stores", amount: "15000" },
      { name: "Workshop tools", department: fixtures.otherDepartment, amount: "900000" }]);
    const first = await submitted("Oscilloscope", "30000", "60000");
    const view = (await seen("principal", first.request))!;
    assert.deepEqual(view.balance, { approved: true, head: "Laboratory consumables", available_paise: "5000000" });
    assert.equal((await seen("admin", first.request))!.balance?.available_paise, "5000000", "the office sees the same balance");
    for (const alias of ["hod", "faculty"]) assert.equal((await seen(alias, first.request))?.balance, undefined, `${alias} does not see the balance`);

    await rejects(() => advanceRequest(principal, { operation: "authorize", request: first.request, proposal: first.proposals["60000"], reason: "Faster" }), /more than the remaining budget balance \(₹50,000\.00\)/);
    assert.equal((await seen("principal", first.request))!.state, "submitted", "a refused authorization changes nothing");
    await advanceRequest(principal, { operation: "authorize", request: first.request, proposal: first.proposals["30000"], reason: "Within budget." });
    assert.deepEqual(await recorded(first.request), { budget_check: "within", budget_available_paise: "5000000" });

    // An authorized purchase not yet charged still counts against the balance; charging it keeps it counted.
    const second = await submitted("Probe kit", "25000", "20000");
    assert.equal((await seen("principal", second.request))!.balance?.available_paise, "2000000");
    const [head] = (await budgets(admin)).flatMap(b => b.heads).filter(h => h.name === "Laboratory consumables");
    await chargeRequest(admin, { request: first.request, head: head.id });
    assert.equal((await seen("principal", second.request))!.balance?.available_paise, "2000000");
    await rejects(() => advanceRequest(principal, { operation: "authorize", request: second.request, proposal: second.proposals["25000"], reason: "Go" }), /remaining budget balance \(₹20,000\.00\)/);

    // Spending recorded against the head lowers the balance further.
    await recordExpenditure(admin, { head: head.id, amount: "1", spent_on: date(0), reference: `BC-${tag}`, description: "Fuse" });
    assert.equal((await seen("principal", second.request))!.balance?.available_paise, "1999900");
    await rejects(() => advanceRequest(principal, { operation: "authorize", request: second.request, proposal: second.proposals["20000"], reason: "Go" }), /₹19,999\.00/);
    await advanceRequest(principal, { operation: "decline", request: second.request, reason: "Over the remaining budget." });

    // A proposal exactly at the balance is authorized.
    const third = await submitted("Soldering station", "19999", "21000");
    await advanceRequest(principal, { operation: "authorize", request: third.request, proposal: third.proposals["19999"], reason: "Exactly fits." });
    assert.deepEqual(await recorded(third.request), { budget_check: "within", budget_available_paise: "1999900" });

    // Other colleges and roles still cannot authorize.
    const fourth = await submitted("Breadboards", "10", "20");
    for (const alias of ["admin", "hod", "faculty", "tenant"]) await rejects(() => advanceRequest(as.get(alias)!, { operation: "authorize", request: fourth.request, proposal: fourth.proposals["10"], reason: "Yes" }), /unavailable|out of date|can do this/);
    assert.equal((await seen("tenant", fourth.request)), undefined);
  } finally {
    await cleanup();
  }
});
