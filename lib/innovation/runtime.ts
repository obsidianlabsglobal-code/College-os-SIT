import { z } from "zod";
import { audit, WorkflowError } from "../assignments";
import { db, transaction } from "../db";
import type { Role, Scope } from "../scope";
import { experiments } from "./index";
import type { ExperimentContext, ExperimentResult } from "./types";

// Invention lab runtime: run a measurement, record a human decision, manage opt-in. Results are aggregate only.
const unavailable = () => new WorkflowError("This experiment is unavailable in this workspace.");
export const deciders: readonly Role[] = ["admin", "principal"];
export const labLimits = { actorPerHour: 30, maxTools: 12 } as const;

const metric = z.object({ value: z.number().finite().nullable(), unit: z.string().max(40), detail: z.string().max(300) }).strict();
const item = z.object({ title: z.string().max(300), detail: z.string().max(600), href: z.string().regex(/^\/(?![\/\\])/).max(400).optional(), source: z.string().max(200) }).strict();
const resultSchema = z.object({
  summary: z.string().min(1).max(600),
  comparisons: z.array(z.object({ measure: z.string().min(1).max(160), baseline: metric, prototype: metric, better: z.enum(["higher", "lower"]) }).strict()).max(12),
  guardrails: z.array(z.object({ label: z.string().min(1).max(160), ok: z.boolean().nullable(), detail: z.string().max(400) }).strict()).max(12),
  sections: z.array(z.object({ heading: z.string().min(1).max(120), items: z.array(item).max(40), empty: z.string().max(300).optional() }).strict()).max(8),
  sampleSize: z.number().int().min(0),
  limits: z.array(z.string().min(1).max(400)).max(10),
  needsModel: z.string().max(300).optional(),
  visual: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("river"), title: z.string().min(1).max(120), note: z.string().max(400), strongLabel: z.string().max(80).optional(),
      flows: z.array(z.object({ from: z.string().min(1).max(80), to: z.string().min(1).max(80), value: z.number().finite().min(0),
        strong: z.number().finite().min(0).optional() }).strict()).max(24) }).strict(),
    z.object({ kind: z.literal("funnel"), title: z.string().min(1).max(120), note: z.string().max(400),
      stages: z.array(z.object({ label: z.string().min(1).max(80), value: z.number().finite().min(0) }).strict()).max(8) }).strict(),
    z.object({ kind: z.literal("network"), title: z.string().min(1).max(120), note: z.string().max(400),
      nodes: z.array(z.object({ id: z.string().min(1).max(80), label: z.string().min(1).max(120), group: z.string().min(1).max(40) }).strict()).max(40),
      links: z.array(z.object({ from: z.string().min(1).max(80), to: z.string().min(1).max(80), value: z.number().finite().min(0), detail: z.string().max(200) }).strict()).max(80) }).strict(),
    z.object({ kind: z.literal("loop"), title: z.string().min(1).max(120), note: z.string().max(400),
      steps: z.array(z.object({ label: z.string().min(1).max(60), value: z.string().max(120) }).strict()).min(3).max(5) }).strict(),
  ]).optional(),
}).strict();

export function experimentsFor(role: Role) {
  return experiments.filter(item => (item.roles as readonly string[]).includes(role) || (item.participation?.roles as readonly string[] | undefined)?.includes(role));
}
export function findExperiment(key: string) {
  return experiments.find(item => item.key === key || item.id === key) ?? null;
}
const canMeasure = (scope: Scope, id: string) => {
  const found = findExperiment(id);
  return found && (found.roles as readonly string[]).includes(scope.role) ? found : null;
};

async function timezoneOf(scope: Scope) {
  const { rows: [row] } = await db.query<{ timezone: string }>(
    `SELECT i.timezone FROM membership m JOIN institution i ON i.id=m.institution_id
     WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL LIMIT 1`, [scope.institution, scope.account, scope.role]);
  return row?.timezone ?? null;
}

const clean = (raw: unknown) => Object.fromEntries(Object.entries((raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>)
  .filter(([, value]) => value !== "" && value !== undefined && value !== null).map(([key, value]) => [key, typeof value === "string" ? value.trim() : value]));

export async function runExperiment(scope: Scope, key: string, raw: unknown) {
  const experiment = canMeasure(scope, key);
  if (!experiment) throw unavailable();
  const timezone = await timezoneOf(scope);
  if (!timezone) throw unavailable();
  const input = experiment.input.parse(clean(raw));
  const { rows: [count] } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM innovation_measurement
    WHERE institution_id=$1 AND actor_id=$2 AND created_at > clock_timestamp()-interval '1 hour'`, [scope.institution, scope.account]);
  if (count.n >= labLimits.actorPerHour) throw new WorkflowError("The measurement limit for this hour has been reached. Try again later.");
  const tools: string[] = [];
  const declared = new Set(experiment.tools);
  const context: ExperimentContext = {
    scope, timezone,
    async call(tool, run) {
      if (!declared.has(tool)) throw new Error(`Undeclared experiment tool ${tool}`);
      if (tools.length >= labLimits.maxTools) throw new WorkflowError("This experiment reached its reader limit.");
      tools.push(tool);
      return run();
    },
    async participants() {
      return (await db.query<{ account: string; role: Role }>(
        `SELECT p.account_id AS account,p.role FROM innovation_participation p
         JOIN membership m ON (m.institution_id,m.account_id,m.role)=(p.institution_id,p.account_id,p.role) AND m.ended_at IS NULL
         WHERE p.institution_id=$1 AND p.experiment=$2 AND p.withdrawn_at IS NULL ORDER BY p.account_id`, [scope.institution, experiment.id])).rows;
    },
  };
  const result: ExperimentResult = resultSchema.parse(await experiment.measure(context, input));
  return transaction(async client => {
    const member = await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw unavailable();
    const { rows: [saved] } = await client.query<{ id: string }>(
      `INSERT INTO innovation_measurement (institution_id,experiment,experiment_version,actor_id,actor_role,input,result,sample_size,tools)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [scope.institution, experiment.id, experiment.version, scope.account, scope.role, input, result, result.sampleSize, tools]);
    await audit(client, scope, saved.id, "innovation.measured");
    return saved.id;
  });
}

