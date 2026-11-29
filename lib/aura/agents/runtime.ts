import { z } from "zod";
import { audit, WorkflowError } from "../../assignments";
import { db, joinTransaction, transaction } from "../../db";
import { workspaceQuery, type Scope } from "../../scope";
import { catalogAgents } from "./index";
import type { AgentPreview, AgentTool, CatalogAgent, DraftWriter, FieldOption } from "./types";

// Runtime for the AURA catalog agents. Prepare: role and grant checks, strict input, declared tools only (each logged),
// a bounded preview, then admission, the run, its tool calls and the audit event commit together. A read-only agent
// is answered at once. An agent with a write waits for its owner, who confirms the exact stored preview in the same
// workspace; confirmation rechecks access and runs the domain service in the same transaction as the approval.

export const catalogLimits = { actorPerHour: 30, institutionPerHour: 300, previewMinutes: 30 } as const;

const unavailable = () => new WorkflowError("This AURA agent is unavailable in this workspace.");
const href = z.string().max(300).regex(/^\/(?![\/\\])/);
const line = (max: number) => z.string().max(max);
const previewSchema = z.object({
  summary: line(400),
  sections: z.array(z.object({
    heading: line(120),
    items: z.array(z.object({ title: line(200), detail: line(600), href: href.optional(), tone: z.enum(["attention", "ok", "info"]).optional() }).strict()).max(40),
    empty: line(200).optional(),
  }).strict()).max(10),
  sources: z.array(line(160)).max(12),
  assumptions: z.array(line(300)).max(10).optional(),
  draft: z.object({ title: line(200), body: line(6000) }).strict().optional(),
  modelNeeded: line(300).optional(),
}).strict();

export function agentsFor(role: Scope["role"]): CatalogAgent[] {
  return catalogAgents.filter(agent => (agent.roles as readonly string[]).includes(role));
}

export function findAgent(id: string, role: Scope["role"]) {
  return agentsFor(role).find(agent => agent.id === id) ?? null;
}

async function activeMember(scope: Scope) {
  const { rowCount } = await db.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL",
    [scope.institution, scope.account, scope.role]);
  if (!rowCount) throw unavailable();
}

export async function agentFieldOptions(scope: Scope, agent: CatalogAgent): Promise<Record<string, FieldOption[]>> {
  const entries = await Promise.all(agent.fields.filter(field => field.options).map(async field =>
    [field.name, typeof field.options === "function" ? await field.options(scope) : field.options ?? []] as const));
  return Object.fromEntries(entries);
}

/** Turns submitted form fields into the agent's input: empty optional fields are left out, the schema does the rest. */
export function agentFormInput(agent: CatalogAgent, form: Iterable<[string, FormDataEntryValue]>) {
  const names = new Set(agent.fields.map(field => field.name));
  const values: Record<string, string> = {};
  for (const [key, value] of form) if (names.has(key) && typeof value === "string" && value.trim() !== "") values[key] = value;
  return values;
}

type Call = { tool: string; records: number; durationMs: number };

export async function prepareAgentRun(scope: Scope, agentId: string, raw: unknown, deps: { writer?: DraftWriter } = {}) {
  const agent = findAgent(agentId, scope.role);
  if (!agent) throw unavailable();
  await activeMember(scope);
  const input = agent.input.parse(raw);
  await agent.authorize?.(scope, input);
  const calls: Call[] = [];
  const declared = new Set(agent.tools);
  const call = async <T>(tool: AgentTool<T>, args?: unknown): Promise<T> => {
    if (!declared.has(tool)) throw unavailable();
    if (calls.length >= agent.maxToolCalls) throw new WorkflowError("This agent reached its tool limit for one preview.");
    // Reserve the slot when the call starts, so parallel reads are logged in the order the agent made them.
    const entry: Call = { tool: tool.name, records: 0, durationMs: 0 };
    calls.push(entry);
    const started = performance.now();
    const result = await tool.run({ scope, query: workspaceQuery(scope) }, args);
    entry.records = tool.count ? tool.count(result) : Array.isArray(result) ? result.length : 1;
    entry.durationMs = Math.max(0, Math.round(performance.now() - started));
    return result;
  };
  const writer = agent.generation === "needs_model" ? deps.writer : undefined;
  const preview: AgentPreview = previewSchema.parse(await agent.prepare({ scope, query: workspaceQuery(scope), call, writer, now: new Date() }, input));
  if (!agent.write && preview.draft === undefined && preview.sections.length === 0) throw new WorkflowError("The agent found nothing to prepare.");
  const state = agent.write ? "awaiting_approval" : "answered";
  return transaction(async client => {
    await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]).then(result => { if (!result.rowCount) throw unavailable(); });
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`aura-agent-budget:${scope.institution}`]);
    const { rows: [budget] } = await client.query<{ total: number; personal: number }>(
      `SELECT count(*)::int AS total,count(*) FILTER (WHERE actor_id=$2)::int AS personal FROM aura_agent_run
       WHERE institution_id=$1 AND created_at > clock_timestamp()-interval '1 hour'`, [scope.institution, scope.account]);
    if (budget.total >= catalogLimits.institutionPerHour || budget.personal >= catalogLimits.actorPerHour)
      throw new WorkflowError("The AURA agent limit has been reached for this hour. Try again later.");
    const { rows: [run] } = await client.query<{ id: string }>(
      `INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,registry_id,mode,input,preview,action,state,finished_at,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,CASE WHEN $11='answered' THEN clock_timestamp() END,
         clock_timestamp()+make_interval(mins=>$12)) RETURNING id`,
      [scope.institution, scope.account, scope.role, agent.id, agent.version, agent.registryId, writer ? "fixture_model" : "deterministic",
        input, preview, agent.write?.action ?? null, state, catalogLimits.previewMinutes]);
    for (const [index, logged] of calls.entries()) {
      await client.query("INSERT INTO aura_agent_tool_call (institution_id,run_id,sequence,tool,records,duration_ms) VALUES ($1,$2,$3,$4,$5,$6)",
        [scope.institution, run.id, index + 1, logged.tool, logged.records, logged.durationMs]);
    }
    await audit(client, scope, run.id, state === "answered" ? "aura.agent_answer_prepared" : "aura.agent_preview_created");
    return run.id;
  });
}

