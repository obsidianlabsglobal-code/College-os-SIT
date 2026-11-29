import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { feeRupees, paiseFrom } from "./fee-office";
import type { Scope } from "./scope";

// AD-030 (db/231): the office records an invoice from a fictional vendor; the principal approves it or returns it with a
// reason; the office resends a corrected invoice, marks an approved one paid against a fictional payment reference and
// reconciles it against a fictional statement line. Each step is kept. Nothing is paid or sent from NEXUS.
// An invoice may bill an authorized purchase request (lib/procurement.ts, db/233): the vendor and amount must match the
// proposal the principal authorized, and a request has at most one invoice that is not cancelled.

export const invoiceStateLabels = { awaiting_approval: "Waiting for the principal", approved: "Approved for payment", returned: "Returned to the office",
  paid: "Marked paid", reconciled: "Reconciled", cancelled: "Cancelled" } as const;
export const invoiceStepLabels = { recorded: "Recorded by the office", approved: "Approved by the principal", returned: "Returned by the principal",
  resent: "Corrected and sent again", paid: "Marked paid", reconciled: "Reconciled with the statement", cancelled: "Cancelled by the office" } as const;

const unavailable = () => new WorkflowError("This invoice action is unavailable.");
const stale = () => new WorkflowError("This invoice changed. Refresh before trying again.");
const holds = (role: string) => `EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='${role}' AND hm.ended_at IS NULL)`;
const reference = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/_-]{1,39}$/, "Use letters, digits, hyphens or slashes for the reference.");
const amount = z.string().trim().transform((value, ctx) => {
  const paise = paiseFrom(value);
  if (paise === null || paise < 100) { ctx.addIssue({ code: "custom", message: "Enter an amount in rupees." }); return z.NEVER; }
  return paise;
});
const note = z.string().trim().min(8, "Give a reason of at least 8 characters.").max(500);
const invoice = z.uuid();
const expected = z.coerce.number().int().positive();

export type Invoice = { id: string; vendor: string; invoice_number: string; description: string; amount_paise: number; invoice_date: string; due_on: string;
  state: keyof typeof invoiceStateLabels; revision: number; payment_reference: string | null; paid_on: string | null; statement_line: string | null;
  steps: { seq: number; action: keyof typeof invoiceStepLabels; actor: string; note: string | null; at: Date }[];
  purchase: { id: string; item: string; quantity: number; department: string; vendor: string; amount_paise: number; authorized_by: string; reason: string } | null };
/** The office reads every invoice; the principal reads every invoice except cancelled ones. Nobody else reads any. */
export async function invoices(scope: Scope): Promise<Invoice[]> {
  const where = scope.role === "admin" ? holds("admin") : scope.role === "principal" ? `${holds("principal")} AND v.state<>'cancelled'` : null;
  if (!where) return [];
  return (await db.query<Invoice>(`SELECT v.id,v.vendor,v.invoice_number,v.description,v.amount_paise::float8 AS amount_paise,
      to_char(v.invoice_date,'YYYY-MM-DD') AS invoice_date,to_char(v.due_on,'YYYY-MM-DD') AS due_on,v.state,v.revision,v.payment_reference,
      to_char(v.paid_on,'YYYY-MM-DD') AS paid_on,v.statement_line,
      (SELECT json_build_object('id',r.id,'item',r.item,'quantity',r.quantity,'department',d.name,'vendor',p.vendor,'amount_paise',round(p.amount*100)::float8,
          'authorized_by',x.name,'reason',r.decision_reason)
        FROM procurement_request r JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
        JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id) JOIN "user" x ON x.id=r.decided_by
        WHERE (r.institution_id,r.id)=(v.institution_id,v.purchase_request_id)) AS purchase,
      coalesce((SELECT json_agg(json_build_object('seq',s.seq,'action',s.action,'actor',x.name,'note',s.note,'at',s.at) ORDER BY s.seq)
        FROM finance_invoice_step s JOIN "user" x ON x.id=s.actor_id WHERE (s.institution_id,s.invoice_id)=(v.institution_id,v.id)),'[]') AS steps
    FROM finance_invoice v WHERE v.institution_id=$1 AND ${where}
    ORDER BY CASE v.state WHEN 'awaiting_approval' THEN 0 WHEN 'returned' THEN 1 WHEN 'approved' THEN 1 WHEN 'paid' THEN 2 ELSE 3 END,v.due_on,v.id LIMIT 200`,
  [scope.institution, scope.account])).rows;
}

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("record"), vendor: z.string().trim().min(1).max(140), number: reference, description: z.string().trim().min(1).max(1000),
    amount, invoiceDate: z.iso.date(), due: z.iso.date(),
    purchase: z.preprocess(value => value === "" || value === null ? undefined : value, z.uuid().optional()) }),
  z.object({ operation: z.literal("approve"), invoice, expected, note }),
  z.object({ operation: z.literal("return"), invoice, expected, note }),
  z.object({ operation: z.literal("resend"), invoice, expected, description: z.string().trim().min(1).max(1000), amount, due: z.iso.date(), note }),
  z.object({ operation: z.literal("pay"), invoice, expected, payment: reference, paidOn: z.iso.date() }),
  z.object({ operation: z.literal("reconcile"), invoice, expected, payment: reference, statement: reference, amount }),
  z.object({ operation: z.literal("cancel"), invoice, expected, note }),
]);
type Change = z.infer<typeof input>;
type Purchase = { state: string; vendor: string; amount: number };
/** The authorized purchase request an invoice bills, locked; refuses plainly when it is not authorized or does not match. */
async function checkPurchase(client: { query: typeof db.query }, scope: Scope, purchase: string, vendor: string | null, amount: number) {
  const { rows: [r] } = await client.query<Purchase>(`SELECT r.state,p.vendor,round(p.amount*100)::float8 AS amount FROM procurement_request r
    LEFT JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
    WHERE r.institution_id=$1 AND r.id=$2 FOR UPDATE OF r`, [scope.institution, purchase]);
  if (!r) throw new WorkflowError("Choose a purchase request from this college.");
  if (r.state !== "authorized") throw new WorkflowError("Only a purchase request the principal authorized can be billed.");
  const problems = [vendor !== null && vendor.trim().toLowerCase() !== r.vendor.trim().toLowerCase() ? `the authorized vendor is ${r.vendor.trim()}` : null,
    amount !== r.amount ? `the authorized amount is ${feeRupees(r.amount)}, not ${feeRupees(amount)}` : null].filter(Boolean);
  if (problems.length) throw new WorkflowError(`This invoice does not match the authorized purchase: ${problems.join(" and ")}.`);
}

