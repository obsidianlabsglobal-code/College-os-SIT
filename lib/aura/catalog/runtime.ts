import { randomUUID } from "node:crypto";
import { z } from "zod";
import { audit, WorkflowError } from "../../assignments";
import { db, transaction } from "../../db";
import type { Scope } from "../../scope";
import { featureForAgent, reserveFeatureSpend, settleFeatureSpend } from "../spend";
import { catalog } from "./index";
import { aiModelFor, ModelNotSent } from "../../providers/ai";
import { dailyLimitMessage, switchedOffMessage } from "./switches";
import type { PoolClient } from "pg";
import type { AgentContext, AgentDraft, AgentPreview, CatalogAgent, ModelPort, ModelRequest } from "./types";

// AURA catalog runtime. Run states:
//   answered                                   (read-only agent; preview returned)
//   awaiting_confirmation -> confirming -> confirmed | awaiting_confirmation (save failed, nothing recorded)
//   awaiting_confirmation -> cancelled
//   failed                                     (a reader failed or the agent broke its limits; no preview, no draft)
// A preview is shown only to its owner, in the same workspace, while their membership is active and the run is
// less than 30 minutes old, and only until they leave a course they were on when it ran. Older runs show what ran and what was saved, never the copied records.

export const catalogLimits = { actorPerHour: 60, institutionPerHour: 2000, maxToolCalls: 12, maxModelCalls: 1, maxWords: 400, maxInputWords: 8000 } as const;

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

