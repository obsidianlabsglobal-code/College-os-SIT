// Shared helpers for the AURA catalog agent tests (not a test file itself). Fictional demo data only.
import "../scripts/environment";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { catalogAgents } from "../lib/aura/agents";
import { catalogBProbe } from "../lib/aura/catalog/catalog-b";
import { decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import type { ModelPort } from "../lib/aura/catalog/types";
import type { AgentPreview, DraftWriter, FieldOption } from "../lib/aura/agents/types";
import type { Role, Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

export const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });

export function assertLocal() {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) {
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  }
}

/** A seeded persona (faculty, student, hod, admin, principal, outsider, replacement, tenant) acting in a role. */
export async function actor(alias: string, role: Role = alias as Role, institution = fixtures.institution): Promise<Scope> {
  const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  assert.ok(row, `missing persona ${alias}`);
  return { role, account: row.id, institution };
}

/** Gives a persona an extra fictional membership (e.g. transport office) for one test file. Returns a cleanup. */
export async function withMembership(scope: Scope) {
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [scope.institution, scope.account, scope.role]);
  return () => owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3", [scope.institution, scope.account, scope.role]);
}

export type StoredRun = { state: string; mode: string; preview: AgentPreview; action: string | null; outcome_kind: string | null; outcome_ref: string | null; tools: string[] };

// The shared catalog runtime's states, shown in this suite's vocabulary.
const states: Record<string, string> = { answered: "answered", awaiting_confirmation: "awaiting_approval", confirming: "awaiting_approval", confirmed: "succeeded", cancelled: "cancelled" };
const definition = (id: string) => {
  const agent = catalogAgents.find(item => item.id === id);
  assert.ok(agent, `unknown agent ${id}`);
  return agent;
};

export async function storedRun(scope: Scope, id: string): Promise<StoredRun> {
  const { rows: [row] } = await owner.query<{ agent: string; state: string; mode: string; entity_id: string | null;
    tools: string[] }>(
    `SELECT r.agent,r.state,r.mode,r.entity_id,
       ARRAY(SELECT c.tool FROM aura_agent_tool_call c WHERE (c.institution_id,c.run_id)=(r.institution_id,r.id) ORDER BY c.sequence) AS tools
     FROM aura_agent_run r WHERE (r.institution_id,r.id)=($1,$2)`, [scope.institution, id]);
  assert.ok(row, "run not stored");
  const agent = catalogAgents.find(item => item.registryId === row.agent)!;
  return { state: states[row.state] ?? row.state, mode: row.mode === "model" ? "fixture_model" : "deterministic",
    preview: catalogBProbe.previews.get(agent.id)!, action: agent.write?.action ?? null,
    outcome_kind: row.entity_id ? catalogBProbe.outcomes.get(agent.id) ?? null : null, outcome_ref: row.entity_id, tools: row.tools };
}

/** Wraps a test writer as the shared runtime's model port (fixture only, never a provider). */
const port = (writer: DraftWriter): ModelPort => ({
  id: writer.id,
  async generate(request) {
    const text = await writer.write({ agent: request.agent, purpose: request.instruction, facts: request.materials.map(item => item.text), maxCharacters: request.maxWords * 6 }, AbortSignal.timeout(1000));
    return { text, citations: request.materials.slice(0, 3).map(item => item.id) };
  },
});

/** Prepares a run of one of aura-b's agents (by its definition id) and returns its stored row. */
export async function run(scope: Scope, agent: string, input: Record<string, unknown> = {}, writer?: DraftWriter) {
  // Keep the hourly admission limit from tripping across a long suite: earlier runs of this actor age out of the window.
  await owner.query("UPDATE aura_agent_run SET created_at=created_at-interval '2 hours' WHERE institution_id=$1 AND actor_id=$2", [scope.institution, scope.account]);
  const id = await runAgent(scope, definition(agent).registryId, input, { model: writer ? port(writer) : null });
  return { id, ...(await storedRun(scope, id)) };
}

/** Confirms a run awaiting approval and returns the created record reference. */
export const confirm = async (scope: Scope, id: string) => {
  const saved = await decideAgentRun(scope, id, "confirmed");
  return saved?.entity ?? null;
};
export const cancel = async (scope: Scope, id: string) => { await decideAgentRun(scope, id, "cancelled"); return null; };

/** A deterministic stand-in for an approved model: echoes the facts it was given. Never calls a provider. */
export const fixtureWriter: DraftWriter = {
  id: "fixture",
  async write({ purpose, facts, maxCharacters }, signal) {
    signal.throwIfAborted();
    return `${purpose}: ${facts.join("; ")}`.slice(0, maxCharacters);
  },
};

/** All text a preview shows, for assertions about plain language and absence of other tenants' data. */
export const previewText = (preview: AgentPreview) => JSON.stringify(preview);

// This suite's audit names, mapped to the shared runtime's.
const actions: Record<string, string> = { "aura.agent_answer_prepared": "aura.agent_answered", "aura.agent_preview_created": "aura.agent_draft_prepared",
  "aura.agent_write_confirmed": "aura.agent_draft_confirmed", "aura.agent_preview_cancelled": "aura.agent_draft_cancelled" };
export const auditCount = async (scope: Scope, entity: string, action: string) =>
  (await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action=$3", [scope.institution, entity, actions[action] ?? action])).rowCount;

/** The choices each select field offers the caller (their clubs, events, routes), as the agent screen shows them. */
export async function agentFieldOptions(scope: Scope, agent: { fields: { name: string; options?: FieldOption[] | ((scope: Scope) => Promise<FieldOption[]>) }[] }) {
  const entries = await Promise.all(agent.fields.filter(field => field.options).map(async field =>
    [field.name, typeof field.options === "function" ? await field.options(scope) : field.options ?? []] as const));
  return Object.fromEntries(entries) as Record<string, FieldOption[]>;
}
