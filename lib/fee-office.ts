import type { PoolClient } from "pg";
import { normalizeUsn, usnField } from "./usn";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { viewerLocale } from "./locale-format";

// AD-013 (db/230): the office records each student's fee; the principal approves or declines it with a reason. The office
// imports a fictional fee-system transaction file; every line is matched to a student (by USN) and an approved fee (by fee
// code), or flagged for the office to resolve with a reason. A student reads only their own approved fees and the payments
// reconciled against them. This module cannot move money, send receipts or write to any outside system.

export const feeStateLabels = { proposed: "Waiting for the principal", approved: "Approved", declined: "Declined" } as const;
export const resultLabels = {
  matched: "Matched", unknown_student: "No current student with this USN", unknown_record: "No approved fee with this code for the student",
  duplicate: "Transaction already imported", amount_mismatch: "Amount differs from the balance due",
} as const;
export const resolutionLabels = { applied: "Applied by the office", excluded: "Excluded by the office" } as const;
export const feeTemplate = "transaction_ref,usn,fee_code,amount_rupees,paid_on";

/** Rupees and paise from integer paise, in the Indian grouping, for example ₹1,25,000.50. */
export function feeRupees(paise: number) {
  const whole = Math.trunc(paise / 100), rest = Math.abs(paise % 100);
  return `₹${whole.toLocaleString(viewerLocale())}${rest ? `.${String(rest).padStart(2, "0")}` : ""}`;
}
/** Paise from a rupee amount with at most two decimals, or null. */
export function paiseFrom(value: string) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0")) : null;
}
export function paymentStatus(amount: number, reconciled: number) {
  return reconciled >= amount ? "Paid" : reconciled > 0 ? "Part paid" : "Not paid yet";
}

const unavailable = () => new WorkflowError("This fee action is unavailable.");
const holds = (role: string) => `EXISTS (SELECT 1 FROM membership hm WHERE hm.institution_id=$1 AND hm.account_id=$2 AND hm.role='${role}' AND hm.ended_at IS NULL)`;
const currentStudent = (who: string) => `EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=$1 AND sm.account_id=${who} AND sm.role='student' AND sm.ended_at IS NULL)`;
/** Paise reconciled against fee record r: matched lines plus lines the office applied to it. */
const reconciled = (r: string) => `coalesce((SELECT sum(l.amount_paise) FROM fee_import_line l WHERE l.institution_id=${r}.institution_id
  AND ((l.result='matched' AND l.fee_record_id=${r}.id) OR (l.resolution='applied' AND l.applied_record_id=${r}.id))),0)::float8`;
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/, "Use letters, digits and hyphens for the fee code.");
const usn = usnField;
const amount = z.string().trim().transform((value, ctx) => {
  const paise = paiseFrom(value);
  if (paise === null || paise < 100) { ctx.addIssue({ code: "custom", message: "Enter an amount in rupees." }); return z.NEVER; }
  return paise;
});
const reason = z.string().trim().min(8, "Give a reason of at least 8 characters.").max(500);
const lockFees = (client: PoolClient, scope: Scope) => client.query("SELECT pg_advisory_xact_lock(hashtext('nexus-fee-office:' || $1::text))", [scope.institution]);

export type FeeRecord = { id: string; student_id: string; student: string; usn: string | null; code: string; label: string; amount_paise: number;
  due_on: string; state: keyof typeof feeStateLabels; decision_reason: string | null; decided_by: string | null; reconciled_paise: number };
/** The office and the principal read every fee record; a student reads only their own approved ones. */
export async function feeRecords(scope: Scope): Promise<FeeRecord[]> {
  const where = scope.role === "admin" ? holds("admin") : scope.role === "principal" ? holds("principal")
    : scope.role === "student" ? `f.student_id=$2 AND f.state='approved' AND ${currentStudent("$2")}` : null;
  if (!where) return [];
  return (await db.query<FeeRecord>(`SELECT f.id,f.student_id,${studentName("f.institution_id", "f.student_id")} AS student,p.usn,f.code,f.label,f.amount_paise::float8 AS amount_paise,
      to_char(f.due_on,'YYYY-MM-DD') AS due_on,f.state,f.decision_reason,x.name AS decided_by,${reconciled("f")} AS reconciled_paise
    FROM fee_record f JOIN "user" u ON u.id=f.student_id LEFT JOIN "user" x ON x.id=f.decided_by
    LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(f.institution_id,f.student_id)
    WHERE f.institution_id=$1 AND ${where}
    ORDER BY CASE f.state WHEN 'proposed' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,f.due_on,student,f.code LIMIT 300`,
  [scope.institution, scope.account])).rows;
}

