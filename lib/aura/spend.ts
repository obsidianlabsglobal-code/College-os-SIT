import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { STALE } from "../workflow-error";
import { db, transaction } from "../db";
import type { Scope } from "../scope";

// AI-010 cost management. Three ledgers already record AURA model spend: chat requests (aura_model_call, by purpose),
// the fixed-topic tutor (aura_tutor_usage) and catalog agent model calls (aura_usage_reservation, db/237). This file
//  - maps each ledger row to one AI feature,
//  - enforces office-set daily and monthly limits per institution, for all features together and for each feature,
//    before any paid call is admitted (a call that would pass a limit is refused, never trimmed),
//  - reserves and settles catalog agent spend (worst case first, reported usage after; unknown outcomes stay reserved),
//  - reconciles recorded usage with a fictional provider usage statement the office pastes in, by provider request ID,
//    and keeps every difference open until the office records a review note.
// Amounts are integer millionths of a US dollar. Nothing here calls a provider.

export const spendFeatures = {
  event_suggestions: "Club event suggestions",
  request_interpretation: "Understanding typed requests",
  study_tutor: "Study tutor explanations",
  knowledge_assistant: "Institutional knowledge assistant",
  faculty_workflow: "Assignment drafting for teachers",
  catalog_agents: "Other AURA agents",
} as const;
export type SpendFeature = keyof typeof spendFeatures;
export const capTargets = { all: "All AI features together", ...spendFeatures } as const;
export type CapTarget = keyof typeof capTargets;
export const periods = { day: "Per day", month: "Per month" } as const;
const featureKeys = Object.keys(spendFeatures) as [SpendFeature, ...SpendFeature[]];
const targetKeys = Object.keys(capTargets) as [CapTarget, ...CapTarget[]];

export function featureForAgent(agent: string): SpendFeature {
  return agent === "AI-005" ? "event_suggestions" : agent === "AI-017" ? "knowledge_assistant" : agent === "AI-018" ? "faculty_workflow" : "catalog_agents";
}

export const usd = (micros: number | string) => `US$${(Number(micros) / 1_000_000).toFixed(Number(micros) % 10_000 ? 4 : 2)}`;
const toMicros = (value: number) => Math.round(value * 1_000_000);

// Every recorded call, normalised. `known` is false while the provider's charge is unknown (reserved, timed out).
const ledgerRows = `
  SELECT 'request'::text AS ledger, c.request_id::text||':'||c.sequence AS ref,
    CASE c.purpose WHEN 'plan_event' THEN 'event_suggestions' ELSE 'request_interpretation' END AS feature,
    c.created_at, COALESCE(c.cost_micros,c.reserved_micros) AS micros, c.status IN ('succeeded','failed') AS known,
    c.provider_request_id, c.input_tokens, c.output_tokens
  FROM aura_model_call c WHERE c.institution_id=$1
  UNION ALL
  SELECT 'tutor', u.id::text, 'study_tutor', u.created_at, u.budget_microusd, u.state='answered', u.provider_request, u.input_tokens, u.output_tokens
  FROM aura_tutor_usage u WHERE u.institution_id=$1
  UNION ALL
  SELECT 'agent', r.id::text, r.feature, r.created_at, COALESCE(r.cost_micros,r.reserved_micros), r.state IN ('settled','failed'),
    r.provider_request_id, r.input_tokens, r.output_tokens
  FROM aura_usage_reservation r WHERE r.institution_id=$1`;
const periodStart = (period: "day" | "month") => `(date_trunc('${period}',clock_timestamp() AT TIME ZONE i.timezone) AT TIME ZONE i.timezone)`;

/**
 * Why a reservation of `reserve` for `feature` would pass one of the institution's limits, or null when it fits.
 * Takes the shared AURA spend lock, so callers check and insert their reservation in the same transaction.
 */
