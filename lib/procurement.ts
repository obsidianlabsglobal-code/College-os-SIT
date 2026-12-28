import type { PoolClient } from "pg";
import { z } from "zod";
import { rupees } from "./budgets";
import { recordDelegatedDecision, ruleFor } from "./approval-rules";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import type { invoiceStateLabels } from "./finance-invoices";
import { recordTransition, requireRole } from "./workflow-rules";
import { once } from "./send-once";
import { onlyFor, stale } from "./workflow-error";

// AD-015: a teacher or department head requests goods for a department; the office records vendor proposals, compares
// them and sends the request, with a recommendation, to the principal, who authorizes one proposal or declines with a
// reason. NEXUS records the request, the comparison and the human authorization. The office then records the purchase
// order it issued to the authorized vendor, the requester or the office records the goods' receipt, and payment is recorded
// on the finance invoice that bills the request (lib/finance-invoices.ts). NEXUS sends nothing to vendors and moves no money.
const unavailable = stale;
const today = `(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date`;
const active = (role: string) => `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='${role}' AND ended_at IS NULL FOR SHARE`;
/** Departments the actor may request for ($1 institution, $2 account): an HOD's own departments, or those a teacher currently teaches in. */
const ownDepartments = (role: "faculty" | "hod") => role === "hod"
  ? "SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL"
  : `SELECT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM membership f WHERE f.institution_id=$1 AND f.account_id=$2 AND f.role='faculty' AND f.ended_at IS NULL)`;
export const MIN_PROPOSALS = 2;

export type BudgetBalance = { approved: boolean; head: string | null; available_paise: string | null };
/**
 * The budget a purchase for a department ($2) would be charged to: heads of the approved budget for the financial year
 * containing today, the department's own or college-wide. Each head's remaining balance is worked out as lib/budgets.ts
 * does (allocated, less what is committed and not yet spent, less spending). The available amount is the largest head's
 * remaining balance less purchases already authorized for the department and not yet charged to a head.
 */
// shortcut: uncharged authorizations of other departments are not subtracted from college-wide heads; upgrade if office charging lags.
export async function departmentBalance(q: Pick<PoolClient, "query">, institution: string, department: string): Promise<BudgetBalance> {
  const { rows: [row] } = await q.query<BudgetBalance>(`WITH day AS (SELECT (clock_timestamp() AT TIME ZONE timezone)::date AS d FROM institution WHERE id=$1),
      fy AS (SELECT y::text || '-' || lpad(((y+1) % 100)::text,2,'0') AS year FROM (SELECT (extract(year FROM d) - (extract(month FROM d) < 4)::int)::int AS y FROM day) t),
      approved AS (SELECT b.id,b.revision FROM budget b, fy WHERE b.institution_id=$1 AND b.financial_year=fy.year AND b.state='approved'),
      heads AS (SELECT h.name,h.allocated_paise
          - coalesce((SELECT sum(greatest((p.amount*100)::bigint - coalesce((SELECT sum(x.amount_paise) FROM budget_expenditure x
                WHERE x.institution_id=c.institution_id AND x.request_id=c.request_id AND x.voided_at IS NULL),0),0))
              FROM budget_commitment c JOIN procurement_request r ON (r.institution_id,r.id)=(c.institution_id,c.request_id) AND r.state='authorized'
              JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
              WHERE c.institution_id=h.institution_id AND c.head_id=h.id),0)
          - coalesce((SELECT sum(x.amount_paise) FROM budget_expenditure x WHERE x.institution_id=h.institution_id AND x.head_id=h.id AND x.voided_at IS NULL),0) AS remaining
        FROM budget_head h JOIN approved a ON (a.id,a.revision)=(h.budget_id,h.revision)
        WHERE h.institution_id=$1 AND (h.department_id=$2 OR h.department_id IS NULL)),
      uncharged AS (SELECT coalesce(sum((p.amount*100)::bigint),0) AS paise FROM procurement_request r
        JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
        WHERE r.institution_id=$1 AND r.department_id=$2 AND r.state='authorized'
          AND NOT EXISTS (SELECT 1 FROM budget_commitment c WHERE (c.institution_id,c.request_id)=(r.institution_id,r.id)))
    SELECT EXISTS (SELECT 1 FROM approved) AS approved,
      (SELECT name FROM heads ORDER BY remaining DESC,name LIMIT 1) AS head,
      ((SELECT max(remaining) FROM heads) - (SELECT paise FROM uncharged))::text AS available_paise`, [institution, department]);
  return row;
}

const requestInput = z.object({ department: z.uuid(), item: z.string().trim().min(1).max(160), quantity: z.coerce.number().int().min(1).max(10000),
  purpose: z.string().trim().min(1).max(1000), needed_by: z.iso.date() });