/** Authorized purchase requests without a live invoice, for the office to bill. */
export async function billablePurchases(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; item: string; quantity: number; department: string; vendor: string; amount_paise: number; reason: string }>(`SELECT r.id,r.item,
      r.quantity,d.name AS department,p.vendor,round(p.amount*100)::float8 AS amount_paise,r.decision_reason AS reason
    FROM procurement_request r JOIN procurement_proposal p ON (p.institution_id,p.request_id,p.id)=(r.institution_id,r.id,r.chosen_proposal)
    JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id)
    WHERE r.institution_id=$1 AND r.state='authorized' AND ${holds("admin")}
      AND NOT EXISTS (SELECT 1 FROM finance_invoice v WHERE (v.institution_id,v.purchase_request_id)=(r.institution_id,r.id) AND v.state<>'cancelled')
    ORDER BY r.decided_at DESC,r.id LIMIT 100`, [scope.institution, scope.account])).rows;
}

const moves: Record<string, { role: Scope["role"]; from: string[]; to: keyof typeof invoiceStateLabels; step: keyof typeof invoiceStepLabels } | undefined> = {
  approve: { role: "principal", from: ["awaiting_approval"], to: "approved", step: "approved" },
  return: { role: "principal", from: ["awaiting_approval"], to: "returned", step: "returned" },
  resend: { role: "admin", from: ["returned"], to: "awaiting_approval", step: "resent" },
  pay: { role: "admin", from: ["approved"], to: "paid", step: "paid" },
  reconcile: { role: "admin", from: ["paid"], to: "reconciled", step: "reconciled" },
  cancel: { role: "admin", from: ["awaiting_approval", "returned", "approved"], to: "cancelled", step: "cancelled" },
};