// Production model wiring for catalog agents, the course tutor and the studio: one switch, set only by environment
// variables (lib/providers/ai.ts). With nothing set it returns null and generated parts say no AI model is switched on.
// A real model is approved per college (AURA_MODEL_INSTITUTIONS), so the college is always passed.
export function catalogModel(institution: string | null = null): ModelPort | null {
  return aiModelFor(institution);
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

async function admission(scope: Scope, client?: PoolClient) {
  const query = client ?? db;
  const { rows: [count] } = await query.query<{ total: number; personal: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE actor_id=$2)::int AS personal FROM aura_agent_run
     WHERE institution_id=$1 AND created_at > clock_timestamp()-interval '1 hour'`, [scope.institution, scope.account]);
  if (count.personal >= catalogLimits.actorPerHour || count.total >= catalogLimits.institutionPerHour)
    throw new WorkflowError("The AURA agent limit for this hour has been reached. Try again later.");
}

// PL-016: the college's own switch and daily limit for this agent. Checked before the agent's input is read and before
// any reader or model is called, and again (with the setting row locked) just before a run is saved.
async function gate(scope: Scope, agent: CatalogAgent, client?: PoolClient) {
  const query = client ?? db;
  const { rows: [setting] } = await query.query<{ enabled: boolean; daily_limit: number | null }>(
    `SELECT enabled,daily_limit FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2)${client ? " FOR SHARE" : ""}`, [scope.institution, agent.id]);
  if (!setting) return;
  if (!setting.enabled) throw new WorkflowError(switchedOffMessage);
  if (setting.daily_limit === null) return;
  const { rows: [today] } = await query.query<{ runs: number }>(
    `SELECT count(*)::int AS runs FROM aura_agent_run r JOIN institution i ON i.id=r.institution_id
     WHERE r.institution_id=$1 AND r.agent=$2 AND r.created_at >= (date_trunc('day',clock_timestamp() AT TIME ZONE i.timezone) AT TIME ZONE i.timezone)`,
    [scope.institution, agent.id]);
  if (today.runs >= setting.daily_limit) throw new WorkflowError(dailyLimitMessage);
}

// Per-run model budget: requests, and words sent to and received from the model. Counts only; no prices exist
// because no model has been approved. Tests and the evaluation harness pass a tighter budget.
export type ModelBudget = { requests: number; inputWords: number; outputWords: number };
export type ModelUsage = { requests: number; inputWords: number; outputWords: number };
// Why a run stopped (state 'failed': no preview, no draft, nothing saved) or why a model answer was not shown.
export type RunFailureReason = "tool_failed" | "tool_limit" | "undeclared_tool" | "agent_failed";
export type ModelRefusal = "model_error" | "model_malformed" | "model_uncited" | "model_unknown_citation" | "model_oversized" | "model_over_budget";
// `fixtures` (evaluation only) replaces every tool's reader with fixed fictional data; a tool without a fixture then
// fails, so an evaluation can never read real records, and nothing is reserved against the office's spend limits.
export type CatalogDeps = { model?: ModelPort | null; budget?: Partial<ModelBudget>; fixtures?: Readonly<Record<string, unknown>> };
export type ToolCallRecord = { tool: string; records: number; ms: number; failed: boolean };

const failureMessages: Record<RunFailureReason, string> = {
  tool_failed: "AURA could not read the records this agent needs just now, so it stopped. Nothing was saved. Try again in a few minutes.",
  tool_limit: "This agent tried to read more records than one run allows, so it stopped. Nothing was saved.",
  undeclared_tool: "This agent tried to use a reader it is not allowed to use, so it stopped. Nothing was saved.",
  agent_failed: "This AURA agent could not finish, so it stopped. Nothing was saved. Try again in a few minutes.",
};
const refusalNotes: Record<ModelRefusal, string> = {
  model_error: "did not respond",
  model_malformed: "was not in the expected form",
  model_uncited: "did not say which supplied materials it used",
  model_unknown_citation: "cited material AURA did not supply",
  model_oversized: "was longer than allowed",
  model_over_budget: "would have gone over this run's model budget, so it was not requested",
};
export const refusalNote = (reason: ModelRefusal) =>
  `The approved AI model's answer was not shown because it ${refusalNotes[reason]}. The records below come straight from your college's records.`;

const noUsage = (): ModelUsage => ({ requests: 0, inputWords: 0, outputWords: 0 });

// A run that stopped. The message is plain language for the user; calls and usage are kept for the run log.
export class AgentRunFailure extends WorkflowError {
  constructor(readonly reason: RunFailureReason, readonly calls: ToolCallRecord[] = [], readonly usage: ModelUsage = noUsage()) {
    super(failureMessages[reason]);
  }
}

export const countWords = (text: string) => text.trim() ? text.trim().split(/\s+/).length : 0;

export type PreparedRun = {
  agent: CatalogAgent; input: Record<string, unknown>; preview: AgentPreview; calls: ToolCallRecord[];
  usage: ModelUsage; refusal: ModelRefusal | null; mode: "deterministic" | "model" | "model_unavailable";
  // Every request the runtime sent to the model, after clipping, so a harness can check citations against them.
  requests: ModelRequest[];
  modelCalls: number;
  // Why a sentence-grounded or spend-limited model passage was withheld, in plain words; null otherwise.
  withheld: string | null;
};

// Runs an agent's plan without saving anything: membership, input, declared tools, tool and model budgets,
// citation checks and preview validation. runAgent saves the result; the evaluation harness only scores it.
export async function prepareAgentRun(scope: Scope, agent: CatalogAgent, raw: unknown, deps: CatalogDeps = {},
  admit?: (input: Record<string, unknown>) => Promise<void>): Promise<PreparedRun> {
  if (!(agent.roles as readonly string[]).includes(scope.role)) throw unavailable();
  const timezone = await activeMember(scope);
  if (!timezone) throw unavailable();
  const input = agent.input.parse(cleanInput(raw));
  if (admit) await admit(input);
  return planRun(scope, agent, timezone, input as Record<string, unknown>, deps);
}

// Grounding for agents that declare `grounding: "sentence"`: every sentence cites a supplied material as [id], no
// passage claims a decision or booking, and no passage carries a web link. Returns why a passage is withheld, or null.
const decisionClaim = /\b(?:is|are|was|were|has been|have been|will be|now)\s+(?:approved|booked|confirmed|granted|issued|sent|submitted|reserved|published|signed)\b/i;
export function groundingProblem(text: string, supplied: ReadonlySet<string>) {
  if (/https?:\/\/|www\./i.test(text)) return "it contained a web link";
  if (decisionClaim.test(text)) return "it claimed a decision that only people make";
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map(part => part.trim()).filter(part => /[a-z]{2}/i.test(part.replace(/\[[^\]]*\]/g, "")));
  const refs = (part: string) => [...part.matchAll(/\[([^\]\s]{1,120})\]/g)].map(match => match[1]);
  if ([...text.matchAll(/\[([^\]\s]{1,120})\]/g)].some(match => !supplied.has(match[1]))) return "it cited a source it was not given";
  if (sentences.some(part => !refs(part).some(id => supplied.has(id)))) return "a sentence did not cite an approved source";
  return null;
}

// One agent plan through the catalog contract: declared tools only, the tool and model budgets, at most one model call
// whose passage is validated (and sentence-grounded where the agent asks for it), and the preview schema.
async function planRun(scope: Scope, agent: CatalogAgent, timezone: string, input: Record<string, unknown>, deps: CatalogDeps): Promise<PreparedRun> {
  const fixtures = deps.fixtures;
  const operation = randomUUID();
  let withheld: string | null = null;
  const calls: ToolCallRecord[] = [];
  const requests: ModelRequest[] = [];
  const declared = new Set(agent.tools.map(tool => tool.name));
  const model = deps.model === undefined ? catalogModel(scope.institution) : deps.model;
  const budget: ModelBudget = {
    requests: Math.min(deps.budget?.requests ?? catalogLimits.maxModelCalls, catalogLimits.maxModelCalls),
    inputWords: Math.min(deps.budget?.inputWords ?? catalogLimits.maxInputWords, catalogLimits.maxInputWords),
    outputWords: Math.min(deps.budget?.outputWords ?? catalogLimits.maxWords, catalogLimits.maxWords),
  };
  const usage = noUsage();
  let modelUnavailable = false, refusal: ModelRefusal | null = null, accepted = 0;
  const refuse = (reason: ModelRefusal) => { modelUnavailable = true; refusal ??= reason; return null; };
  const context: AgentContext = {
    scope, timezone,
    async call(tool, run, records) {
      // Nothing outside the agent's declared tools runs, and no run reads more than its limit.
      if (!declared.has(tool)) throw new AgentRunFailure("undeclared_tool", calls, usage);
      if (calls.length >= Math.min(agent.maxToolCalls, catalogLimits.maxToolCalls)) throw new AgentRunFailure("tool_limit", calls, usage);
      const started = performance.now();
      let value: Awaited<ReturnType<typeof run>>;
      try {
        if (fixtures) {
          if (!(tool in fixtures)) throw new Error(`Evaluation case has no fixture for ${tool}`);
          const fixture = fixtures[tool];
          if (fixture instanceof Error) throw fixture;
          value = fixture as typeof value;
        } else value = await run();
      } catch (error) {
        // A domain service's own refusal is already plain language and is shown as it is; anything else is a fault.
        if (error instanceof WorkflowError || error instanceof z.ZodError) throw error;
        calls.push({ tool, records: 0, ms: Math.max(0, Math.round(performance.now() - started)), failed: true });
        throw new AgentRunFailure("tool_failed", calls, usage);
      }
      const count = records ? records(value) : Array.isArray(value) ? value.length : value ? 1 : 0;
      calls.push({ tool, records: Math.max(0, Math.round(count)), ms: Math.max(0, Math.round(performance.now() - started)), failed: false });
      return value;
    },
    async generate(request) {
      if (agent.mode !== "model") throw new Error("A deterministic agent cannot generate text.");
      if (!model || !request.materials.length) { modelUnavailable = true; return null; }
      const materials = request.materials.slice(0, 12).map(item => ({ id: item.id, title: item.title.slice(0, 200), text: item.text.slice(0, 4000) }));
      const maxWords = Math.min(request.maxWords, budget.outputWords);
      const sent: ModelRequest = { ...request, materials, agent: agent.id, maxWords };
      const inputWords = countWords(sent.instruction) + materials.reduce((sum, item) => sum + countWords(item.title) + countWords(item.text), 0);
      // An over-budget request is never sent.
      if (usage.requests >= budget.requests || usage.inputWords + inputWords > budget.inputWords) return refuse("model_over_budget");
      usage.requests += 1; usage.inputWords += inputWords;
      requests.push(sent);
      let reservation: string | null = null;
      // AI-010: a priced model has its worst case reserved under the office's limits first (never during an evaluation).
      if (model.pricing && !fixtures) {
        const characters = sent.instruction.length + materials.reduce((sum, item) => sum + item.title.length + item.text.length, 0);
        const reserve = Math.max(1, Math.ceil((characters + 2048) * model.pricing.inputMicrosPerToken + (maxWords * 2 + 64) * model.pricing.outputMicrosPerToken));
        const reserved = await reserveFeatureSpend(scope, { feature: featureForAgent(agent.id), operation: `${operation}:${usage.requests}`, model: model.pricing.model, reserveMicros: reserve });
        if ("denied" in reserved) { withheld = reserved.denied; modelUnavailable = true; return null; }
        reservation = reserved.id;
      }
      let answer: unknown;
      try { answer = await model.generate(sent); } catch (error) {
        // Refused inside NEXUS (personal data guard or request cap): nothing was sent, so nothing was spent.
        if (error instanceof ModelNotSent) {
          if (reservation) await settleFeatureSpend(scope, reservation, { state: "failed", costMicros: 0 });
          withheld = error.message; modelUnavailable = true; return null;
        }
        if (reservation) await settleFeatureSpend(scope, reservation, { state: "indeterminate" });
        return refuse("model_error");
      }
      // A priced answer carries its usage and request id beside the passage; the reservation is settled from them.
      if (model.pricing && answer && typeof answer === "object") {
        const { usage: used, requestId, ...passage } = answer as Record<string, unknown>;
        const tokens = z.object({ input: z.number().int().min(0), output: z.number().int().min(0) }).safeParse(used);
        const request = z.string().regex(/^[A-Za-z0-9_.:-]{3,120}$/).safeParse(requestId);
        if (reservation) await settleFeatureSpend(scope, reservation, tokens.success
          ? { state: "settled", inputTokens: tokens.data.input, outputTokens: tokens.data.output, providerRequestId: request.success ? request.data : undefined,
            costMicros: Math.ceil(tokens.data.input * model.pricing.inputMicrosPerToken + tokens.data.output * model.pricing.outputMicrosPerToken) }
          : { state: "settled", providerRequestId: request.success ? request.data : undefined });
        answer = passage;
      } else if (reservation) await settleFeatureSpend(scope, reservation, { state: "indeterminate" });
      const loose = answer && typeof answer === "object" ? answer as Record<string, unknown> : null;
      const text = typeof loose?.text === "string" ? loose.text : typeof answer === "string" ? answer : "";
      const words = countWords(text);
      usage.outputWords += words;
      const sentence = agent.grounding === "sentence";
      if (!loose || typeof loose.text !== "string") return refuse("model_malformed");
      if (words > maxWords + 20 || text.length > 4000) {
        if (sentence) withheld = "The AI model's wording was withheld because it cited a source it was not given or ran too long.";
        return refuse("model_oversized");
      }
      if (!Array.isArray(loose.citations) || !loose.citations.length) return refuse("model_uncited");
      const parsed = generatedSchema.safeParse(answer);
      if (!parsed.success) return refuse("model_malformed");
      const ids = new Set(materials.map(item => item.id));
      // A passage that cites anything the agent did not supply is not shown.
      if (parsed.data.citations.some(id => !ids.has(id))) {
        if (sentence) withheld = "The AI model's wording was withheld because it cited a source it was not given or ran too long.";
        return refuse("model_unknown_citation");
      }
      if (sentence) {
        const problem = groundingProblem(parsed.data.text, ids);
        if (problem) { withheld = `The AI model's wording was withheld because ${problem}.`; return refuse("model_uncited"); }
      }
      accepted += 1;
      return { text: parsed.data.text, citations: [...new Set(parsed.data.citations)] };
    },
  };
  let preview: AgentPreview;
  try {
    preview = previewSchema.parse(await agent.plan(context, input));
    if (preview.draft && !agent.commit) throw new Error(`AURA agent ${agent.id} returned a draft without a save step.`);
    // Generated text can reach a preview only through a passage the runtime accepted.
    if (preview.generated && !accepted) throw new Error(`AURA agent ${agent.id} returned text the runtime did not accept.`);
  } catch (error) {
    if (error instanceof AgentRunFailure) throw new AgentRunFailure(error.reason, calls, usage);
    // Refusals and input checks an agent makes itself are already plain language for the person.
    if (error instanceof WorkflowError || error instanceof z.ZodError) throw error;
    throw new AgentRunFailure("agent_failed", calls, usage);
  }
  if (withheld && !preview.generated) preview = { ...preview, needsModel: `${withheld} The facts below are ready to use.`.slice(0, 300) };
  else if (refusal && !preview.generated) preview = { ...preview, needsModel: refusalNote(refusal) };
  const mode = agent.mode === "deterministic" ? "deterministic" : modelUnavailable || !preview.generated ? "model_unavailable" : "model";
  return { agent, input, preview, calls, usage, refusal, mode, requests, modelCalls: usage.requests, withheld };
}