export async function capDenial(client: PoolClient, institution: string, feature: SpendFeature, reserve: number) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('aura-spend',0))");
  const { rows } = await client.query<{ feature: CapTarget; period: "day" | "month"; cap_micros: string; spent: string }>(
    `SELECT k.feature,k.period,k.cap_micros,
       (SELECT COALESCE(sum(l.micros),0) FROM (${ledgerRows}) l
         WHERE (k.feature='all' OR l.feature=k.feature)
           AND l.created_at >= CASE k.period WHEN 'day' THEN ${periodStart("day")} ELSE ${periodStart("month")} END) AS spent
     FROM aura_spend_cap k JOIN institution i ON i.id=k.institution_id
     WHERE k.institution_id=$1 AND k.feature IN ('all',$2) ORDER BY k.feature='all',k.period`, [institution, feature]);
  const over = rows.find(row => Number(row.spent) + reserve > Number(row.cap_micros));
  if (!over) return null;
  const what = over.feature === "all" ? "all AI features" : spendFeatures[over.feature as SpendFeature].toLowerCase();
  return `This would pass the office's ${over.period === "day" ? "daily" : "monthly"} AI spending limit for ${what}.`;
}

const reservationInput = z.object({
  feature: z.enum(featureKeys), operation: z.string().min(1).max(100), model: z.string().min(1).max(100),
  reserveMicros: z.number().int().min(1).max(1_000_000_000),
}).strict();

/** Reserves worst-case spend for one paid call, under the institution's limits. Repeating an operation is refused. */
export async function reserveFeatureSpend(scope: Scope, raw: z.input<typeof reservationInput>): Promise<{ id: string } | { denied: string }> {
  const input = reservationInput.parse(raw);
  return transaction(async client => {
    const member = await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw new WorkflowError(STALE);
    const denied = await capDenial(client, scope.institution, input.feature, input.reserveMicros);
    if (denied) return { denied };
    const { rows: [row] } = await client.query<{ id: string }>(
      `INSERT INTO aura_usage_reservation (institution_id,actor_id,feature,operation,model,reserved_micros) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (institution_id,actor_id,operation) DO NOTHING RETURNING id`,
      [scope.institution, scope.account, input.feature, input.operation, input.model, input.reserveMicros]);
    if (!row) return { denied: "This request was already submitted." };
    return { id: row.id };
  });
}

const settlement = z.object({
  state: z.enum(["settled", "failed", "indeterminate"]),
  inputTokens: z.number().int().min(0).max(10_000_000).optional(), outputTokens: z.number().int().min(0).max(10_000_000).optional(),
  costMicros: z.number().int().min(0).max(1_000_000_000).optional(),
  providerRequestId: z.string().regex(/^[A-Za-z0-9_.:-]{3,120}$/).optional(),
}).strict();

/** Replaces a reservation with reported usage. An indeterminate outcome keeps the reserved amount as spent. */
export async function settleFeatureSpend(scope: Scope, id: string, raw: z.input<typeof settlement>) {
  const outcome = settlement.parse(raw);
  const cost = outcome.state === "indeterminate" ? null : outcome.costMicros ?? (outcome.state === "failed" ? 0 : null);
  const { rowCount } = await db.query(
    `UPDATE aura_usage_reservation SET state=$3,cost_micros=CASE WHEN $3='settled' THEN COALESCE($4,reserved_micros) ELSE $4 END,
       input_tokens=$5,output_tokens=$6,provider_request_id=$7,settled_at=clock_timestamp()
     WHERE (institution_id,id,actor_id)=($1,$2,$8) AND state='reserved'`,
    [scope.institution, z.uuid().parse(id), outcome.state, cost, outcome.inputTokens ?? null, outcome.outputTokens ?? null,
      outcome.providerRequestId ?? null, scope.account]);
  return rowCount === 1;
}

// ---- Office and principal views ----

const officeOnly = (scope: Scope) => { if (scope.role !== "admin") throw new WorkflowError("Only the office can change AI spending."); };
async function lockOffice(client: PoolClient, scope: Scope) {
  officeOnly(scope);
  const member = await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,'admin') AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (!member.rowCount) throw new WorkflowError("Only the office can change AI spending.");
}
const reader = `EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.role IN ('admin','principal') AND m.ended_at IS NULL)`;

export type SpendOverview = {
  caps: { feature: CapTarget; label: string; period: "day" | "month"; cap_micros: number; spent_micros: number; set_at: Date }[];
  features: { feature: SpendFeature; label: string; today_micros: number; month_micros: number; calls_month: number; unknown_month: number }[];
  unknownCharges: number;
};

