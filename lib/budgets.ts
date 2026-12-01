import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { localeNumberFormat } from "./locale-format";

// LE-006: budgets and expenditure inside NEXUS (fictional figures; no accounting system, bank or payment is connected).
// The office drafts one budget per financial year with heads in whole paise; the principal approves the revision they read
// or returns it with a reason. On an approved budget the office charges principal-authorized purchase requests (AD-015) to
// a head and records expenditure entries with a reference. Reports cover approved budgets only: the principal and the
// office see every head, a department head only their departments' heads. Every figure lists the records it adds up.
const unavailable = () => new WorkflowError("This budget is unavailable.");
export const MAX_HEADS = 30;
const today = "(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date";

/** Rupees typed as digits with up to two decimals, to whole paise without floating point. */
export function toPaise(text: string) {
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ""));
  if (!match) throw new WorkflowError("Enter an amount in rupees, like 125000 or 125000.50.");
  const paise = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  if (paise < 1n || paise > 100000000000000n) throw new WorkflowError("Enter an amount above zero and up to one lakh crore rupees.");
  return paise;
}
const grouping = localeNumberFormat();
/** ₹ with the college's digit grouping (Indian by default), from whole paise (string or bigint), exact. */
export function rupees(paise: bigint | string) {
  const value = BigInt(paise), sign = value < 0n ? "−" : "", abs = value < 0n ? -value : value;
  return `${sign}₹${grouping.format(abs / 100n)}.${String(abs % 100n).padStart(2, "0")}`;
}
/** Financial year "2026-27" runs from 1 April 2026 to 31 March 2027. */
export function yearRange(year: string) {
  const start = Number(year.slice(0, 4));
  return { start: `${start}-04-01`, end: `${start + 1}-03-31` };
}
const financialYear = z.string().trim().regex(/^\d{4}-\d{2}$/, { message: "Write the financial year like 2026-27." })
  .refine(v => Number(v.slice(5)) === (Number(v.slice(0, 4)) + 1) % 100, { message: "Write the financial year like 2026-27." });

const headInput = z.object({ name: z.string().trim().min(1).max(120), department: z.uuid().optional(), amount: z.string().trim().min(1).max(20) });
const budgetFields = { title: z.string().trim().min(1).max(160),
  heads: z.array(headInput).min(1, { message: "Add at least one budget head with an amount." }).max(MAX_HEADS) };
const draftInput = z.object({ financial_year: financialYear, ...budgetFields });
const reviseInput = z.object({ budget: z.uuid(), revision: z.coerce.number().int().min(1), ...budgetFields });

async function lockMember(client: PoolClient, scope: Scope, role: string) {
  if (scope.role !== role || !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount) throw unavailable();
}
async function insertHeads(client: PoolClient, scope: Scope, budget: string, revision: number, heads: z.infer<typeof headInput>[]) {
  const names = new Set<string>();
  for (const [index, head] of heads.entries()) {
    const key = `${head.name.toLowerCase()}|${head.department ?? ""}`;
    if (names.has(key)) throw new WorkflowError("Give each budget head a different name.");
    names.add(key);
    const paise = toPaise(head.amount);
    const { rowCount } = await client.query(`INSERT INTO budget_head (institution_id,budget_id,revision,position,name,department_id,allocated_paise)
      SELECT $1,$2,$3,$4,$5,$6,$7 WHERE $6::uuid IS NULL OR EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=$6)`,
    [scope.institution, budget, revision, index + 1, head.name, head.department ?? null, paise.toString()]);
    if (!rowCount) throw new WorkflowError("Choose a department of this college.");
  }
}

/** The office drafts the budget for a financial year and sends it to the principal. One budget per year. */
export function draftBudget(scope: Scope, raw: unknown) {
  const input = draftInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    let id: string;
    try {
      ({ rows: [{ id }] } = await client.query<{ id: string }>(`INSERT INTO budget (institution_id,financial_year,title,drafted_by,submitted_by)
        VALUES ($1,$2,$3,$4,$4) RETURNING id`, [scope.institution, input.financial_year, input.title, scope.account]));
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("A budget for that financial year already exists; revise it instead.");
      throw error;
    }
    await insertHeads(client, scope, id, 1, input.heads);
    await audit(client, scope, id, "budget.submitted", 1);
    return id;
  });
}

