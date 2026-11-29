import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { cohortProgress } from "./department";
import { ATTAIN_PERCENT } from "./outcomes";

// LE-003: approved academic indicators by cohort (term and section). Each indicator in the catalogue has one computation over
// current records; the office proposes which ones the principal tracks and their targets, and the principal approves the set.
// The definition is copied into each version, so the board always shows the wording that was approved.
export const indicatorCatalogue = {
  results_published: { label: "Results published", direction: "at_least",
    definition: "Share of submissions in the cohort's courses that have a published result." },
  average_score: { label: "Average score", direction: "at_least",
    definition: "Mean percentage of each submission's latest published result in the cohort's courses." },
  attendance: { label: "Attendance", direction: "at_least",
    definition: "Share of attendance marks that are present, using each conducted or published class's latest record." },
  below_line: { label: "Students below the attainment line", direction: "at_most",
    definition: `Share of students with published results whose average of their latest published results in a course is below ${ATTAIN_PERCENT}%, counted per student and course.` },
} as const;
export type IndicatorKey = keyof typeof indicatorCatalogue;
export const indicatorDirection = { at_least: "at least", at_most: "at most" } as const;
const keys = Object.keys(indicatorCatalogue) as [IndicatorKey, ...IndicatorKey[]];
const unavailable = () => new WorkflowError("This action is unavailable.");

async function holds(client: PoolClient, scope: Scope, role: Scope["role"]) {
  return scope.role === role && !!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount;
}

const proposeInput = z.object({ note: z.string().trim().max(500).optional(),
  indicators: z.array(z.object({ indicator: z.enum(keys), target: z.coerce.number().min(0).max(100) })).min(1).max(keys.length) });