/** Office and principal: limits with what has been spent against them, and this month's spend per feature. */
export async function spendOverview(scope: Scope): Promise<SpendOverview | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const args = [scope.institution, scope.account, scope.role];
  const { rowCount } = await db.query(`SELECT 1 WHERE ${reader}`, args);
  if (!rowCount) return null;
  const [caps, features] = await Promise.all([
    db.query<{ feature: CapTarget; period: "day" | "month"; cap_micros: string; spent: string; set_at: Date }>(
      `SELECT k.feature,k.period,k.cap_micros,k.set_at,
         (SELECT COALESCE(sum(l.micros),0) FROM (${ledgerRows}) l WHERE (k.feature='all' OR l.feature=k.feature)
           AND l.created_at >= CASE k.period WHEN 'day' THEN ${periodStart("day")} ELSE ${periodStart("month")} END) AS spent
       FROM aura_spend_cap k JOIN institution i ON i.id=k.institution_id WHERE k.institution_id=$1 AND ${reader} ORDER BY k.feature<>'all',k.feature,k.period`, args),
    db.query<{ feature: SpendFeature; today: string; month: string; calls: number; unknown: number }>(
      `SELECT l.feature,COALESCE(sum(l.micros) FILTER (WHERE l.created_at >= ${periodStart("day")}),0) AS today,COALESCE(sum(l.micros),0) AS month,
         count(*)::int AS calls,count(*) FILTER (WHERE NOT l.known)::int AS unknown
       FROM (${ledgerRows}) l JOIN institution i ON i.id=$1 WHERE l.created_at >= ${periodStart("month")} AND ${reader} GROUP BY l.feature`, args),
  ]);
  const byFeature = new Map(features.rows.map(row => [row.feature, row]));
  return {
    caps: caps.rows.map(row => ({ feature: row.feature, label: capTargets[row.feature], period: row.period, cap_micros: Number(row.cap_micros),
      spent_micros: Number(row.spent), set_at: row.set_at })),
    features: featureKeys.map(feature => {
      const row = byFeature.get(feature);
      return { feature, label: spendFeatures[feature], today_micros: Number(row?.today ?? 0), month_micros: Number(row?.month ?? 0),
        calls_month: row?.calls ?? 0, unknown_month: row?.unknown ?? 0 };
    }),
    unknownCharges: features.rows.reduce((sum, row) => sum + row.unknown, 0),
  };
}

const capInput = z.object({
  feature: z.enum(targetKeys), period: z.enum(["day", "month"]),
  usd: z.coerce.number({ message: "Enter the limit in US dollars." }).min(0.000001, "Enter a limit above zero.").max(1000, "Enter a limit of at most US$1000."),
}).strict();

/** Office: sets or changes one limit. */
export async function setSpendCap(scope: Scope, raw: unknown) {
  const input = capInput.parse(raw);
  return transaction(async client => {
    await lockOffice(client, scope);
    await client.query(`INSERT INTO aura_spend_cap (institution_id,feature,period,cap_micros,set_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (institution_id,feature,period) DO UPDATE SET cap_micros=EXCLUDED.cap_micros,set_by=EXCLUDED.set_by,set_at=clock_timestamp()`,
      [scope.institution, input.feature, input.period, toMicros(input.usd), scope.account]);
    await audit(client, scope, scope.institution, "aura.spend_cap_set");
  });
}

/** Office: removes one limit. */
export async function removeSpendCap(scope: Scope, raw: unknown) {
  const input = capInput.pick({ feature: true, period: true }).strict().parse(raw);
  return transaction(async client => {
    await lockOffice(client, scope);
    const { rowCount } = await client.query("DELETE FROM aura_spend_cap WHERE (institution_id,feature,period)=($1,$2,$3)", [scope.institution, input.feature, input.period]);
    if (!rowCount) throw new WorkflowError("That limit is not set.");
    await audit(client, scope, scope.institution, "aura.spend_cap_removed");
  });
}

// ---- Provider statement reconciliation ----