/** The office revises a budget that waits or was returned; it goes back to the principal as a new revision. */
export function reviseBudget(scope: Scope, raw: unknown) {
  const input = reviseInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    const { rows: [budget] } = await client.query<{ state: string; revision: number }>("SELECT state,revision FROM budget WHERE institution_id=$1 AND id=$2 FOR UPDATE",
      [scope.institution, input.budget]);
    if (!budget) throw unavailable();
    if (budget.state === "approved") throw new WorkflowError("An approved budget cannot be changed.");
    if (budget.revision !== input.revision) throw new WorkflowError("This budget changed since you opened it. Refresh to see the current version.");
    const next = budget.revision + 1;
    await client.query(`UPDATE budget SET title=$3,revision=$4,state='submitted',submitted_by=$5,submitted_at=clock_timestamp(),decided_by=NULL,decided_at=NULL,decision_reason=NULL
      WHERE institution_id=$1 AND id=$2`, [scope.institution, input.budget, input.title, next, scope.account]);
    await insertHeads(client, scope, input.budget, next, input.heads);
    await audit(client, scope, input.budget, "budget.revised", next);
    return next;
  });
}

const decideInput = z.object({ budget: z.uuid(), revision: z.coerce.number().int().min(1), decision: z.enum(["approve", "return"]),
  reason: z.string().trim().max(500).optional().transform(v => v || undefined) })
  .refine(v => v.decision === "approve" || v.reason, { message: "Give a reason for returning the budget." });
/** The principal approves or returns the revision they read; once approved it is reported and can take spending. */
export function decideBudget(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "principal");
    const { rows: [budget] } = await client.query<{ state: string; revision: number }>("SELECT state,revision FROM budget WHERE institution_id=$1 AND id=$2 FOR UPDATE",
      [scope.institution, input.budget]);
    if (!budget) throw unavailable();
    if (budget.state !== "submitted") throw new WorkflowError("This budget is not awaiting your decision.");
    if (budget.revision !== input.revision) throw new WorkflowError("This budget changed since you opened it. Refresh to see the current version.");
    await client.query("UPDATE budget SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.budget, input.decision === "approve" ? "approved" : "returned", scope.account, input.reason ?? null]);
    await audit(client, scope, input.budget, `budget.${input.decision === "approve" ? "approved" : "returned"}`, budget.revision);
  });
}

/** A head of an approved budget, locked for a write, with its department and financial year. */
async function approvedHead(client: PoolClient, scope: Scope, head: string) {
  const { rows: [row] } = await client.query<{ budget_id: string; department_id: string | null; financial_year: string }>(`SELECT h.budget_id,h.department_id,b.financial_year
    FROM budget_head h JOIN budget b ON (b.institution_id,b.id,b.revision)=(h.institution_id,h.budget_id,h.revision)
    WHERE h.institution_id=$1 AND h.id=$2 AND b.state='approved' FOR SHARE OF b`, [scope.institution, head]);
  if (!row) throw new WorkflowError("Choose a head of an approved budget.");
  return row;
}

/** Principal-authorized purchase requests not yet charged to a budget head, for the office. */
export async function chargeableRequests(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; item: string; department_id: string; department: string; vendor: string; authorized_paise: string; authorized_on: string }>(
    `SELECT r.id,r.item,r.department_id,d.name AS department,p.vendor,(p.amount*100)::bigint::text AS authorized_paise,
       to_char((r.decided_at AT TIME ZONE i.timezone)::date,'YYYY-MM-DD') AS authorized_on
     FROM procurement_request r JOIN institution i ON i.id=r.institution_id JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id)
     JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
     WHERE r.institution_id=$1 AND r.state='authorized'
       AND NOT EXISTS (SELECT 1 FROM budget_commitment c WHERE (c.institution_id,c.request_id)=(r.institution_id,r.id))
       AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
     ORDER BY r.decided_at DESC LIMIT 100`, [scope.institution, scope.account])).rows;
}