type Row = { id: string; experiment: string; experiment_version: number; actor_role: string; input: Record<string, unknown>; result: ExperimentResult;
  sample_size: number; tools: string[]; created_at: Date; decision: string | null; reason: string | null; decided_at: Date | null };
const select = `SELECT m.id,m.experiment,m.experiment_version,m.actor_role,m.input,m.result,m.sample_size,m.tools,m.created_at,
  d.decision,d.reason,d.decided_at FROM innovation_measurement m
  LEFT JOIN innovation_decision d ON (d.institution_id,d.measurement_id)=(m.institution_id,m.id)
  WHERE m.institution_id=$1 AND EXISTS (SELECT 1 FROM membership x WHERE (x.institution_id,x.account_id,x.role)=($1,$2,$3) AND x.ended_at IS NULL)
    AND ($3 IN ('admin','principal') OR (m.actor_id=$2 AND m.actor_role=$3))`;

// The office and principal see every measurement in their institution. Anyone else (a department head or teacher, whose
// measurements are scoped to their own department or courses) sees only their own, so no one reads another unit's figures.
export async function measurements(scope: Scope, key: string, limit = 10) {
  const experiment = canMeasure(scope, key);
  if (!experiment) return [];
  return (await db.query<Row>(`${select} AND m.experiment=$4 ORDER BY m.created_at DESC LIMIT $5`,
    [scope.institution, scope.account, scope.role, experiment.id, Math.min(limit, 30)])).rows;
}
export async function measurement(scope: Scope, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const { rows: [row] } = await db.query<Row>(`${select} AND m.id=$4`, [scope.institution, scope.account, scope.role, id]);
  return row && canMeasure(scope, row.experiment) ? row : null;
}

export async function decideExperiment(scope: Scope, id: string, raw: unknown) {
  if (!deciders.includes(scope.role)) throw unavailable();
  const input = z.object({ decision: z.enum(["retain", "revise", "stop"]), reason: z.string().trim().min(5, "Give the reason in a few words.").max(1000) }).strict().parse(raw);
  return transaction(async client => {
    const member = await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw unavailable();
    const { rows: [found] } = await client.query<{ experiment: string }>("SELECT experiment FROM innovation_measurement WHERE (institution_id,id)=($1,$2)",
      [scope.institution, z.uuid().parse(id)]);
    if (!found || !canMeasure(scope, found.experiment)) throw unavailable();
    const saved = await client.query(`INSERT INTO innovation_decision (institution_id,measurement_id,experiment,decision,reason,decided_by)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`, [scope.institution, id, found.experiment, input.decision, input.reason, scope.account]);
    if (!saved.rowCount) throw new WorkflowError("A decision is already recorded for this measurement.");
    await audit(client, scope, saved.rows[0].id, `innovation.${input.decision}`);
    return saved.rows[0].id as string;
  });
}

export async function participation(scope: Scope, key: string) {
  const experiment = findExperiment(key);
  if (!experiment?.participation || !(experiment.participation.roles as readonly string[]).includes(scope.role)) return null;
  const { rows: [row] } = await db.query<{ opted_in_at: Date; withdrawn_at: Date | null }>(
    "SELECT opted_in_at,withdrawn_at FROM innovation_participation WHERE (institution_id,experiment,account_id,role)=($1,$2,$3,$4)",
    [scope.institution, experiment.id, scope.account, scope.role]);
  return { active: Boolean(row && !row.withdrawn_at), since: row?.opted_in_at ?? null };
}

export async function setParticipation(scope: Scope, key: string, join: boolean) {
  const experiment = findExperiment(key);
  if (!experiment?.participation || !(experiment.participation.roles as readonly string[]).includes(scope.role)) throw unavailable();
  await transaction(async client => {
    const member = await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw unavailable();
    await client.query(join
      ? `INSERT INTO innovation_participation (institution_id,experiment,account_id,role) VALUES ($1,$2,$3,$4)
         ON CONFLICT (institution_id,experiment,account_id,role) DO UPDATE SET opted_in_at=clock_timestamp(),withdrawn_at=NULL`
      : `UPDATE innovation_participation SET withdrawn_at=clock_timestamp() WHERE (institution_id,experiment,account_id,role)=($1,$2,$3,$4) AND withdrawn_at IS NULL`,
      [scope.institution, experiment.id, scope.account, scope.role]);
    // Audit entity: the account's own id is text, so the audit row carries a fresh id and the subject.
    await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,gen_random_uuid(),$3)",
      [scope.institution, scope.account, `innovation.${join ? "joined" : "withdrew"}.${experiment.id}`]);
  });
}