export const statementHeader = "request_id,date,model,input_tokens,output_tokens,amount_usd";
const statementInput = z.object({
  reference: z.string().trim().min(1, "Enter the statement reference.").max(80),
  provider: z.string().trim().min(1, "Enter the provider name.").max(60),
  from: z.iso.date({ message: "Enter the first day the statement covers." }), to: z.iso.date({ message: "Enter the last day the statement covers." }),
  csv: z.string().trim().min(1, "Paste the statement lines.").max(400_000),
}).strict().refine(value => value.from <= value.to && (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000 <= 92,
  "Choose a statement period of at most 92 days.");

type Line = { line: number; request: string; date: string; model: string; input: number; output: number; micros: number };
/** Parses the fictional provider statement format. Every problem names its line. */
export function parseStatement(csv: string, from: string, to: string): Line[] {
  const rows = csv.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  if (rows[0]?.toLowerCase().replace(/\s+/g, "") !== statementHeader) throw new WorkflowError(`The first line must be the column names: ${statementHeader}`);
  const body = rows.slice(1);
  if (!body.length) throw new WorkflowError("The statement has no usage lines.");
  if (body.length > 2000) throw new WorkflowError("A statement can have at most 2000 usage lines.");
  return body.map((row, index) => {
    const line = index + 1;
    const cells = row.split(",").map(cell => cell.trim());
    const fail = (why: string) => new WorkflowError(`Usage line ${line}: ${why}`);
    if (cells.length !== 6) throw fail("it needs six values separated by commas.");
    const [request, date, model, input, output, amount] = cells;
    if (!/^[A-Za-z0-9_.:-]{3,120}$/.test(request)) throw fail("the request ID is not valid.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw fail("the date must look like 2026-11-28.");
    if (date < from || date > to) throw fail("the date is outside the statement period.");
    if (!/^[A-Za-z0-9.:-]{1,100}$/.test(model)) throw fail("the model name is not valid.");
    if (!/^\d{1,9}$/.test(input) || !/^\d{1,9}$/.test(output)) throw fail("token counts must be whole numbers.");
    if (!/^\d{1,4}(\.\d{1,6})?$/.test(amount)) throw fail("the amount must be in US dollars with at most six decimal places.");
    return { line, request, date, model, input: Number(input), output: Number(output), micros: toMicros(Number(amount)) };
  });
}

type Recorded = { ledger: "request" | "tutor" | "agent"; ref: string; feature: SpendFeature; created_at: Date; micros: string; known: boolean;
  provider_request_id: string | null; input_tokens: number | null; output_tokens: number | null };
type Item = { kind: string; feature?: SpendFeature; ledger?: string; ref?: string; request?: string; line?: number; at?: Date;
  recorded?: number; billed?: number; recordedTokens?: number; billedTokens?: number };

/** Compares statement lines with recorded calls in the period. Pure, so tests can check every difference kind. */
export function reconcile(lines: Line[], recorded: Recorded[]): Item[] {
  const byRequest = new Map(recorded.filter(row => row.provider_request_id).map(row => [row.provider_request_id!, row]));
  const seen = new Set<string>(), items: Item[] = [];
  for (const line of lines) {
    const base = { request: line.request, line: line.line, billed: line.micros, billedTokens: line.input + line.output };
    if (seen.has(line.request)) { items.push({ kind: "duplicate_line", ...base }); continue; }
    seen.add(line.request);
    const row = byRequest.get(line.request);
    if (!row) { items.push({ kind: "not_recorded", ...base }); continue; }
    const tokens = row.input_tokens === null || row.output_tokens === null ? null : row.input_tokens + row.output_tokens;
    const kind = Number(row.micros) !== line.micros ? "amount_differs" : tokens !== null && tokens !== line.input + line.output ? "tokens_differ" : "matched";
    items.push({ kind, ...base, feature: row.feature, ledger: row.ledger, ref: row.ref, at: row.created_at, recorded: Number(row.micros), recordedTokens: tokens ?? undefined });
  }
  for (const row of recorded) {
    const common = { feature: row.feature, ledger: row.ledger, ref: row.ref, at: row.created_at, recorded: Number(row.micros) };
    if (!row.provider_request_id) { if (!row.known) items.push({ kind: "unconfirmed", ...common }); continue; }
    if (!seen.has(row.provider_request_id) && Number(row.micros) > 0) items.push({ kind: "not_billed", ...common, request: row.provider_request_id });
  }
  return items;
}

/** Office: imports a fictional provider usage statement and reconciles it with what NEXUS recorded for the period. */
export async function importStatement(scope: Scope, raw: unknown) {
  const input = statementInput.parse(raw);
  const lines = parseStatement(input.csv, input.from, input.to);
  return transaction(async client => {
    await lockOffice(client, scope);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('aura-spend',0))");
    const { rows: recorded } = await client.query<Recorded>(
      `SELECT l.* FROM (${ledgerRows}) l JOIN institution i ON i.id=$1
       WHERE l.created_at >= ($2::date)::timestamp AT TIME ZONE i.timezone AND l.created_at < ($3::date+1)::timestamp AT TIME ZONE i.timezone
       ORDER BY l.created_at,l.ref`, [scope.institution, input.from, input.to]);
    const items = reconcile(lines, recorded);
    const billed = lines.reduce((sum, line) => sum + line.micros, 0), recordedTotal = recorded.reduce((sum, row) => sum + Number(row.micros), 0);
    const open = items.some(item => item.kind !== "matched");
    const { rows: [statement] } = await client.query<{ id: string }>(
      `INSERT INTO aura_provider_statement (institution_id,reference,provider,period_from,period_to,imported_by,line_count,billed_micros,recorded_micros,
         state,reconciled_by,reconciled_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (institution_id,reference) DO NOTHING RETURNING id`,
      [scope.institution, input.reference, input.provider, input.from, input.to, scope.account, lines.length, billed, recordedTotal,
        open ? "open" : "reconciled", open ? null : scope.account, open ? null : new Date()]);
    if (!statement) throw new WorkflowError("A statement with this reference was already imported.");
    for (const line of lines) await client.query(
      `INSERT INTO aura_statement_line (institution_id,statement_id,line,provider_request_id,occurred_on,model,input_tokens,output_tokens,billed_micros)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [scope.institution, statement.id, line.line, line.request, line.date, line.model, line.input, line.output, line.micros]);
    for (const [index, item] of items.entries()) await client.query(
      `INSERT INTO aura_reconciliation_item (institution_id,statement_id,sequence,kind,feature,ledger,record_ref,provider_request_id,line,occurred_at,
         recorded_micros,billed_micros,recorded_tokens,billed_tokens,review_state) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [scope.institution, statement.id, index + 1, item.kind, item.feature ?? null, item.ledger ?? null, item.ref ?? null, item.request ?? null,
        item.line ?? null, item.at ?? null, item.recorded ?? null, item.billed ?? null, item.recordedTokens ?? null, item.billedTokens ?? null,
        item.kind === "matched" ? "none" : "open"]);
    await audit(client, scope, statement.id, "aura.provider_statement_imported");
    return statement.id;
  });
}

export const differenceLabels: Record<string, string> = {
  matched: "Matches", amount_differs: "Amount differs", tokens_differ: "Token count differs", not_recorded: "Billed but not recorded in NEXUS",
  not_billed: "Recorded but not on the statement", unconfirmed: "Charge unknown in NEXUS", duplicate_line: "Repeated on the statement",
};
export type StatementSummary = { id: string; reference: string; provider: string; period_from: string; period_to: string; imported_at: Date;
  line_count: number; billed_micros: string; recorded_micros: string; state: "open" | "reconciled"; open_items: number; matched: number; differences: number };
export type ReconciliationItem = { sequence: number; kind: string; feature: SpendFeature | null; provider_request_id: string | null; line: number | null;
  occurred_at: Date | null; recorded_micros: string | null; billed_micros: string | null; recorded_tokens: number | null; billed_tokens: number | null;
  review_state: "none" | "open" | "reviewed"; review_note: string | null; reviewer: string | null; reviewed_at: Date | null };

const statementColumns = `s.id,s.reference,s.provider,to_char(s.period_from,'YYYY-MM-DD') AS period_from,to_char(s.period_to,'YYYY-MM-DD') AS period_to,
  s.imported_at,s.line_count,s.billed_micros,s.recorded_micros,s.state,
  (SELECT count(*)::int FROM aura_reconciliation_item x WHERE (x.institution_id,x.statement_id)=(s.institution_id,s.id) AND x.review_state='open') AS open_items,
  (SELECT count(*)::int FROM aura_reconciliation_item x WHERE (x.institution_id,x.statement_id)=(s.institution_id,s.id) AND x.kind='matched') AS matched,
  (SELECT count(*)::int FROM aura_reconciliation_item x WHERE (x.institution_id,x.statement_id)=(s.institution_id,s.id) AND x.kind<>'matched') AS differences`;

export async function statements(scope: Scope): Promise<StatementSummary[]> {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<StatementSummary>(`SELECT ${statementColumns} FROM aura_provider_statement s WHERE s.institution_id=$1 AND ${reader}
    ORDER BY s.imported_at DESC,s.id LIMIT 24`, [scope.institution, scope.account, scope.role])).rows;
}

