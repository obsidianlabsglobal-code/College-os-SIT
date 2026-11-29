// Shared helpers for the AURA catalog agent tests (not a test file itself). Fictional demo data only.
import "../scripts/environment";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { decideAgentRun, prepareAgentRun } from "../lib/aura/agents/runtime";
import type { AgentPreview, DraftWriter } from "../lib/aura/agents/types";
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

export async function storedRun(scope: Scope, id: string): Promise<StoredRun> {
  const { rows: [row] } = await owner.query<StoredRun>(
    `SELECT r.state,r.mode,r.preview,r.action,r.outcome_kind,r.outcome_ref,
       ARRAY(SELECT c.tool FROM aura_agent_tool_call c WHERE (c.institution_id,c.run_id)=(r.institution_id,r.id) ORDER BY c.sequence) AS tools
     FROM aura_agent_run r WHERE (r.institution_id,r.id)=($1,$2)`, [scope.institution, id]);
  assert.ok(row, "run not stored");
  return row;
}

/** Prepares a run and returns its stored row. */
export async function run(scope: Scope, agent: string, input: Record<string, unknown> = {}, writer?: DraftWriter) {
  const id = await prepareAgentRun(scope, agent, input, { writer });
  return { id, ...(await storedRun(scope, id)) };
}

/** Confirms a run awaiting approval and returns the created record reference. */
export const confirm = (scope: Scope, id: string) => decideAgentRun(scope, id, "confirmed");
export const cancel = (scope: Scope, id: string) => decideAgentRun(scope, id, "cancelled");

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

export const auditCount = async (scope: Scope, entity: string, action: string) =>
  (await owner.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action=$3", [scope.institution, entity, action])).rowCount;