type RunRow = {
  id: string; agent: string; agent_version: number; registry_id: string; mode: string; input: Record<string, unknown>;
  preview: AgentPreview; action: string | null; state: string; outcome_kind: string | null; outcome_ref: string | null;
  created_at: Date; expires_at: Date; finished_at: Date | null; expired: boolean; tools: string[];
};

export async function decideAgentRun(scope: Scope, id: string, decision: "confirmed" | "cancelled") {
  if (!z.uuid().safeParse(id).success) throw unavailable();
  return transaction(async client => {
    const member = await client.query("SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw unavailable();
    const { rows: [run] } = await client.query<RunRow>(
      `SELECT *,clock_timestamp() >= expires_at AS expired FROM aura_agent_run
       WHERE (institution_id,id,actor_id,actor_role)=($1,$2,$3,$4) FOR UPDATE`, [scope.institution, id, scope.account, scope.role]);
    if (!run) throw unavailable();
    const agent = findAgent(run.agent, scope.role);
    if (!agent?.write || run.action !== agent.write.action) throw unavailable();
    if (run.state === "succeeded" && decision === "confirmed") {
      await agent.authorize?.(scope, agent.input.parse(run.input));
      return run.outcome_ref;
    }
    if (run.state !== "awaiting_approval") throw unavailable();
    let outcome: { kind: string; ref: string } | null = null;
    if (decision === "confirmed") {
      if (run.expired || run.agent_version !== agent.version) throw new WorkflowError("This preview has expired. Prepare it again.");
      const input = agent.input.parse(run.input);
      await agent.authorize?.(scope, input);
      const started = performance.now();
      outcome = await joinTransaction(client, () => agent.write!.run(scope, input, previewSchema.parse(run.preview), client));
      const { rows: [{ next }] } = await client.query<{ next: number }>(
        "SELECT COALESCE(max(sequence),0)+1 AS next FROM aura_agent_tool_call WHERE (institution_id,run_id)=($1,$2)", [scope.institution, id]);
      await client.query("INSERT INTO aura_agent_tool_call (institution_id,run_id,sequence,tool,records,duration_ms) VALUES ($1,$2,$3,$4,1,$5)",
        [scope.institution, id, Math.min(next, 20), agent.write.action, Math.max(0, Math.round(performance.now() - started))]);
    }
    await client.query("INSERT INTO aura_agent_approval (institution_id,run_id,decided_by,decision) VALUES ($1,$2,$3,$4)",
      [scope.institution, id, scope.account, decision]);
    await client.query("UPDATE aura_agent_run SET state=$3,outcome_kind=$4,outcome_ref=$5,finished_at=clock_timestamp() WHERE (institution_id,id)=($1,$2)",
      [scope.institution, id, outcome ? "succeeded" : "cancelled", outcome?.kind ?? null, outcome?.ref ?? null]);
    await audit(client, scope, id, outcome ? "aura.agent_write_confirmed" : "aura.agent_preview_cancelled");
    return outcome?.ref ?? null;
  });
}

/** The caller's own recent runs (optionally for one agent), only while the workspace is still theirs. */
export async function agentRuns(scope: Scope, agentId?: string, limit = 30) {
  const allowed = agentsFor(scope.role).map(agent => agent.id);
  if (!allowed.length) return [];
  return (await db.query<RunRow>(
    `SELECT r.id,r.agent,r.agent_version,r.registry_id,r.mode,r.input,r.preview,r.action,r.state,r.outcome_kind,r.outcome_ref,
       r.created_at,r.expires_at,r.finished_at,clock_timestamp() >= r.expires_at AS expired,
       ARRAY(SELECT c.tool FROM aura_agent_tool_call c WHERE (c.institution_id,c.run_id)=(r.institution_id,r.id) ORDER BY c.sequence) AS tools
     FROM aura_agent_run r WHERE (r.institution_id,r.actor_id,r.actor_role)=($1,$2,$3) AND r.agent=ANY($4) AND ($5::text IS NULL OR r.agent=$5)
       AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL)
     ORDER BY r.created_at DESC LIMIT $6`, [scope.institution, scope.account, scope.role, allowed, agentId ?? null, limit])).rows;
}

export type AgentRun = Awaited<ReturnType<typeof agentRuns>>[number];