export function requestPurchase(scope: Scope, raw: unknown, key?: string) {
  const input = requestInput.parse(raw);
  const role = scope.role;
  if (role !== "faculty" && role !== "hod") throw unavailable();
  return transaction(client => once(client, scope, "purchase-request", key, input, async () => {
    if (!(await client.query(active(role), [scope.institution, scope.account])).rowCount) throw unavailable();
    if (!(await client.query(`SELECT 1 FROM (${ownDepartments(role)}) d WHERE d.department_id=$3`, [scope.institution, scope.account, input.department])).rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO procurement_request (institution_id,department_id,requested_by,item,quantity,purpose,needed_by)
      SELECT $1,$3,$2,$4,$5,$6,$7 WHERE $7::date >= ${today} RETURNING id`,
    [scope.institution, scope.account, input.department, input.item, input.quantity, input.purpose, input.needed_by]);
    if (!row) throw new WorkflowError("Choose a date that has not passed.");
    await audit(client, scope, row.id, "procurement_request.created");
    return row.id;
  }));
}

const proposalInput = z.object({ request: z.uuid(), vendor: z.string().trim().min(1).max(160), amount: z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/).refine(v => Number(v) > 0),
  delivery_days: z.coerce.number().int().min(0).max(365), note: z.string().trim().max(500).optional().transform(v => v || null) });
/** The office records a vendor's proposal on an open request. */
export function recordProposal(scope: Scope, raw: unknown) {
  const input = proposalInput.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    if (!(await client.query(active("admin"), [scope.institution, scope.account])).rowCount) throw unavailable();
    if (!(await client.query("SELECT 1 FROM procurement_request WHERE institution_id=$1 AND id=$2 AND state='open' FOR SHARE", [scope.institution, input.request])).rowCount) {
      throw new WorkflowError("Proposals can be added only while the request is open.");
    }
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO procurement_proposal (institution_id,request_id,vendor,amount,delivery_days,note,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.request, input.vendor, input.amount, input.delivery_days, input.note, scope.account]);
    await audit(client, scope, input.request, "procurement_request.proposal_recorded");
    return row.id;
  });
}

const stepInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("withdraw"), request: z.uuid() }),
  z.object({ operation: z.literal("submit"), request: z.uuid(), recommendation: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("authorize"), request: z.uuid(), proposal: z.uuid(), reason: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("decline"), request: z.uuid(), reason: z.string().trim().min(1).max(500) }),
]);
const stepRole = { withdraw: ["faculty", "hod"], submit: ["admin"], authorize: ["principal"], decline: ["principal"] };
const stepFrom = { withdraw: ["open", "submitted"], submit: ["open"], authorize: ["submitted"], decline: ["submitted"] };
/** The requester withdraws; the office sends a compared request to the principal; the principal authorizes one proposal or declines. */
// AD-016: a person holding a live purchase-decision rule from the principal may also authorize or decline, never a request
// of their own or one they sent to the principal, and the decision records the rule.
export function advanceRequest(scope: Scope, raw: unknown) {
  const input = stepInput.parse(raw);
  const delegated = (input.operation === "authorize" || input.operation === "decline") && scope.role !== "principal";
  if (!delegated && !stepRole[input.operation].includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const rule = delegated ? await ruleFor(client, scope, "procurement") : null;
    if (delegated ? !rule : !(await client.query(active(scope.role), [scope.institution, scope.account])).rowCount) throw unavailable();
    const { rows: [request] } = await client.query<{ requested_by: string; state: string; proposals: number; submitted_by: string | null; department_id: string }>(`SELECT requested_by,state,submitted_by,department_id,
        (SELECT count(*)::int FROM procurement_proposal p WHERE (p.institution_id,p.request_id)=(r.institution_id,r.id)) AS proposals
      FROM procurement_request r WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.request]);
    if (!request || (input.operation === "withdraw" && request.requested_by !== scope.account)) throw unavailable();
    if (rule && (request.requested_by === scope.account || request.submitted_by === scope.account)) throw unavailable();
    if (!stepFrom[input.operation].includes(request.state)) throw new WorkflowError("This request has already moved on. Refresh to see its current state.");
    const set = (sql: string, ...values: unknown[]) => client.query(`UPDATE procurement_request SET ${sql} WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.request, ...values]);
    if (input.operation === "withdraw") await set("state='withdrawn'");
    else if (input.operation === "submit") {
      if (request.proposals < MIN_PROPOSALS) throw new WorkflowError(`Record at least ${MIN_PROPOSALS} proposals to compare before sending.`);
      await set("state='submitted',submitted_by=$3,submitted_at=clock_timestamp(),recommendation=$4", scope.account, input.recommendation);
    } else if (input.operation === "authorize") {
      if (!(await client.query("SELECT 1 FROM procurement_proposal WHERE institution_id=$1 AND request_id=$2 AND id=$3", [scope.institution, input.request, input.proposal])).rowCount) {
        throw new WorkflowError("Choose one of this request's proposals.");
      }
      // Budget check: one authorization at a time per college, so two cannot together pass the remaining balance.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`procurement-budget:${scope.institution}`]);
      const balance = await departmentBalance(client, scope.institution, request.department_id);
      const { rows: [{ paise }] } = await client.query<{ paise: string }>("SELECT (amount*100)::bigint::text AS paise FROM procurement_proposal WHERE institution_id=$1 AND id=$2",
        [scope.institution, input.proposal]);
      if (balance.approved && (balance.available_paise === null || BigInt(paise) > BigInt(balance.available_paise))) {
        throw new WorkflowError(balance.available_paise === null ? "No head of this year's approved budget covers this department, so this purchase cannot be authorized."
          : `This proposal is more than the remaining budget balance (${rupees(balance.available_paise)}). Choose a cheaper proposal or decline.`);
      }
      await set(`state='authorized',chosen_proposal=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5,budget_check=$6,budget_available_paise=$7`,
        input.proposal, scope.account, input.reason, balance.approved ? "within" : "no_budget", balance.approved ? balance.available_paise : null);
    } else await set("state='declined',decided_by=$3,decided_at=clock_timestamp(),decision_reason=$4", scope.account, input.reason);
    if (rule && (input.operation === "authorize" || input.operation === "decline"))
      await recordDelegatedDecision(client, scope, rule, input.request, 0, input.operation === "authorize" ? "authorized" : "declined", input.reason);
    const action = { withdraw: "withdrawn", submit: "submitted", authorize: "authorized", decline: "declined" }[input.operation];
    await audit(client, scope, input.request, `procurement_request.${action}`, undefined, request.requested_by);
  });
}

const orderInput = z.object({ request: z.uuid(), reference: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/_-]{1,39}$/, "Use letters, digits, hyphens or slashes for the order reference."),
  ordered_on: z.iso.date() });
/** The office records the purchase order it issued to the authorized vendor: its order reference and the date it was issued. */
export function recordOrder(scope: Scope, raw: unknown) {
  const input = orderInput.parse(raw);
  return transaction(async client => {
    await requireRole(client, scope, "admin");
    const { rows: [r] } = await client.query<{ state: string; ordered_at: Date | null; requested_by: string; decided_on: string }>(`SELECT state,ordered_at,requested_by,
        (decided_at AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date::text AS decided_on
      FROM procurement_request WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.request]);
    if (!r || r.state !== "authorized") throw new WorkflowError("An order can be recorded only for an authorized request.");
    if (r.ordered_at) throw new WorkflowError("The order for this request is already recorded.");
    if (input.ordered_on < r.decided_on) throw new WorkflowError("The order date cannot be before the authorization.");
    const { rowCount } = await client.query(`UPDATE procurement_request SET order_reference=$3,ordered_on=$4,ordered_by=$5,ordered_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2 AND $4::date <= ${today}`, [scope.institution, input.request, input.reference, input.ordered_on, scope.account])
      .catch((e: { code?: string }) => { if (e.code === "23505") throw new WorkflowError("That order reference is already used for another request."); throw e; });
    if (!rowCount) throw new WorkflowError("The order date cannot be in the future.");
    await recordTransition(client, scope, input.request, "procurement_request.ordered", undefined, r.requested_by);
  });
}

