import { z } from "zod";
import { WorkflowError } from "./assignments";
import { db } from "./db";
import { paiseFrom } from "./fee-office";
import type { Scope } from "./scope";

// LE-018: a fourth decision scenario — change one fee's amount or due date, or waive its late fee, and compare the money due, the
// collection expected by a date and the late fees with the fee as it stands. Read-only and principal-only, like the other scenarios.
// It reads NEXUS's own fee records (AD-013, db/230) and the payments matched to them. Those records are fictional and are not
// reconciled with the college's own accounts, so the figures are only as real as the records. Only totals and counts come back:
// no student is named.
export const feeScenarioSource = "Figures come from the fee records and matched payments held in NEXUS. They are fictional and are not yet reconciled with the college's own accounts, so treat them as an example of the comparison, not as the college's money.";
export const feeAssumptions = [
  "Only approved fees of current students count. Fees still waiting for the principal are left out.",
  "A new amount replaces every student's amount for this fee, and a new due date replaces every student's due date. Payments already matched stay counted; nobody is refunded.",
  "Students already past the due date are assumed to stay unpaid. Everyone else is assumed to pay their full balance on the due date, not earlier and not later.",
  "NEXUS holds no late-fee rule. The late fee you enter is charged once to each student who still owes after the due date.",
  "Nothing is changed by running this comparison.",
];

const rupees = (min: number) => z.string().trim().transform((value, ctx) => {
  if (value === "") return undefined;
  const paise = paiseFrom(value);
  if (paise === null || paise < min || paise > 100_000_000_000) { ctx.addIssue({ code: "custom", message: "Enter an amount in rupees, with at most two decimals." }); return z.NEVER; }
  return paise;
});
const date = z.string().trim().transform((value, ctx) => {
  if (value === "") return undefined;
  if (!z.iso.date().safeParse(value).success || value < "2000-01-01" || value > "2099-12-31") { ctx.addIssue({ code: "custom", message: "Write the date as year-month-day." }); return z.NEVER; }
  return value;
});
const input = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/, "Choose a fee from the list."),
  amount: rupees(100).optional(), due: date.optional(), late: rupees(0).optional(), on: date.optional(),
  waive: z.union([z.boolean(), z.string()]).optional().transform(v => v === true || v === "on" || v === "true"),
}).refine(v => v.amount !== undefined || v.due !== undefined || v.waive, { message: "Choose a new amount, a new due date or waive the late fee." });

export type FeeSide = { billed: number; owed: number; owing: number; overpaid: number; overpaid_students: number;
  expected: number; late: number; late_fees: number; amounts_due_by: { due: string; amount: number }[] };
export type FeeScenario = { code: string; label: string; students: number; waiting: number; paid: number; today: string; on: string;
  new_amount: number | null; new_due: string | null; late_fee: number; waived: boolean; affected: number; current: FeeSide; proposed: FeeSide };
type Row = { amount: number; paid: number; due: string };

function side(rows: Row[], amount: (r: Row) => number, due: (r: Row) => string, lateFee: number, today: string, on: string): FeeSide {
  const out: FeeSide = { billed: 0, owed: 0, owing: 0, overpaid: 0, overpaid_students: 0, expected: 0, late: 0, late_fees: 0, amounts_due_by: [] };
  const byDate = new Map<string, number>();
  for (const r of rows) {
    const a = amount(r), d = due(r), balance = a - r.paid;
    out.billed += a;
    out.expected += r.paid;
    if (balance < 0) { out.overpaid += -balance; out.overpaid_students++; }
    if (balance <= 0) continue;
    out.owed += balance; out.owing++;
    if (d < today) out.late++;
    else { if (d <= on) out.expected += balance; byDate.set(d, (byDate.get(d) ?? 0) + balance); }
  }
  out.late_fees = out.late * lateFee;
  out.amounts_due_by = [...byDate].sort(([x], [y]) => x.localeCompare(y)).map(([d, amount]) => ({ due: d, amount }));
  return out;
}
const currentStudent = `EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=f.institution_id AND sm.account_id=f.student_id AND sm.role='student' AND sm.ended_at IS NULL)`;
const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** LE-018: compare a proposed change to one fee for every current student who holds it. Null for anyone but the principal of this
 * college, or for a fee code with no approved fee of a current student. Throws WorkflowError or ZodError for an invalid proposal. */