const recordInput = z.object({ usn, code, label: z.string().trim().min(1).max(120), amount, due: z.iso.date() });
export async function recordFee(scope: Scope, raw: unknown) {
  const input = recordInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    await lockFees(client, scope);
    const { rows: [student] } = await client.query<{ account_id: string }>(`SELECT p.account_id FROM person_detail p
      WHERE p.institution_id=$1 AND p.usn=$3 AND ${holds("admin")} AND ${currentStudent("p.account_id")}`, [scope.institution, scope.account, input.usn]);
    if (!student) throw new WorkflowError("No current student has this USN.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO fee_record (institution_id,student_id,code,label,amount_paise,due_on,recorded_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, student.account_id, input.code, input.label, input.amount, input.due, scope.account]);
      await audit(client, scope, row.id, "fee.recorded", undefined, student.account_id);
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This student already has a fee with this code.");
      throw error;
    }
  });
}

const decideInput = z.object({ record: z.uuid(), decision: z.enum(["approve", "decline"]), reason });
/** The principal approves or declines a fee the office recorded, with a reason. Only an approved fee can be reconciled. */
export async function decideFee(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  if (scope.role !== "principal") throw unavailable();
  return transaction(async client => {
    await lockFees(client, scope);
    const { rows: [row] } = await client.query<{ state: string; recorded_by: string; student_id: string }>(`SELECT f.state,f.recorded_by,f.student_id FROM fee_record f
      WHERE f.institution_id=$1 AND f.id=$3 AND ${holds("principal")} FOR UPDATE OF f`, [scope.institution, scope.account, input.record]);
    if (!row) throw unavailable();
    if (row.state !== "proposed") throw new WorkflowError("This fee was already decided. Refresh to see the decision.");
    if (row.recorded_by === scope.account) throw new WorkflowError("Someone other than the person who recorded this fee must decide it.");
    const state = input.decision === "approve" ? "approved" : "declined";
    await client.query(`UPDATE fee_record SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.record, state, scope.account, input.reason]);
    await audit(client, scope, input.record, `fee.${state}`, undefined, row.student_id);
  });
}

export type FeeTransaction = { line: number; reference: string; usn: string; code: string; amount: number; paidOn: string };
/** Parses the fee-system file. Any bad line rejects the whole file, so nothing is silently dropped. */
export function parseFeeTransactions(text: string): { rows: FeeTransaction[]; errors: string[] } {
  if (text.length > 40000) return { rows: [], errors: ["The file is larger than 40,000 characters."] };
  const [head, ...records] = text.replace(/^﻿/, "").trim().split(/\r?\n/);
  if ((head ?? "").trim().toLowerCase() !== feeTemplate) return { rows: [], errors: [`The first line must be exactly: ${feeTemplate}`] };
  if (records.length === 0 || records.length > 200) return { rows: [], errors: ["The file needs 1 to 200 transaction lines."] };
  const rows: FeeTransaction[] = [], errors: string[] = [];
  records.forEach((record, index) => {
    const line = index + 2;
    const fields = record.split(",").map(value => value.trim());
    const [reference, student, fee, rupees, paidOn] = fields;
    const parsed = { reference: (reference ?? "").toUpperCase(), usn: normalizeUsn(student ?? ""), code: (fee ?? "").toUpperCase(), amount: paiseFrom(rupees ?? ""), paidOn: paidOn ?? "" };
    if (fields.length !== 5) errors.push(`Line ${line}: expected 5 values separated by commas.`);
    else if (!/^[A-Z0-9][A-Z0-9/_-]{1,63}$/.test(parsed.reference)) errors.push(`Line ${line}: check the transaction reference.`);
    else if (!/^[A-Z0-9]{6,16}$/.test(parsed.usn)) errors.push(`Line ${line}: check the USN.`);
    else if (!/^[A-Z0-9][A-Z0-9-]{1,39}$/.test(parsed.code)) errors.push(`Line ${line}: check the fee code.`);
    else if (parsed.amount === null || parsed.amount === 0) errors.push(`Line ${line}: enter a positive amount in rupees.`);
    else if (!z.iso.date().safeParse(parsed.paidOn).success) errors.push(`Line ${line}: write the payment date as year-month-day.`);
    else rows.push({ line, ...parsed, amount: parsed.amount });
  });
  return errors.length ? { rows: [], errors: errors.slice(0, 20) } : { rows, errors: [] };
}

const importInput = z.object({ fileName: z.string().trim().min(1).max(120), text: z.string().max(40000) });
export type ImportSummary = { id: string; lines: number; matched: number; exceptions: number };
/** Imports a fictional fee-system file in one transaction and classifies every line. */
export async function importFeeTransactions(scope: Scope, raw: unknown): Promise<ImportSummary> {
  const input = importInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  const parsed = parseFeeTransactions(input.text);
  if (parsed.errors.length) throw new WorkflowError(parsed.errors.join(" "));
  return transaction(async client => {
    await lockFees(client, scope);
    const { rowCount } = await client.query(`SELECT 1 WHERE ${holds("admin")}`, [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    const usns = [...new Set(parsed.rows.map(row => row.usn))];
    const { rows: students } = await client.query<{ usn: string; account_id: string }>(`SELECT p.usn,p.account_id FROM person_detail p
      WHERE p.institution_id=$1 AND p.usn=ANY($2::text[]) AND ${currentStudent("p.account_id")}`, [scope.institution, usns]);
    const byUsn = new Map(students.map(row => [row.usn, row.account_id]));
    const { rows: records } = await client.query<{ id: string; student_id: string; code: string; amount: number; done: number }>(`SELECT f.id,f.student_id,f.code,
        f.amount_paise::float8 AS amount,${reconciled("f")} AS done
      FROM fee_record f WHERE f.institution_id=$1 AND f.state='approved' AND f.student_id=ANY($2::text[]) FOR UPDATE OF f`,
    [scope.institution, students.map(row => row.account_id)]);
    const balance = new Map(records.map(r => [`${r.student_id}:${r.code}`, { id: r.id, left: r.amount - r.done }]));
    const { rows: earlier } = await client.query<{ transaction_ref: string }>(`SELECT DISTINCT transaction_ref FROM fee_import_line
      WHERE institution_id=$1 AND transaction_ref=ANY($2::text[]) AND resolution IS DISTINCT FROM 'excluded'`, [scope.institution, parsed.rows.map(row => row.reference)]);
    const seen = new Set(earlier.map(row => row.transaction_ref));
    const { rows: [batch] } = await client.query<{ id: string }>(`INSERT INTO fee_import (institution_id,file_name,line_count,imported_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [scope.institution, input.fileName, parsed.rows.length, scope.account]);
    let matched = 0;
    for (const row of parsed.rows) {
      const student = byUsn.get(row.usn) ?? null;
      const record = student ? balance.get(`${student}:${row.code}`) ?? null : null;
      let result: keyof typeof resultLabels;
      if (seen.has(row.reference)) result = "duplicate";
      else if (!student) result = "unknown_student";
      else if (!record) result = "unknown_record";
      else if (row.amount === record.left) { result = "matched"; record.left -= row.amount; matched++; }
      else result = "amount_mismatch";
      seen.add(row.reference);
      await client.query(`INSERT INTO fee_import_line (institution_id,import_id,line,transaction_ref,usn,fee_code,amount_paise,paid_on,student_id,fee_record_id,result)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [scope.institution, batch.id, row.line, row.reference, row.usn, row.code, row.amount, row.paidOn, student, record?.id ?? null, result]);
    }
    await audit(client, scope, batch.id, "fee.import_recorded", parsed.rows.length);
    return { id: batch.id, lines: parsed.rows.length, matched, exceptions: parsed.rows.length - matched };
  });
}

export type ImportLine = { line: number; transaction_ref: string; usn: string; fee_code: string; amount_paise: number; paid_on: string;
  student: string | null; student_id: string | null; record: string | null; result: keyof typeof resultLabels; resolution: keyof typeof resolutionLabels | null;
  applied_to: string | null; resolution_reason: string | null; resolved_by: string | null };
export type FeeImport = { id: string; file_name: string; imported_at: Date; imported_by: string; lines: ImportLine[] };
/** Imports with every line, newest first, for the office only. */
export async function feeImports(scope: Scope): Promise<FeeImport[]> {
  if (scope.role !== "admin") return [];
  return (await db.query<FeeImport>(`SELECT b.id,b.file_name,b.imported_at,u.name AS imported_by,
      coalesce((SELECT json_agg(json_build_object('line',l.line,'transaction_ref',l.transaction_ref,'usn',l.usn,'fee_code',l.fee_code,
        'amount_paise',l.amount_paise::float8,'paid_on',to_char(l.paid_on,'YYYY-MM-DD'),'student',CASE WHEN l.student_id IS NOT NULL THEN ${studentName("l.institution_id", "l.student_id", "s.name")} END,'student_id',l.student_id,'record',r.label,
        'result',l.result,'resolution',l.resolution,'applied_to',a.label,'resolution_reason',l.resolution_reason,'resolved_by',x.name) ORDER BY l.line)
        FROM fee_import_line l LEFT JOIN "user" s ON s.id=l.student_id LEFT JOIN "user" x ON x.id=l.resolved_by
        LEFT JOIN fee_record r ON (r.institution_id,r.id)=(l.institution_id,l.fee_record_id)
        LEFT JOIN fee_record a ON (a.institution_id,a.id)=(l.institution_id,l.applied_record_id)
        WHERE (l.institution_id,l.import_id)=(b.institution_id,b.id)),'[]') AS lines
    FROM fee_import b JOIN "user" u ON u.id=b.imported_by
    WHERE b.institution_id=$1 AND ${holds("admin")} ORDER BY b.imported_at DESC,b.id LIMIT 20`, [scope.institution, scope.account])).rows;
}

const resolveInput = z.discriminatedUnion("resolution", [
  z.object({ resolution: z.literal("exclude"), import: z.uuid(), line: z.coerce.number().int().min(2).max(201), reason }),
  z.object({ resolution: z.literal("apply"), import: z.uuid(), line: z.coerce.number().int().min(2).max(201), record: z.uuid(), reason }),
]);
/** The office resolves a flagged line: apply it to an approved fee of the same student, or exclude it, always with a reason. */
export async function resolveFeeLine(scope: Scope, raw: unknown) {
  const input = resolveInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    await lockFees(client, scope);
    const { rows: [line] } = await client.query<{ result: string; resolution: string | null; student_id: string | null; amount: number }>(`SELECT l.result,l.resolution,
        l.student_id,l.amount_paise::float8 AS amount
      FROM fee_import_line l WHERE l.institution_id=$1 AND l.import_id=$3 AND l.line=$4 AND ${holds("admin")} FOR UPDATE OF l`,
    [scope.institution, scope.account, input.import, input.line]);
    if (!line) throw unavailable();
    if (line.result === "matched" || line.resolution) throw new WorkflowError("This line is already settled. Refresh to see it.");
    let applied: string | null = null, subject = line.student_id;
    if (input.resolution === "apply") {
      if (line.result === "duplicate") throw new WorkflowError("A transaction that was already imported can only be excluded.");
      const { rows: [record] } = await client.query<{ student_id: string; left: number }>(`SELECT f.student_id,f.amount_paise::float8 - ${reconciled("f")} AS left
        FROM fee_record f WHERE f.institution_id=$1 AND f.id=$2 AND f.state='approved' AND ${currentStudent("f.student_id")} FOR UPDATE OF f`,
      [scope.institution, input.record]);
      if (!record) throw new WorkflowError("Choose an approved fee of a current student.");
      if (line.student_id && record.student_id !== line.student_id) throw new WorkflowError("Choose a fee of the student this transaction names.");
      if (line.amount > record.left) throw new WorkflowError(`This amount is more than the ${feeRupees(record.left)} still due on that fee. Exclude it and settle the difference outside NEXUS.`);
      applied = input.record;
      subject = record.student_id;
    }
    await client.query(`UPDATE fee_import_line SET resolution=$4,applied_record_id=$5,resolution_reason=$6,resolved_by=$7,resolved_at=clock_timestamp()
      WHERE institution_id=$1 AND import_id=$2 AND line=$3`,
    [scope.institution, input.import, input.line, input.resolution === "apply" ? "applied" : "excluded", applied, input.reason, scope.account]);
    await audit(client, scope, input.import, `fee.line_${input.resolution === "apply" ? "applied" : "excluded"}`, input.line, subject ?? undefined);
  });
}

export type MyPayment = { paid_on: string; amount_paise: number; transaction_ref: string; fee: string };
/** A student's own reconciled payments, newest first. */
export async function myFeePayments(scope: Scope): Promise<MyPayment[]> {
  if (scope.role !== "student") return [];
  return (await db.query<MyPayment>(`SELECT to_char(l.paid_on,'YYYY-MM-DD') AS paid_on,l.amount_paise::float8 AS amount_paise,l.transaction_ref,f.label AS fee
    FROM fee_import_line l JOIN fee_record f ON (f.institution_id,f.id)=(l.institution_id,CASE WHEN l.result='matched' THEN l.fee_record_id ELSE l.applied_record_id END)
    WHERE l.institution_id=$1 AND f.student_id=$2 AND f.state='approved' AND (l.result='matched' OR l.resolution='applied') AND ${currentStudent("$2")}
    ORDER BY l.paid_on DESC,l.transaction_ref LIMIT 100`, [scope.institution, scope.account])).rows;
}