const receiptInput = z.object({ request: z.uuid(), received_on: z.iso.date(), note: z.string().trim().min(1).max(500) });
/** The requester or the office records that the ordered goods arrived, with the date and a short note. */
export function recordReceipt(scope: Scope, raw: unknown) {
  const input = receiptInput.parse(raw);
  if (!["faculty", "hod", "admin"].includes(scope.role)) throw unavailable();
  return transaction(async client => {
    await requireRole(client, scope);
    const { rows: [r] } = await client.query<{ requested_by: string; ordered_on: string | null; received_at: Date | null }>(`SELECT requested_by,ordered_on::text,received_at
      FROM procurement_request WHERE institution_id=$1 AND id=$2 AND state='authorized' FOR UPDATE`, [scope.institution, input.request]);
    if (!r || (scope.role !== "admin" && r.requested_by !== scope.account)) throw unavailable();
    if (!r.ordered_on) throw new WorkflowError("Record the order before the receipt.");
    if (r.received_at) throw new WorkflowError("The receipt for this request is already recorded.");
    if (input.received_on < r.ordered_on) throw new WorkflowError("The goods cannot arrive before the order date.");
    const { rowCount } = await client.query(`UPDATE procurement_request SET received_on=$3,received_note=$4,received_by=$5,received_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2 AND $3::date <= ${today}`, [scope.institution, input.request, input.received_on, input.note, scope.account]);
    if (!rowCount) throw new WorkflowError("The receipt date cannot be in the future.");
    await recordTransition(client, scope, input.request, "procurement_request.received", undefined, r.requested_by);
  });
}

