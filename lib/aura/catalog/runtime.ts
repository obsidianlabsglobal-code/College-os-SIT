import { z } from "zod";
import { audit, WorkflowError } from "../../assignments";
import { db, transaction } from "../../db";
import type { Scope } from "../../scope";
import { catalog } from "./index";
import type { AgentContext, AgentDraft, AgentGenerated, AgentPreview, ModelPort } from "./types";

// AURA catalog runtime. Run states:
//   answered                                   (read-only agent; preview returned)
//   awaiting_confirmation -> confirming -> confirmed | awaiting_confirmation (save failed, nothing recorded)
//   awaiting_confirmation -> cancelled
// A preview is shown only to its owner, in the same workspace, while their membership is active and the run is
// less than 30 minutes old. Older runs show what ran and what was saved, never the copied records.

export const catalogLimits = { actorPerHour: 60, institutionPerHour: 2000, maxToolCalls: 12, maxModelCalls: 1, maxWords: 400 } as const;
export type CatalogDeps = { model?: ModelPort | null };

const unavailable = () => new WorkflowError("This AURA agent is unavailable in this workspace.");
const generatedSchema = z.object({ text: z.string().trim().min(1).max(4000), citations: z.array(z.string().max(120)).min(1).max(10) }).strict();
const itemSchema = z.object({ title: z.string().max(300), detail: z.string().max(600), href: z.string().regex(/^\/(?![\/\\])/).max(400).optional(), source: z.string().max(200) }).strict();
const previewSchema = z.object({
  summary: z.string().min(1).max(600),
  sections: z.array(z.object({ heading: z.string().min(1).max(120), items: z.array(itemSchema).max(40), empty: z.string().max(300).optional() }).strict()).max(8),
  draft: z.object({
    label: z.string().min(1).max(120), target: z.string().min(1).max(300),
    fields: z.record(z.string(), z.union([z.string().max(8000), z.number(), z.boolean(), z.null()])),
    fieldLabels: z.record(z.string(), z.string().max(80)).optional(),
    hidden: z.record(z.string().max(40), z.string().max(60000)).optional(),
    fixed: z.record(z.string(), z.string().max(300)).optional(),
  }).strict().optional(),
  generated: generatedSchema.optional(),
  needsModel: z.string().max(300).optional(),
}).strict();

// Production model wiring for catalog agents. Deliberately closed: no model, price, budget or institution has been
// approved for catalog agents, so generated parts report that they need one. Tests pass a fixture ModelPort.
export function catalogModel(): ModelPort | null {
  return null;
}

export function catalogFor(role: Scope["role"]) {
  return catalog.filter(agent => (agent.roles as readonly string[]).includes(role));
}

export function findAgent(key: string, role: Scope["role"]) {
  return catalogFor(role).find(agent => agent.key === key || agent.id === key) ?? null;
}

async function activeMember(scope: Scope) {
  const { rows: [row] } = await db.query<{ timezone: string }>(
    `SELECT i.timezone FROM membership m JOIN institution i ON i.id=m.institution_id
     WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL LIMIT 1`,
    [scope.institution, scope.account, scope.role]);
  return row?.timezone ?? null;
}

function cleanInput(raw: unknown) {
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>)
    .filter(([, value]) => value !== "" && value !== undefined && value !== null)
    .map(([key, value]) => [key, typeof value === "string" ? value.trim() : value]));
}