const chargeInput = z.object({ request: z.uuid(), head: z.uuid() });
/** The office charges an authorized purchase request to a head of the approved budget for the year it was authorized in. */
export function chargeRequest(scope: Scope, raw: unknown) {
  const input = chargeInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    const head = await approvedHead(client, scope, input.head);
    const { rows: [request] } = await client.query<{ department_id: string; authorized_on: string }>(`SELECT r.department_id,
        to_char((r.decided_at AT TIME ZONE i.timezone)::date,'YYYY-MM-DD') AS authorized_on
      FROM procurement_request r JOIN institution i ON i.id=r.institution_id WHERE r.institution_id=$1 AND r.id=$2 AND r.state='authorized' FOR SHARE OF r`,
    [scope.institution, input.request]);
    if (!request) throw new WorkflowError("Only a purchase request the principal authorized can be charged.");
    if (head.department_id && head.department_id !== request.department_id) throw new WorkflowError("Charge the request to a head of its own department or a college-wide head.");
    const range = yearRange(head.financial_year);
    if (request.authorized_on < range.start || request.authorized_on > range.end) throw new WorkflowError("The request was authorized outside this budget's financial year.");
    try {
      await client.query("INSERT INTO budget_commitment (institution_id,request_id,budget_id,head_id,linked_by) VALUES ($1,$2,$3,$4,$5)",
        [scope.institution, input.request, head.budget_id, input.head, scope.account]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This request is already charged to a budget head.");
      throw error;
    }
    await audit(client, scope, input.head, "budget.request_charged");
  });
}

const spendInput = z.object({ head: z.uuid(), amount: z.string().trim().min(1).max(20), spent_on: z.iso.date(),
  reference: z.string().trim().min(1).max(80), description: z.string().trim().min(1).max(300), request: z.uuid().optional() });
/** The office records spending against a head of an approved budget, dated within its year and not in the future. */
export function recordExpenditure(scope: Scope, raw: unknown) {
  const input = spendInput.parse(raw);
  const paise = toPaise(input.amount);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    const head = await approvedHead(client, scope, input.head);
    const range = yearRange(head.financial_year);
    const { rows: [{ now }] } = await client.query<{ now: string }>(`SELECT to_char(${today},'YYYY-MM-DD') AS now`, [scope.institution]);
    if (input.spent_on < range.start || input.spent_on > range.end) throw new WorkflowError("Date the spending within this budget's financial year.");
    if (input.spent_on > now) throw new WorkflowError("Spending cannot be dated in the future.");
    if (input.request) {
      // Serialise spending against one purchase so two entries cannot together pass the authorized amount.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`budget-commitment:${input.request}`]);
      const { rows: [commitment] } = await client.query<{ authorized: string; spent: string }>(`SELECT (p.amount*100)::bigint::text AS authorized,
          coalesce((SELECT sum(x.amount_paise) FROM budget_expenditure x WHERE x.institution_id=c.institution_id AND x.request_id=c.request_id AND x.voided_at IS NULL),0)::text AS spent
        FROM budget_commitment c JOIN procurement_request r ON (r.institution_id,r.id)=(c.institution_id,c.request_id)
        JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
        WHERE c.institution_id=$1 AND c.request_id=$2 AND c.head_id=$3`, [scope.institution, input.request, input.head]);
      if (!commitment) throw new WorkflowError("That purchase request is not charged to this head.");
      if (BigInt(commitment.spent) + paise > BigInt(commitment.authorized)) throw new WorkflowError("This would spend more than the principal authorized for that purchase.");
    }
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO budget_expenditure (institution_id,budget_id,head_id,amount_paise,spent_on,reference,description,request_id,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [scope.institution, head.budget_id, input.head, paise.toString(), input.spent_on, input.reference, input.description, input.request ?? null, scope.account]);
    await audit(client, scope, row.id, "budget.expenditure_recorded");
    return row.id;
  });
}