/** The office proposes the next version of the indicator set, with a target for each indicator. */
export function proposeIndicators(scope: Scope, raw: unknown) {
  const input = proposeInput.parse(raw);
  if (new Set(input.indicators.map(i => i.indicator)).size !== input.indicators.length) throw new WorkflowError("Choose each indicator once.");
  return transaction(async client => {
    if (!(await holds(client, scope, "admin"))) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`cohort-indicators:${scope.institution}`]);
    const { rows: [head] } = await client.query<{ waiting: boolean; version: number }>(`SELECT coalesce(bool_or(state='proposed'),false) AS waiting,
      coalesce(max(version),0)+1 AS version FROM cohort_indicator_set WHERE institution_id=$1`, [scope.institution]);
    if (head.waiting) throw new WorkflowError("A proposal is already waiting for the principal.");
    const { rows: [set] } = await client.query<{ id: string }>(`INSERT INTO cohort_indicator_set (institution_id,version,note,proposed_by) VALUES ($1,$2,$3,$4) RETURNING id`,
      [scope.institution, head.version, input.note || null, scope.account]);
    for (const [n, i] of input.indicators.entries()) {
      const entry = indicatorCatalogue[i.indicator];
      await client.query(`INSERT INTO cohort_indicator (institution_id,set_id,indicator,position,definition,direction,target) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [scope.institution, set.id, i.indicator, n + 1, entry.definition, entry.direction, i.target]);
    }
    await audit(client, scope, set.id, "indicators.proposed", head.version);
    return set.id;
  });
}

const decideInput = z.object({ set: z.uuid(), decision: z.enum(["approved", "returned"]), reason: z.string().trim().min(1).max(500) });
/** The principal approves (replacing the approved set) or returns the waiting proposal, with a reason either way. */
export function decideIndicators(scope: Scope, raw: unknown) {
  const input = decideInput.parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "principal"))) throw unavailable();
    const { rows: [set] } = await client.query<{ state: string; version: number }>(
      "SELECT state,version FROM cohort_indicator_set WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.set]);
    if (!set) throw unavailable();
    if (set.state !== "proposed") throw new WorkflowError("This proposal is already decided.");
    if (input.decision === "approved")
      await client.query("UPDATE cohort_indicator_set SET state='replaced' WHERE institution_id=$1 AND state='approved'", [scope.institution]);
    await client.query("UPDATE cohort_indicator_set SET state=$3,decided_by=$4,decided_at=clock_timestamp(),reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.set, input.decision, scope.account, input.reason]);
    await audit(client, scope, input.set, `indicators.${input.decision}`, set.version);
  });
}

export type Indicator = { indicator: IndicatorKey; label: string; definition: string; direction: "at_least" | "at_most"; target: number };
export type IndicatorSet = { id: string; version: number; state: "proposed" | "approved" | "returned" | "replaced"; note: string | null; proposer: string;
  proposed_at: Date; decider: string | null; decided_at: Date | null; reason: string | null; indicators: Indicator[] };

/** Every version of the set, newest first, for the office and the principal. */
export async function indicatorSets(scope: Scope): Promise<IndicatorSet[]> {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  const { rows } = await db.query<Omit<IndicatorSet, "indicators"> & { indicators: Omit<Indicator, "label">[] }>(`SELECT s.id,s.version,s.state,s.note,pu.name AS proposer,
      s.proposed_at,du.name AS decider,s.decided_at,s.reason,
      coalesce((SELECT json_agg(json_build_object('indicator',i.indicator,'definition',i.definition,'direction',i.direction,'target',i.target::float8) ORDER BY i.position)
        FROM cohort_indicator i WHERE (i.institution_id,i.set_id)=(s.institution_id,s.id)),'[]') AS indicators
    FROM cohort_indicator_set s JOIN "user" pu ON pu.id=s.proposed_by LEFT JOIN "user" du ON du.id=s.decided_by
    WHERE s.institution_id=$1 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
    ORDER BY s.version DESC LIMIT 50`, [scope.institution, scope.account, scope.role]);
  return rows.map(s => ({ ...s, indicators: s.indicators.map(i => ({ ...i, label: indicatorCatalogue[i.indicator].label })) }));
}

export type CohortValue = { value: number | null; meets: boolean | null };
export type CohortRow = { term: string; section: string; students: number; values: Partial<Record<IndicatorKey, CohortValue>> };
const pct = (part: number, whole: number) => whole ? Math.round(1000 * part / whole) / 10 : null;

/** LE-003: the principal's cohort board — only the approved indicators, each against its target. */
export async function cohortIndicators(scope: Scope): Promise<{ set: IndicatorSet | null; rows: CohortRow[] }> {
  if (scope.role !== "principal") return { set: null, rows: [] };
  const [cohorts, sets, below] = await Promise.all([cohortProgress(scope), indicatorSets(scope), db.query<{ term: string; section: string; assessed: number; below: number }>(`
    WITH latest AS (SELECT DISTINCT ON (g.submission_id) a.offering_id,sub.student_id,g.marks,a.max_marks FROM grade g
      JOIN submission sub ON (sub.institution_id,sub.id)=(g.institution_id,g.submission_id)
      JOIN assignment a ON (a.institution_id,a.id)=(sub.institution_id,sub.assignment_id)
      WHERE g.institution_id=$1 AND g.published_at IS NOT NULL ORDER BY g.submission_id,g.revision DESC),
    means AS (SELECT l.offering_id,l.student_id,100.0*sum(l.marks)/nullif(sum(l.max_marks),0) AS mean FROM latest l GROUP BY l.offering_id,l.student_id)
    SELECT t.name AS term,s.name AS section,count(*)::int AS assessed,count(*) FILTER (WHERE m.mean < ${ATTAIN_PERCENT})::int AS below
    FROM means m JOIN offering o ON (o.institution_id,o.id)=($1,m.offering_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE m.mean IS NOT NULL AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL)
    GROUP BY t.name,s.name`, [scope.institution, scope.account])]);
  const set = sets.find(s => s.state === "approved") ?? null;
  const rows = cohorts.map(c => {
    const b = below.rows.find(r => r.term === c.term && r.section === c.section);
    const measured: Record<IndicatorKey, number | null> = { results_published: pct(c.results, c.submissions), average_score: c.score,
      attendance: pct(c.present, c.marked), below_line: b ? pct(b.below, b.assessed) : null };
    const values: CohortRow["values"] = {};
    for (const i of set?.indicators ?? []) {
      const value = measured[i.indicator];
      values[i.indicator] = { value, meets: value === null ? null : i.direction === "at_least" ? value >= i.target : value <= i.target };
    }
    return { term: c.term, section: c.section, students: c.students, values };
  });
  return { set, rows };
}