async function admission(scope: Scope, client?: import("pg").PoolClient) {
  const query = client ?? db;
  const { rows: [count] } = await query.query<{ total: number; personal: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE actor_id=$2)::int AS personal FROM aura_agent_run
     WHERE institution_id=$1 AND created_at > clock_timestamp()-interval '1 hour'`, [scope.institution, scope.account]);
  if (count.personal >= catalogLimits.actorPerHour || count.total >= catalogLimits.institutionPerHour)
    throw new WorkflowError("The AURA agent limit for this hour has been reached. Try again later.");
}

export async function runAgent(scope: Scope, key: string, raw: unknown, deps: CatalogDeps = {}) {
  const agent = findAgent(key, scope.role);
  if (!agent) throw unavailable();
  const timezone = await activeMember(scope);
  if (!timezone) throw unavailable();
  const input = agent.input.parse(cleanInput(raw));
  await admission(scope);
  const calls: { tool: string; records: number; ms: number }[] = [];
  const declared = new Set(agent.tools.map(tool => tool.name));
  const model = deps.model === undefined ? catalogModel() : deps.model;
  let modelCalls = 0, modelUnavailable = false;
  const context: AgentContext = {
    scope, timezone,
    async call(tool, run, records) {
      if (!declared.has(tool)) throw new Error(`Undeclared AURA tool ${tool}`);
      if (calls.length >= Math.min(agent.maxToolCalls, catalogLimits.maxToolCalls)) throw new WorkflowError("This agent reached its tool limit.");
      const started = performance.now();
      const value = await run();
      const count = records ? records(value) : Array.isArray(value) ? value.length : value ? 1 : 0;
      calls.push({ tool, records: Math.max(0, Math.round(count)), ms: Math.max(0, Math.round(performance.now() - started)) });
      return value;
    },
    async generate(request) {
      if (agent.mode !== "model") throw new Error("A deterministic agent cannot generate text.");
      if (!model || modelCalls >= catalogLimits.maxModelCalls || !request.materials.length) { modelUnavailable = true; return null; }
      modelCalls += 1;
      const materials = request.materials.slice(0, 12).map(item => ({ id: item.id, title: item.title.slice(0, 200), text: item.text.slice(0, 4000) }));
      let parsed: AgentGenerated;
      try {
        parsed = generatedSchema.parse(await model.generate({ ...request, materials, agent: agent.id, maxWords: Math.min(request.maxWords, catalogLimits.maxWords) }));
      } catch { modelUnavailable = true; return null; }
      const ids = new Set(materials.map(item => item.id));
      // A passage that cites anything the agent did not supply, or runs past the word limit, is not shown.
      if (parsed.citations.some(id => !ids.has(id)) || parsed.text.split(/\s+/).length > Math.min(request.maxWords, catalogLimits.maxWords) + 20) {
        modelUnavailable = true; return null;
      }
      return parsed;
    },
  };
  const preview: AgentPreview = previewSchema.parse(await agent.plan(context, input));
  if (preview.draft && !agent.commit) throw new Error(`AURA agent ${agent.id} returned a draft without a save step.`);
  const mode = agent.mode === "deterministic" ? "deterministic" : modelUnavailable || !preview.generated ? "model_unavailable" : "model";
  return transaction(async client => {
    const member = await client.query(`SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`aura-catalog:${scope.institution}`]);
    await admission(scope, client);
    const { rows: [run] } = await client.query<{ id: string }>(
      `INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,mode,state,input,preview,draft,tool_calls,model_calls)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [scope.institution, scope.account, scope.role, agent.id, agent.version, mode, preview.draft ? "awaiting_confirmation" : "answered",
        input, preview, preview.draft ?? null, calls.length, modelCalls]);
    for (const [index, call] of calls.entries()) {
      await client.query("INSERT INTO aura_agent_tool_call (institution_id,run_id,sequence,tool,records,duration_ms) VALUES ($1,$2,$3,$4,$5,$6)",
        [scope.institution, run.id, index + 1, call.tool, call.records, call.ms]);
    }
    await audit(client, scope, run.id, preview.draft ? "aura.agent_draft_prepared" : "aura.agent_answered");
    return run.id;
  });
}

type RunRow = {
  id: string; agent: string; agent_version: number; mode: string; state: string; input: Record<string, unknown>;
  preview: AgentPreview | null; draft: AgentDraft | null; tool_calls: number; model_calls: number; entity_id: string | null;
  result_href: string | null; result_message: string | null; created_at: Date; expires_at: Date; decided_at: Date | null; fresh: boolean; tools: string[];
};

const runColumns = `r.id,r.agent,r.agent_version,r.mode,r.state,r.input,r.preview,r.draft,r.tool_calls,r.model_calls,r.entity_id,r.result_href,r.result_message,
  r.created_at,r.expires_at,r.decided_at,clock_timestamp() < r.expires_at AS fresh,
  ARRAY(SELECT c.tool FROM aura_agent_tool_call c WHERE (c.institution_id,c.run_id)=(r.institution_id,r.id) ORDER BY c.sequence) AS tools`;
const ownRun = `(r.institution_id,r.actor_id,r.actor_role)=($1,$2,$3)
  AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL)`;

function present(row: RunRow) {
  const agent = catalog.find(item => item.id === row.agent);
  // Copied records are shown only while the run is fresh; afterwards only what ran and what was saved.
  return { ...row, label: agent?.label ?? "AURA agent", key: agent?.key ?? null,
    preview: row.fresh ? row.preview : null, draft: row.fresh && (row.state === "awaiting_confirmation" || row.state === "confirming") ? row.draft : null,
    expired: !row.fresh };
}

export async function agentRun(scope: Scope, id: string) {
  if (!z.uuid().safeParse(id).success) return null;
  const { rows: [row] } = await db.query<RunRow>(`SELECT ${runColumns} FROM aura_agent_run r WHERE ${ownRun} AND r.id=$4`,
    [scope.institution, scope.account, scope.role, id]);
  return row ? present(row) : null;
}

export async function agentRuns(scope: Scope, agentId?: string, limit = 10) {
  const { rows } = await db.query<RunRow>(
    `SELECT ${runColumns} FROM aura_agent_run r WHERE ${ownRun} AND ($4::text IS NULL OR r.agent=$4) ORDER BY r.created_at DESC LIMIT $5`,
    [scope.institution, scope.account, scope.role, agentId ?? null, Math.min(limit, 30)]);
  return rows.map(present);
}

// `edits` lets the owner change the draft's own fields before saving; unknown keys are rejected and the agent's
// save step validates the edited values again.
export async function decideAgentRun(scope: Scope, id: string, decision: "confirmed" | "cancelled", edits: Record<string, string> = {}) {
  const runId = z.uuid().parse(id);
  const changes = z.record(z.string().max(60), z.string().max(8000)).parse(edits);
  const claimed = await transaction(async client => {
    const member = await client.query(`SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw unavailable();
    const { rows: [run] } = await client.query<RunRow & { expired: boolean }>(
      `SELECT r.*,clock_timestamp() >= r.expires_at AS expired FROM aura_agent_run r
       WHERE (r.institution_id,r.actor_id,r.actor_role,r.id)=($1,$2,$3,$4) FOR UPDATE`, [scope.institution, scope.account, scope.role, runId]);
    if (!run) throw unavailable();
    const agent = catalog.find(item => item.id === run.agent);
    if (!agent || !(agent.roles as readonly string[]).includes(scope.role)) throw unavailable();
    if (run.state === "confirmed" && decision === "confirmed") return { replay: { entity: run.entity_id!, href: run.result_href!, message: run.result_message ?? "Saved." } };
    if (run.state === "confirming") throw new WorkflowError("This draft is already being saved. Refresh to see the result.");
    if (run.state !== "awaiting_confirmation" || !run.draft) throw new WorkflowError("This preview is no longer waiting for a decision.");
    if (decision === "cancelled") {
      await client.query("UPDATE aura_agent_run SET state='cancelled',decided_at=clock_timestamp() WHERE (institution_id,id)=($1,$2)", [scope.institution, runId]);
      await audit(client, scope, runId, "aura.agent_draft_cancelled");
      return { cancelled: true as const };
    }
    if (run.expired || run.agent_version !== agent.version) throw new WorkflowError("This preview has expired. Run the agent again.");
    const unknown = Object.keys(changes).filter(name => !(name in run.draft!.fields) || name in (run.draft!.fixed ?? {}));
    if (unknown.length) throw new WorkflowError("Only the draft's own fields can be edited.");
    const draft: AgentDraft = { ...run.draft, fields: { ...run.draft.fields, ...changes } };
    await client.query("UPDATE aura_agent_run SET state='confirming' WHERE (institution_id,id)=($1,$2)", [scope.institution, runId]);
    return { agent, draft };
  });
  if ("replay" in claimed) return claimed.replay;
  if ("cancelled" in claimed) return null;
  let saved: { entity: string; href: string; message: string };
  try {
    // The agent's domain service re-checks the caller's live authority and writes in its own transaction.
    saved = await claimed.agent.commit!(scope, claimed.draft);
  } catch (error) {
    await db.query("UPDATE aura_agent_run SET state='awaiting_confirmation' WHERE (institution_id,id)=($1,$2) AND state='confirming'", [scope.institution, runId]);
    throw error;
  }
  await transaction(async client => {
    await client.query(`UPDATE aura_agent_run SET state='confirmed',entity_id=$3,result_href=$4,result_message=$5,decided_at=clock_timestamp()
      WHERE (institution_id,id)=($1,$2) AND state='confirming'`, [scope.institution, runId, saved.entity, saved.href, saved.message.trim().slice(0, 300) || null]);
    await audit(client, scope, runId, "aura.agent_draft_confirmed", undefined, undefined);
  });
  return { entity: saved.entity, href: saved.href, message: saved.message };
}