export async function changeInvoice(scope: Scope, raw: unknown) {
  const change: Change = input.parse(raw);
  return transaction(async client => {
    if (change.operation === "record") {
      if (scope.role !== "admin") throw unavailable();
      if (change.due < change.invoiceDate) throw new WorkflowError("The due date cannot be before the invoice date.");
      if (!(await client.query(`SELECT 1 WHERE ${holds("admin")}`, [scope.institution, scope.account])).rowCount) throw unavailable();
      if (change.purchase) {
        await checkPurchase(client, scope, change.purchase, change.vendor, change.amount);
        const { rowCount } = await client.query("SELECT 1 FROM finance_invoice WHERE institution_id=$1 AND purchase_request_id=$2 AND state<>'cancelled'", [scope.institution, change.purchase]);
        if (rowCount) throw new WorkflowError("This purchase request already has an invoice. Cancel that invoice first if it was wrong.");
      }
      try {
        const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO finance_invoice (institution_id,vendor,invoice_number,description,amount_paise,invoice_date,due_on,recorded_by,purchase_request_id)
          SELECT $1,$3,$4,$5,$6,$7,$8,$2,$9 WHERE ${holds("admin")} RETURNING id`,
        [scope.institution, scope.account, change.vendor, change.number, change.description, change.amount, change.invoiceDate, change.due, change.purchase ?? null]);
        if (!row) throw unavailable();
        await client.query(`INSERT INTO finance_invoice_step (institution_id,invoice_id,seq,action,actor_id) VALUES ($1,$2,1,'recorded',$3)`, [scope.institution, row.id, scope.account]);
        await audit(client, scope, row.id, "invoice.recorded", 1);
        if (change.purchase) await audit(client, scope, change.purchase, "invoice.purchase_linked", undefined, undefined);
        return row.id;
      } catch (error) {
        const failure = error as { code?: string; constraint?: string };
        if (failure.code === "23505" && failure.constraint === "finance_invoice_purchase") throw new WorkflowError("This purchase request already has an invoice. Cancel that invoice first if it was wrong.");
        if (failure.code === "23505") throw new WorkflowError("This vendor's invoice number is already recorded.");
        throw error;
      }
    }
    const move = moves[change.operation];
    if (!move || move.role !== scope.role) throw unavailable();
    const { rows: [v] } = await client.query<{ state: string; revision: number; amount: number; payment_reference: string | null; invoice_date: string; recorded_by: string;
      purchase_request_id: string | null }>(`SELECT v.state,v.purchase_request_id,
        v.revision,v.amount_paise::float8 AS amount,v.payment_reference,to_char(v.invoice_date,'YYYY-MM-DD') AS invoice_date,v.recorded_by
      FROM finance_invoice v WHERE v.institution_id=$1 AND v.id=$3 AND ${holds(scope.role)} FOR UPDATE OF v`, [scope.institution, scope.account, change.invoice]);
    if (!v) throw unavailable();
    if (v.revision !== change.expected) throw stale();
    if (!move.from.includes(v.state)) throw new WorkflowError("This invoice is not at that step any more. Refresh to see where it is.");
    if (scope.role === "principal" && v.recorded_by === scope.account) throw new WorkflowError("Someone other than the person who recorded this invoice must approve it.");
    const key = [scope.institution, change.invoice];
    const revision = v.revision + 1;
    let stepNote: string | null = "note" in change ? change.note : null;
    // One statement per move, so the state and its details change together.
    const set = { description: null as string | null, amount: null as number | null, due: null as string | null, payment: null as string | null,
      paidOn: null as string | null, statement: null as string | null };
    if (change.operation === "resend") {
      if (change.due < v.invoice_date) throw new WorkflowError("The due date cannot be before the invoice date.");
      if (v.purchase_request_id) await checkPurchase(client, scope, v.purchase_request_id, null, change.amount);
      Object.assign(set, { description: change.description, amount: change.amount, due: change.due });
    } else if (change.operation === "pay") {
      if (change.paidOn < v.invoice_date) throw new WorkflowError("The payment date cannot be before the invoice date.");
      Object.assign(set, { payment: change.payment, paidOn: change.paidOn });
      stepNote = `Payment reference ${change.payment}`;
    } else if (change.operation === "reconcile") {
      const problems = [change.payment !== v.payment_reference ? "the payment reference is different" : null,
        change.amount !== v.amount ? `the amount is ${feeRupees(change.amount)}, not ${feeRupees(v.amount)}` : null].filter(Boolean);
      if (problems.length) throw new WorkflowError(`This statement line does not match the invoice: ${problems.join(" and ")}.`);
      set.statement = change.statement;
      stepNote = `Statement line ${change.statement}`;
    }
    try {
      await client.query(`UPDATE finance_invoice SET state=$3,revision=$4,description=coalesce($5,description),amount_paise=coalesce($6,amount_paise),
          due_on=coalesce($7::date,due_on),payment_reference=coalesce($8,payment_reference),paid_on=coalesce($9::date,paid_on),statement_line=coalesce($10,statement_line)
        WHERE institution_id=$1 AND id=$2`, [...key, move.to, revision, set.description, set.amount, set.due, set.payment, set.paidOn, set.statement]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This payment reference is already used on another invoice.");
      throw error;
    }
    await client.query(`INSERT INTO finance_invoice_step (institution_id,invoice_id,seq,action,actor_id,note)
      SELECT $1,$2,coalesce(max(seq),0)+1,$3,$4,$5 FROM finance_invoice_step WHERE institution_id=$1 AND invoice_id=$2`, [...key, move.step, scope.account, stepNote]);
    await audit(client, scope, change.invoice, `invoice.${move.step}`, revision);
    return change.invoice;
  });
}

/** Counts and totals by state for the office and the principal. */
export function invoiceSummary(rows: Invoice[]) {
  const by = (states: string[]) => rows.filter(row => states.includes(row.state));
  const total = (list: Invoice[]) => list.reduce((sum, row) => sum + row.amount_paise, 0);
  return { waiting: by(["awaiting_approval"]).length, toPay: total(by(["approved"])), unreconciled: by(["paid"]).length, reconciled: total(by(["reconciled"])) };
}