const voidInput = z.object({ entry: z.uuid(), reason: z.preprocess(v => v ?? "", z.string().trim().min(1, { message: "Give a reason for voiding the entry." }).max(300)) });
/** The office voids a wrong entry with a reason; it stays listed but no longer counts. */
export function voidExpenditure(scope: Scope, raw: unknown) {
  const input = voidInput.parse(raw);
  return transaction(async client => {
    await lockMember(client, scope, "admin");
    const { rowCount } = await client.query(`UPDATE budget_expenditure SET voided_by=$3,voided_at=clock_timestamp(),void_reason=$4
      WHERE institution_id=$1 AND id=$2 AND voided_at IS NULL`, [scope.institution, input.entry, scope.account, input.reason]);
    if (!rowCount) throw new WorkflowError("This entry is already voided or unavailable.");
    await audit(client, scope, input.entry, "budget.expenditure_voided");
  });
}

export type Commitment = { request: string; item: string; department: string; vendor: string; authorized_by: string; authorized_on: string;
  authorized_paise: string; spent_paise: string; outstanding_paise: string };
export type Expenditure = { id: string; spent_on: string; reference: string; description: string; amount_paise: string; request_item: string | null;
  recorded_by: string; voided: boolean; void_reason: string | null };
export type Head = { id: string; name: string; department: string | null; allocated_paise: string; committed_paise: string; spent_paise: string;
  remaining_paise: string; over: boolean; commitments: Commitment[]; expenditures: Expenditure[] };
export type Budget = { id: string; financial_year: string; title: string; state: "submitted" | "approved" | "returned"; revision: number; drafted_by: string;
  decided_by: string | null; decision_reason: string | null; heads: Head[]; totals: { allocated: string; committed: string; spent: string; remaining: string } };

/**
 * Principal and office: every budget (drafts included, to decide on them), with every head. HOD: approved budgets only, and
 * only heads of their departments. Spending figures are computed for approved budgets from the listed records.
 */