// INV-015: AURA catalog runs measured for the office and the principal. Counts and durations only: never who ran an
// agent, what they asked or what a preview held. `sequences` lists, for each run of drafts by one person in one role
// with gaps of at most `gap` minutes, the ordered outcomes of those drafts (no person, no time, no content).
const runWindow = z.object({ from: z.iso.date(), to: z.iso.date(), gap: z.number().int().min(5).max(240) }).strict()
  .refine(w => w.from <= w.to && (Date.parse(w.to) - Date.parse(w.from)) / 86400000 <= 366, "Choose a period of at most one year.");
export type AgentRunSummary = {
  totals: { runs: number; answered: number; drafts: number; confirmed: number; cancelled: number; expired: number; waiting: number; confirming: number;
    confirmed_unrecorded: number; tool_calls: number; tool_rows: number; max_tool_calls: number; median_tool_calls: number | null;
    over_limit: number; model_calls: number };
  agents: { agent: string; runs: number; drafts: number; confirmed: number; cancelled: number; expired: number }[];
  sequences: string[][];
};
export async function agentRunSummary(scope: Scope, raw: unknown): Promise<AgentRunSummary | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const window = runWindow.parse(raw);
  const args = [scope.institution, scope.account, scope.role, window.from, window.to];
  const runs = `WITH win AS (SELECT ($4::date)::timestamp AT TIME ZONE i.timezone AS lo,($5::date+1)::timestamp AT TIME ZONE i.timezone AS hi
      FROM institution i WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3
        AND m.role IN ('admin','principal') AND m.ended_at IS NULL)),
    run AS (SELECT r.*,CASE WHEN r.state='awaiting_confirmation' AND r.expires_at <= clock_timestamp() THEN 'expired'
        WHEN r.state='awaiting_confirmation' THEN 'waiting' ELSE r.state END AS outcome
      FROM aura_agent_run r,win WHERE r.institution_id=$1 AND r.created_at >= win.lo AND r.created_at < win.hi)`;
  const outcomes = `count(*) FILTER (WHERE draft IS NOT NULL)::int AS drafts,count(*) FILTER (WHERE outcome='confirmed')::int AS confirmed,
    count(*) FILTER (WHERE outcome='cancelled')::int AS cancelled,count(*) FILTER (WHERE outcome='expired')::int AS expired`;
  const [totals, agents, sequences] = await Promise.all([
    db.query<AgentRunSummary["totals"]>(`${runs} SELECT count(*)::int AS runs,count(*) FILTER (WHERE outcome='answered')::int AS answered,${outcomes},
        count(*) FILTER (WHERE outcome='waiting')::int AS waiting,count(*) FILTER (WHERE outcome='confirming')::int AS confirming,
        count(*) FILTER (WHERE outcome='confirmed' AND (entity_id IS NULL OR result_href IS NULL))::int AS confirmed_unrecorded,
        coalesce(sum(tool_calls),0)::int AS tool_calls,
        (SELECT count(*)::int FROM aura_agent_tool_call c JOIN run x ON (x.institution_id,x.id)=(c.institution_id,c.run_id)) AS tool_rows,
        coalesce(max(tool_calls),0)::int AS max_tool_calls,
        round((percentile_cont(0.5) WITHIN GROUP (ORDER BY tool_calls))::numeric,1)::float8 AS median_tool_calls,
        count(*) FILTER (WHERE tool_calls > $6)::int AS over_limit,coalesce(sum(model_calls),0)::int AS model_calls FROM run`, [...args, catalogLimits.maxToolCalls]),
    db.query<AgentRunSummary["agents"][number]>(`${runs} SELECT agent,count(*)::int AS runs,${outcomes} FROM run GROUP BY agent ORDER BY agent`, args),
    db.query<{ outcomes: string[] }>(`${runs}, drafted AS (SELECT id,actor_id,actor_role,created_at,outcome,
          CASE WHEN created_at - lag(created_at) OVER (PARTITION BY actor_id,actor_role ORDER BY created_at,id) <= make_interval(mins=>$6::int)
            THEN 0 ELSE 1 END AS starts
        FROM run WHERE draft IS NOT NULL),
      numbered AS (SELECT *,sum(starts) OVER (PARTITION BY actor_id,actor_role ORDER BY created_at,id ROWS UNBOUNDED PRECEDING) AS chain FROM drafted)
      SELECT array_agg(outcome ORDER BY created_at,id) AS outcomes FROM numbered GROUP BY actor_id,actor_role,chain
      ORDER BY min(created_at) LIMIT 1000`, [...args, window.gap])]);
  return { totals: totals.rows[0], agents: agents.rows, sequences: sequences.rows.map(row => row.outcomes) };
}