export async function statement(scope: Scope, id: string) {
  if ((scope.role !== "admin" && scope.role !== "principal") || !z.uuid().safeParse(id).success) return null;
  const args = [scope.institution, scope.account, scope.role, id];
  const { rows: [summary] } = await db.query<StatementSummary>(`SELECT ${statementColumns} FROM aura_provider_statement s WHERE s.institution_id=$1 AND s.id=$4 AND ${reader}`, args);
  if (!summary) return null;
  const { rows: items } = await db.query<ReconciliationItem>(`SELECT x.sequence,x.kind,x.feature,x.provider_request_id,x.line,x.occurred_at,x.recorded_micros,x.billed_micros,
      x.recorded_tokens,x.billed_tokens,x.review_state,x.review_note,u.name AS reviewer,x.reviewed_at
    FROM aura_reconciliation_item x LEFT JOIN "user" u ON u.id=x.reviewed_by WHERE x.institution_id=$1 AND x.statement_id=$2
    ORDER BY x.review_state='none',x.review_state='reviewed',x.sequence LIMIT 500`, [scope.institution, id]);
  return { ...summary, items };
}

const reviewInput = z.object({
  statement: z.uuid(), sequence: z.coerce.number().int().min(1).max(6000),
  note: z.string().trim().min(3, "Write a short review note.").max(500),
}).strict();