/**
 * AI-015: runs one agent through the same contract for an evaluation case, with fixed fictional tool data and a test
 * model. Nothing is read from the database except the institution's time zone, and nothing is saved or reserved.
 */
export async function evaluateAgentRun(scope: Scope, agentId: string, raw: unknown, setup: { model: ModelPort | null; fixtures: Readonly<Record<string, unknown>> }) {
  const agent = catalog.find(item => item.id === agentId);
  if (!agent) throw new Error(`Unknown AURA agent ${agentId}`);
  const { rows: [row] } = await db.query<{ timezone: string }>("SELECT timezone FROM institution WHERE id=$1", [scope.institution]);
  if (!row) throw unavailable();
  return planRun(scope, agent, row.timezone, agent.input.parse(cleanInput(raw)) as Record<string, unknown>, { model: setup.model, fixtures: setup.fixtures });
}

async function recordCalls(client: PoolClient, scope: Scope, run: string, calls: ToolCallRecord[]) {
  for (const [index, call] of calls.entries()) {
    await client.query("INSERT INTO aura_agent_tool_call (institution_id,run_id,sequence,tool,records,duration_ms,failed) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [scope.institution, run, index + 1, call.tool, call.records, call.ms, call.failed]);
  }
}

// Saves a run that stopped: what ran, the model usage and the reason. No preview, no draft, nothing else written.
async function recordFailure(scope: Scope, agent: CatalogAgent, input: Record<string, unknown>, failure: AgentRunFailure) {
  await transaction(async client => {
    const member = await client.query(`SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) return;
    const { rows: [run] } = await client.query<{ id: string }>(
      `INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,mode,state,input,tool_calls,model_calls,
         model_input_words,model_output_words,failure)
       VALUES ($1,$2,$3,$4,$5,$6,'failed',$7,$8,$9,$10,$11,$12) RETURNING id`,
      [scope.institution, scope.account, scope.role, agent.id, agent.version, agent.mode === "deterministic" ? "deterministic" : "model_unavailable",
        input, failure.calls.length, failure.usage.requests, failure.usage.inputWords, failure.usage.outputWords, failure.reason]);
    await recordCalls(client, scope, run.id, failure.calls);
    await audit(client, scope, run.id, "aura.agent_failed");
  });
}

// Runs one agent for its owner and saves the run. runAgent looks the agent up in the catalog; this is exported so
// tests can prove how a failing agent is recorded.
export async function executeAgent(scope: Scope, agent: CatalogAgent, raw: unknown, deps: CatalogDeps = {}) {
  let input: Record<string, unknown> | null = null;
  let prepared: PreparedRun;
  if (!(agent.roles as readonly string[]).includes(scope.role)) throw unavailable();
  await gate(scope, agent);
  try {
    prepared = await prepareAgentRun(scope, agent, raw, deps, async parsed => { input = parsed; await admission(scope); });
  } catch (error) {
    if (error instanceof AgentRunFailure && input) await recordFailure(scope, agent, input, error);
    throw error;
  }
  const { preview, calls, usage } = prepared;
  return transaction(async client => {
    const member = await client.query(`SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!member.rowCount) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`aura-catalog:${scope.institution}`]);
    await admission(scope, client);
    await gate(scope, agent, client);
    const { rows: [run] } = await client.query<{ id: string }>(
      `INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,mode,state,input,preview,draft,tool_calls,model_calls,
         model_input_words,model_output_words,failure)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [scope.institution, scope.account, scope.role, agent.id, agent.version, prepared.mode, preview.draft ? "awaiting_confirmation" : "answered",
        prepared.input, preview, preview.draft ?? null, calls.length, usage.requests, usage.inputWords, usage.outputWords, prepared.refusal]);
    await recordCalls(client, scope, run.id, calls);
    await audit(client, scope, run.id, preview.draft ? "aura.agent_draft_prepared" : "aura.agent_answered");
    return run.id;
  });
}

export async function runAgent(scope: Scope, key: string, raw: unknown, deps: CatalogDeps = {}) {
  const agent = findAgent(key, scope.role);
  if (!agent) throw unavailable();
  return executeAgent(scope, agent, raw, deps);
}

type RunRow = {
  id: string; agent: string; agent_version: number; mode: string; state: string; input: Record<string, unknown>;
  preview: AgentPreview | null; draft: AgentDraft | null; tool_calls: number; model_calls: number; entity_id: string | null;
  result_href: string | null; result_message: string | null; created_at: Date; expires_at: Date; decided_at: Date | null; fresh: boolean; tools: string[];
};

// Copied records are open for 30 minutes, and only while their owner is still on every course they were on when the run was made: a
// preview can quote any of those courses, so one course left since then closes it.
const freshRun = `(clock_timestamp() < r.expires_at AND NOT EXISTS (SELECT 1 FROM roster x
  WHERE (x.institution_id,x.account_id,x.role)=(r.institution_id,r.actor_id,r.actor_role) AND x.ended_at >= r.created_at))`;
const runColumns = `r.id,r.agent,r.agent_version,r.mode,r.state,r.input,r.preview,r.draft,r.tool_calls,r.model_calls,r.entity_id,r.result_href,r.result_message,
  r.created_at,r.expires_at,r.decided_at,${freshRun} AS fresh,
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
      `SELECT r.*,NOT ${freshRun} AS expired FROM aura_agent_run r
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
    // PL-016: a draft prepared before the office switched the agent off is not saved; it can still be discarded.
    const { rows: [off] } = await client.query("SELECT 1 FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2) AND NOT enabled FOR SHARE",
      [scope.institution, agent.id]);
    if (off) throw new WorkflowError("The office has switched this AURA agent off for your college, so this draft cannot be saved. Nothing was saved.");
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
