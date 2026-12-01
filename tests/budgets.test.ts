// covers: LE-006
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { budgets, chargeableRequests, chargeRequest, decideBudget, draftBudget, recordExpenditure, reviseBudget, rupees, toPaise, voidExpenditure, yearRange } from "../lib/budgets";
import { advanceRequest, recordProposal, requestPurchase } from "../lib/procurement";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
/** The financial year (April to March) that today falls in, in the college's time zone, and the next one. */
const year = (offset = 0) => { const [y, m] = date(0).split("-").map(Number); const start = (m >= 4 ? y : y - 1) + offset; return `${start}-${String((start + 1) % 100).padStart(2, "0")}`; };
const mine = "SELECT id FROM budget WHERE institution_id=$1 AND title LIKE 'Test budget %'";
const cleanup = async () => {
  const requests = (await owner.query("SELECT id FROM procurement_request WHERE institution_id=$1 AND item LIKE 'Test budget item %'", [i])).rows.map(r => r.id);
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${mine}) OR entity_id IN (SELECT id FROM budget_head WHERE budget_id IN (${mine}))
    OR entity_id IN (SELECT id FROM budget_expenditure WHERE budget_id IN (${mine})) OR entity_id=ANY($2))`, [i, requests]);
  await owner.query(`DELETE FROM budget_expenditure WHERE institution_id=$1 AND budget_id IN (${mine})`, [i]);
  await owner.query(`DELETE FROM budget_commitment WHERE institution_id=$1 AND (budget_id IN (${mine}) OR request_id=ANY($2))`, [i, requests]);
  await owner.query(`DELETE FROM budget_head WHERE institution_id=$1 AND budget_id IN (${mine})`, [i]);
  await owner.query("DELETE FROM budget WHERE institution_id=$1 AND title LIKE 'Test budget %'", [i]);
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
  await cleanup();
  // This file owns the current and next financial years' budgets for the fictional college while it runs.
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM budget WHERE institution_id=$1 AND financial_year=ANY($2)", [i, [year(), year(1)]])).rows[0].n, 0,
    "another test left a budget for this financial year");
});
after(async () => { await cleanup(); await owner.end(); await db.end(); });

test("amounts are whole paise and shown in rupees with Indian grouping", () => {
  assert.equal(toPaise("1,25,000.5"), 12500050n);
  assert.equal(toPaise("40000"), 4000000n);
  for (const bad of ["12.345", "-5", "0", "1e5", "abc"]) assert.throws(() => toPaise(bad), WorkflowError);
  assert.equal(rupees("50000050"), "₹5,00,000.50");
  assert.equal(rupees(-123456n), "−₹1,234.56");
  assert.deepEqual(yearRange("2026-27"), { start: "2026-04-01", end: "2027-03-31" });
});

test("the office drafts a budget, the principal approves the revision they read, and only approved budgets are reported", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!, faculty = as.get("faculty")!;
  const heads = [
    { name: "Laboratory consumables", department: fixtures.department, amount: "5,00,000.50" },
    { name: "Library books", amount: "200000" },
    { name: "Workshop tools", department: fixtures.otherDepartment, amount: "100000" },
  ];
  for (const alias of ["principal", "hod", "faculty", "student"]) await rejects(() => draftBudget(as.get(alias)!, { financial_year: year(), title: "Test budget x", heads }), /unavailable/);
  await rejects(() => draftBudget({ ...admin, institution: fixtures.otherInstitution }, { financial_year: year(), title: "Test budget x", heads }), /unavailable/);
  await rejects(() => draftBudget(admin, { financial_year: "2026-28", title: "Test budget x", heads }), /like 2026-27/);
  await rejects(() => draftBudget(admin, { financial_year: year(), title: "Test budget x", heads: [{ name: "Lab", amount: "12.345" }] }), /amount in rupees/);
  await rejects(() => draftBudget(admin, { financial_year: year(), title: "Test budget x", heads: [] }), /at least one budget head/);
  await rejects(() => draftBudget(admin, { financial_year: year(), title: "Test budget x", heads: [{ name: "Lab", amount: "1" }, { name: "lab", amount: "2" }] }), /different name/);
  assert.equal((await owner.query(`SELECT count(*)::int AS n FROM (${mine}) b`, [i])).rows[0].n, 0, "refused drafts leave nothing behind");

  const id = await draftBudget(admin, { financial_year: year(), title: "Test budget current", heads });
  await rejects(() => draftBudget(admin, { financial_year: year(), title: "Test budget again", heads }), /already exists/);
  const next = await draftBudget(admin, { financial_year: year(1), title: "Test budget next", heads: [{ name: "Library books", amount: "300000" }] });

  // While waiting: the principal and office see it; a department head and a teacher see no budget at all.
  assert.deepEqual((await budgets(principal)).filter(b => b.id === id).map(b => [b.state, b.revision, b.totals.allocated]), [["submitted", 1, "80000050"]]);
  assert.equal((await budgets(hod)).filter(b => [id, next].includes(b.id)).length, 0);
  assert.deepEqual(await budgets(faculty), []);
  assert.deepEqual(await budgets({ ...principal, institution: fixtures.otherInstitution }), []);

  assert.equal(await reviseBudget(admin, { budget: id, revision: 1, title: "Test budget current", heads: [{ ...heads[0], amount: "450000" }, heads[1], heads[2]] }), 2);
  await rejects(() => decideBudget(principal, { budget: id, revision: 1, decision: "approve" }), /changed since/);
  await rejects(() => decideBudget(admin, { budget: id, revision: 2, decision: "approve" }), /unavailable/);
  await rejects(() => decideBudget(principal, { budget: id, revision: 2, decision: "return" }), /reason/);
  await decideBudget(principal, { budget: id, revision: 2, decision: "return", reason: "Restore the laboratory amount" });
  const returnedHead = (await budgets(admin)).find(b => b.id === id)!.heads[0].id;
  await rejects(() => chargeRequest(admin, { request: randomUUID(), head: returnedHead }), /approved budget/);
  assert.equal(await reviseBudget(admin, { budget: id, revision: 2, title: "Test budget current", heads }), 3);
  await decideBudget(principal, { budget: id, revision: 3, decision: "approve" });
  await rejects(() => decideBudget(principal, { budget: id, revision: 3, decision: "approve" }), /not awaiting/);
  await rejects(() => reviseBudget(admin, { budget: id, revision: 3, title: "Test budget current", heads }), /approved budget cannot/);

  const approved = (await budgets(principal)).find(b => b.id === id)!;
  assert.deepEqual(approved.heads.map(h => [h.name, h.allocated_paise, h.committed_paise, h.spent_paise, h.remaining_paise]), [
    ["Laboratory consumables", "50000050", "0", "0", "50000050"], ["Library books", "20000000", "0", "0", "20000000"], ["Workshop tools", "10000000", "0", "0", "10000000"]]);
  // The department head now sees this approved budget through their own department's head only; the waiting one stays hidden.
  assert.deepEqual((await budgets(hod)).filter(b => [id, next].includes(b.id)).map(b => [b.id, b.heads.map(h => h.name)]), [[id, ["Laboratory consumables"]]]);
  const { rows } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, id]);
  assert.deepEqual(rows.map(r => `${r.action}:${r.revision}`), ["budget.submitted:1", "budget.revised:2", "budget.returned:2", "budget.revised:3", "budget.approved:3"]);
});

test("authorized purchases are committed and recorded spending is charged to heads, each figure traced to its records", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!;
  const budget = (await budgets(admin)).find(b => b.title === "Test budget current")!;
  const [lab, library, workshop] = budget.heads;

  // A principal-authorized purchase (AD-015) for the HOD's department: ₹40,000 chosen of two proposals.
  const request = await requestPurchase(hod, { department: fixtures.department, item: `Test budget item oscilloscopes ${tag}`, quantity: 2, purpose: "Fictional lab upgrade", needed_by: date(30) });
  const cheap = await recordProposal(admin, { request, vendor: "Fictional Instruments", amount: "40000", delivery_days: 10 });
  await recordProposal(admin, { request, vendor: "Fictional Labs", amount: "45000.75", delivery_days: 5 });
  const open = await requestPurchase(hod, { department: fixtures.department, item: `Test budget item open ${tag}`, quantity: 1, purpose: "Not yet authorized", needed_by: date(30) });
  await rejects(() => chargeRequest(admin, { request, head: lab.id }), /principal authorized/);
  await advanceRequest(admin, { operation: "submit", request, recommendation: "Lowest price" });
  await advanceRequest(principal, { operation: "authorize", request, proposal: cheap, reason: "Within budget" });
  assert.ok((await chargeableRequests(admin)).some(r => r.id === request && r.authorized_paise === "4000000"));
  assert.deepEqual(await chargeableRequests(principal), []);

  for (const alias of ["principal", "hod"]) await rejects(() => chargeRequest(as.get(alias)!, { request, head: lab.id }), /unavailable/);
  await rejects(() => chargeRequest(admin, { request: open, head: lab.id }), /principal authorized/);
  await rejects(() => chargeRequest(admin, { request, head: workshop.id }), /own department/);
  await chargeRequest(admin, { request, head: lab.id });
  await rejects(() => chargeRequest(admin, { request, head: library.id }), /already charged/);
  assert.ok(!(await chargeableRequests(admin)).some(r => r.id === request));

  // Spending: dated within the year and not in the future; against a purchase only up to what was authorized.
  const spend = (head: string, amount: string, extra: Record<string, unknown> = {}) =>
    recordExpenditure(admin, { head, amount, spent_on: date(0), reference: `INV-${tag}`, description: "Fictional invoice", ...extra });
  await rejects(() => spend(lab.id, "100", { spent_on: date(1) }), /future/);
  await rejects(() => spend(lab.id, "100", { spent_on: yearRange(year(-1)).end }), /financial year/);
  await rejects(() => spend(lab.id, "40000.01", { request }), /more than the principal authorized/);
  await rejects(() => spend(library.id, "100", { request }), /not charged to this head/);
  await rejects(() => recordExpenditure(hod, { head: lab.id, amount: "100", spent_on: date(0), reference: "x", description: "x" }), /unavailable/);
  await spend(lab.id, "15000", { request });
  await spend(lab.id, "1234.56");
  const wrong = await spend(library.id, "50000");
  await rejects(() => voidExpenditure(admin, { entry: wrong }), /reason/);
  await rejects(() => voidExpenditure(principal, { entry: wrong, reason: "Not mine" }), /unavailable/);
  await voidExpenditure(admin, { entry: wrong, reason: "Entered under the wrong head" });
  await rejects(() => voidExpenditure(admin, { entry: wrong, reason: "Twice" }), /already voided/);

  // Allocated, still committed (authorized minus spent against it), spent (entries not voided) and remaining, per head.
  const report = (await budgets(principal)).find(b => b.id === budget.id)!;
  const head = (id: string) => report.heads.find(h => h.id === id)!;
  assert.deepEqual([head(lab.id).committed_paise, head(lab.id).spent_paise, head(lab.id).remaining_paise], ["2500000", "1623456", String(50000050 - 2500000 - 1623456)]);
  assert.deepEqual([head(library.id).spent_paise, head(library.id).remaining_paise], ["0", "20000000"]);
  assert.deepEqual(report.totals, { allocated: "80000050", committed: "2500000", spent: "1623456", remaining: String(80000050 - 2500000 - 1623456) });
  const [commitment] = head(lab.id).commitments;
  assert.deepEqual([commitment.vendor, commitment.authorized_by, commitment.authorized_paise, commitment.spent_paise, commitment.outstanding_paise],
    ["Fictional Instruments", "Leela Varma", "4000000", "1500000", "2500000"]);
  assert.deepEqual(head(lab.id).expenditures.map(x => [x.amount_paise, x.request_item, x.recorded_by, x.voided]),
    [["1500000", `Test budget item oscilloscopes ${tag}`, "Mira Bose", false], ["123456", null, "Mira Bose", false]]);
  assert.deepEqual(head(library.id).expenditures.map(x => [x.voided, x.void_reason]), [[true, "Entered under the wrong head"]]);
  // The department head reads the same figures for their department's head only; the office reads everything.
  const hodView = (await budgets(hod)).find(b => b.id === budget.id)!;
  assert.deepEqual(hodView.heads.map(h => [h.name, h.spent_paise, h.commitments.length, h.expenditures.length]), [["Laboratory consumables", "1623456", 1, 2]]);
  assert.deepEqual(hodView.totals.allocated, "50000050");
  assert.deepEqual((await budgets(admin)).find(b => b.id === budget.id)!.totals, report.totals);
  // Overspending is shown, not hidden.
  await spend(workshop.id, "100000.01");
  assert.equal((await budgets(principal)).find(b => b.id === budget.id)!.heads.find(h => h.id === workshop.id)!.over, true);
});