/** Office: records why a difference is acceptable or what was done about it. The last review closes the statement. */
export async function reviewDifference(scope: Scope, raw: unknown) {
  const input = reviewInput.parse(raw);
  return transaction(async client => {
    await lockOffice(client, scope);
    const { rows: [item] } = await client.query<{ review_state: string }>(
      "SELECT review_state FROM aura_reconciliation_item WHERE (institution_id,statement_id,sequence)=($1,$2,$3) FOR UPDATE",
      [scope.institution, input.statement, input.sequence]);
    if (!item) throw new WorkflowError("This difference is unavailable.");
    if (item.review_state !== "open") throw new WorkflowError("This difference has already been reviewed.");
    await client.query(`UPDATE aura_reconciliation_item SET review_state='reviewed',review_note=$4,reviewed_by=$5,reviewed_at=clock_timestamp()
      WHERE (institution_id,statement_id,sequence)=($1,$2,$3)`, [scope.institution, input.statement, input.sequence, input.note, scope.account]);
    const { rows: [left] } = await client.query<{ open: number }>(
      "SELECT count(*)::int AS open FROM aura_reconciliation_item WHERE (institution_id,statement_id)=($1,$2) AND review_state='open'", [scope.institution, input.statement]);
    if (!left.open) await client.query(`UPDATE aura_provider_statement SET state='reconciled',reconciled_by=$3,reconciled_at=clock_timestamp()
      WHERE (institution_id,id)=($1,$2) AND state='open'`, [scope.institution, input.statement, scope.account]);
    await audit(client, scope, input.statement, left.open ? "aura.statement_difference_reviewed" : "aura.provider_statement_reconciled");
    return { reconciled: !left.open };
  });
}