export async function budgets(scope: Scope): Promise<Budget[]> {
  if (!["principal", "admin", "hod"].includes(scope.role)) return [];
  const params = [scope.institution, scope.account, scope.role];
  const member = "EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)";
  const headVisible = `($3 IN ('principal','admin') OR h.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL))`;
  const [budgetRows, headRows, commitmentRows, spendRows] = await Promise.all([
    db.query<Omit<Budget, "heads" | "totals">>(`SELECT b.id,b.financial_year,b.title,b.state,b.revision,du.name AS drafted_by,xu.name AS decided_by,b.decision_reason
      FROM budget b JOIN "user" du ON du.id=b.drafted_by LEFT JOIN "user" xu ON xu.id=b.decided_by
      WHERE b.institution_id=$1 AND ${member} AND ($3 IN ('principal','admin') OR b.state='approved')
      ORDER BY (b.state='submitted') DESC,b.financial_year DESC LIMIT 20`, params),
    db.query<{ id: string; budget_id: string; name: string; department: string | null; allocated_paise: string }>(`SELECT h.id,h.budget_id,h.name,d.name AS department,h.allocated_paise::text
      FROM budget_head h JOIN budget b ON (b.institution_id,b.id,b.revision)=(h.institution_id,h.budget_id,h.revision)
      LEFT JOIN department d ON (d.institution_id,d.id)=(h.institution_id,h.department_id)
      WHERE h.institution_id=$1 AND ${member} AND ${headVisible} AND ($3 IN ('principal','admin') OR b.state='approved') ORDER BY h.position`, params),
    db.query<Commitment & { head_id: string }>(`SELECT c.head_id,r.id AS request,r.item,d.name AS department,p.vendor,xu.name AS authorized_by,
        to_char((r.decided_at AT TIME ZONE i.timezone)::date,'YYYY-MM-DD') AS authorized_on,(p.amount*100)::bigint::text AS authorized_paise,
        coalesce((SELECT sum(x.amount_paise) FROM budget_expenditure x WHERE x.institution_id=c.institution_id AND x.request_id=c.request_id AND x.voided_at IS NULL),0)::text AS spent_paise
      FROM budget_commitment c JOIN budget_head h ON (h.institution_id,h.id)=(c.institution_id,c.head_id) JOIN institution i ON i.id=c.institution_id
      JOIN budget b ON (b.institution_id,b.id)=(h.institution_id,h.budget_id) AND b.state='approved'
      JOIN procurement_request r ON (r.institution_id,r.id)=(c.institution_id,c.request_id) AND r.state='authorized'
      JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
      JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id) JOIN "user" xu ON xu.id=r.decided_by
      WHERE c.institution_id=$1 AND ${member} AND ${headVisible} ORDER BY r.decided_at,r.id`, params),
    db.query<Expenditure & { head_id: string }>(`SELECT x.head_id,x.id,to_char(x.spent_on,'YYYY-MM-DD') AS spent_on,x.reference,x.description,x.amount_paise::text,
        r.item AS request_item,ru.name AS recorded_by,x.voided_at IS NOT NULL AS voided,x.void_reason
      FROM budget_expenditure x JOIN budget_head h ON (h.institution_id,h.id)=(x.institution_id,x.head_id)
      JOIN budget b ON (b.institution_id,b.id)=(h.institution_id,h.budget_id) AND b.state='approved'
      LEFT JOIN procurement_request r ON (r.institution_id,r.id)=(x.institution_id,x.request_id) JOIN "user" ru ON ru.id=x.recorded_by
      WHERE x.institution_id=$1 AND ${member} AND ${headVisible} ORDER BY x.spent_on,x.recorded_at,x.id`, params),
  ]);
  const result: Budget[] = [];
  for (const row of budgetRows.rows) {
    const heads: Head[] = headRows.rows.filter(h => h.budget_id === row.id).map(h => {
      const commitments: Commitment[] = commitmentRows.rows.filter(c => c.head_id === h.id).map(c => {
        const outstanding = BigInt(c.authorized_paise) - BigInt(c.spent_paise);
        return { request: c.request, item: c.item, department: c.department, vendor: c.vendor, authorized_by: c.authorized_by, authorized_on: c.authorized_on,
          authorized_paise: c.authorized_paise, spent_paise: c.spent_paise, outstanding_paise: (outstanding > 0n ? outstanding : 0n).toString() };
      });
      const expenditures: Expenditure[] = spendRows.rows.filter(x => x.head_id === h.id);
      const committed = commitments.reduce((sum, c) => sum + BigInt(c.outstanding_paise), 0n);
      const spent = expenditures.filter(x => !x.voided).reduce((sum, x) => sum + BigInt(x.amount_paise), 0n);
      const remaining = BigInt(h.allocated_paise) - committed - spent;
      return { id: h.id, name: h.name, department: h.department, allocated_paise: h.allocated_paise, committed_paise: committed.toString(), spent_paise: spent.toString(),
        remaining_paise: remaining.toString(), over: remaining < 0n, commitments, expenditures };
    });
    // A department head sees a budget only through their own departments' heads.
    if (scope.role === "hod" && !heads.length) continue;
    const total = (key: "allocated_paise" | "committed_paise" | "spent_paise" | "remaining_paise") => heads.reduce((sum, h) => sum + BigInt(h[key]), 0n).toString();
    result.push({ ...row, heads, totals: { allocated: total("allocated_paise"), committed: total("committed_paise"), spent: total("spent_paise"), remaining: total("remaining_paise") } });
  }
  return result;
}

/** Departments the office may give a budget head. */
export async function budgetDepartments(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL) ORDER BY d.name`,
  [scope.institution, scope.account])).rows;
}