export type Proposal = { id: string; vendor: string; amount: string; delivery_days: number; note: string | null; lowest: boolean; chosen: boolean };
export type PurchaseRequest = { id: string; department: string; requester: string; mine: boolean; item: string; quantity: number; purpose: string;
  needed_by: string; state: "open" | "submitted" | "authorized" | "declined" | "withdrawn"; recommendation: string | null; submitted_by: string | null;
  decided_by: string | null; decision_reason: string | null; proposals: Proposal[];
  /** The authorization's recorded budget check, and for a request waiting on the principal, the current balance (principal and office only). */
  budget_check: "within" | "no_budget" | null; budget_available_paise: string | null; balance?: BudgetBalance;
  /** The purchase order the office issued and the goods' receipt, once authorized. */
  order_reference: string | null; ordered_on: string | null; ordered_by: string | null; received_on: string | null; received_note: string | null; received_by: string | null;
  /** The live finance invoice billing this request (office and principal only). */
  invoice: { state: keyof typeof invoiceStateLabels; invoice_number: string } | null };

/** Faculty: their own requests. HOD: their own and their departments'. Office: all. Principal: those sent for authorization. */
export async function purchaseRequests(scope: Scope): Promise<PurchaseRequest[]> {
  const visible = {
    faculty: "r.requested_by=$2",
    hod: "(r.requested_by=$2 OR r.department_id IN (SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL))",
    admin: "true",
    principal: "r.submitted_at IS NOT NULL AND r.state<>'withdrawn'",
  }[scope.role as string];
  if (!visible) return [];
  const rows = (await db.query<PurchaseRequest & { department_id: string }>(`SELECT r.id,r.department_id,r.budget_check,r.budget_available_paise::text,d.name AS department,u.name AS requester,r.requested_by=$2 AS mine,r.item,r.quantity,r.purpose,
      to_char(r.needed_by,'YYYY-MM-DD') AS needed_by,r.state,r.recommendation,s.name AS submitted_by,x.name AS decided_by,r.decision_reason,
      r.order_reference,to_char(r.ordered_on,'YYYY-MM-DD') AS ordered_on,(SELECT name FROM "user" WHERE id=r.ordered_by) AS ordered_by,
      to_char(r.received_on,'YYYY-MM-DD') AS received_on,r.received_note,(SELECT name FROM "user" WHERE id=r.received_by) AS received_by,
      CASE WHEN $3 IN ('admin','principal') THEN (SELECT json_build_object('state',v.state,'invoice_number',v.invoice_number) FROM finance_invoice v
        WHERE (v.institution_id,v.purchase_request_id)=(r.institution_id,r.id) AND v.state<>'cancelled' LIMIT 1) END AS invoice,
      coalesce((SELECT json_agg(json_build_object('id',p.id,'vendor',p.vendor,'amount',p.amount::text,'delivery_days',p.delivery_days,'note',p.note,
          'lowest',p.amount=(SELECT min(q.amount) FROM procurement_proposal q WHERE (q.institution_id,q.request_id)=(p.institution_id,p.request_id)),'chosen',p.id IS NOT DISTINCT FROM r.chosen_proposal) ORDER BY p.amount,p.recorded_at)
        FROM procurement_proposal p WHERE (p.institution_id,p.request_id)=(r.institution_id,r.id)),'[]') AS proposals
    FROM procurement_request r JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id) JOIN "user" u ON u.id=r.requested_by
    LEFT JOIN "user" s ON s.id=r.submitted_by LEFT JOIN "user" x ON x.id=r.decided_by
    WHERE r.institution_id=$1 AND ${visible}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY array_position(ARRAY['submitted','open','authorized','declined','withdrawn'],r.state),r.needed_by,r.id LIMIT 200`,
  [scope.institution, scope.account, scope.role])).rows;
  if (scope.role === "principal" || scope.role === "admin") {
    const balances = new Map<string, BudgetBalance>();
    for (const r of rows) if (r.state === "submitted") {
      if (!balances.has(r.department_id)) balances.set(r.department_id, await departmentBalance(db, scope.institution, r.department_id));
      r.balance = balances.get(r.department_id);
    }
  }
  for (const r of rows) delete (r as Partial<typeof r>).department_id;
  return rows;
}

/** Departments the faculty member or HOD may request for. */
export async function requestDepartments(scope: Scope) {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1 AND d.id IN (${ownDepartments(scope.role)}) ORDER BY d.name`,
    [scope.institution, scope.account])).rows;
}