export async function feeScenario(scope: Scope, raw: unknown): Promise<FeeScenario | null> {
  if (scope.role !== "principal") return null;
  const x = input.parse(raw);
  // The reconciled amount is the same rule as lib/fee-office.ts: matched lines plus lines the office applied to the fee.
  const { rows: [head] } = await db.query<{ today: string; label: string | null; waiting: number; records: Row[] }>(`
    SELECT to_char((clock_timestamp() AT TIME ZONE i.timezone)::date,'YYYY-MM-DD') AS today,
      (SELECT min(f.label) FROM fee_record f WHERE f.institution_id=i.id AND f.code=$3 AND f.state='approved' AND ${currentStudent}) AS label,
      (SELECT count(*)::int FROM fee_record f WHERE f.institution_id=i.id AND f.code=$3 AND f.state='proposed' AND ${currentStudent}) AS waiting,
      coalesce((SELECT json_agg(json_build_object('amount',f.amount_paise::float8,'due',to_char(f.due_on,'YYYY-MM-DD'),
          'paid',coalesce((SELECT sum(l.amount_paise) FROM fee_import_line l WHERE l.institution_id=f.institution_id
            AND ((l.result='matched' AND l.fee_record_id=f.id) OR (l.resolution='applied' AND l.applied_record_id=f.id))),0)::float8))
        FROM fee_record f WHERE f.institution_id=i.id AND f.code=$3 AND f.state='approved' AND ${currentStudent}),'[]') AS records
    FROM institution i WHERE i.id=$1
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL)`,
  [scope.institution, scope.account, x.code]);
  if (!head || !head.records.length) return null;
  const on = x.on ?? addDays(head.today, 30);
  if (on < head.today) throw new WorkflowError("Choose a collection date from today onwards.");
  const late = x.late ?? 0;
  const rows = head.records;
  const now = side(rows, r => r.amount, r => r.due, late, head.today, on);
  const proposed = side(rows, r => x.amount ?? r.amount, r => x.due ?? r.due, x.waive ? 0 : late, head.today, on);
  // A student is affected when their amount or due date changes, or when they would pay a late fee that is waived.
  const affected = rows.filter(r => (x.amount !== undefined && x.amount !== r.amount) || (x.due !== undefined && x.due !== r.due)
    || (x.waive && late > 0 && r.amount - r.paid > 0 && r.due < head.today)).length;
  return { code: x.code, label: head.label ?? x.code, students: rows.length, waiting: head.waiting, paid: rows.reduce((s, r) => s + r.paid, 0),
    today: head.today, on, new_amount: x.amount ?? null, new_due: x.due ?? null, late_fee: late, waived: x.waive, affected, current: now, proposed };
}

/** The fees the principal can choose from: each fee code with approved fees of current students, and how many students hold it. */
export async function feeScenarioOptions(scope: Scope) {
  if (scope.role !== "principal") return [];
  return (await db.query<{ code: string; label: string; students: number }>(`SELECT f.code,min(f.label) AS label,count(*)::int AS students FROM fee_record f
    WHERE f.institution_id=$1 AND f.state='approved' AND ${currentStudent}
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL)
    GROUP BY f.code ORDER BY f.code COLLATE "C" LIMIT 300`, [scope.institution, scope.account])).rows;
}

/** A signed rupee change, for example +₹1,500 or −₹2,000, or "No change". */
export function feeChange(paise: number, format: (paise: number) => string) {
  return paise === 0 ? "No change" : `${paise > 0 ? "+" : "−"}${format(Math.abs(paise))}`;
}
