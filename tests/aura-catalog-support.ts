import { Pool } from "pg";
import { demoEmail, fixtures } from "../scripts/fixtures";
import type { ModelPort, ModelRequest } from "../lib/aura/catalog/types";
import type { Scope } from "../lib/scope";

// Shared helpers for AURA catalog tests. Fictional seed data only; never a real model.
export const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });

export async function actor(alias: string, role: Scope["role"], institution: string = fixtures.institution): Promise<Scope> {
  const { rows: [user] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
  if (!user) throw new Error(`Missing fictional persona ${alias}`);
  return { account: user.id, role, institution };
}

// A fixture model that answers from the materials it was given and records every request it received.
export function fixtureModel(answer?: (request: ModelRequest) => unknown): ModelPort & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    id: "fixture", requests,
    async generate(request) {
      requests.push(request);
      return answer ? answer(request) : { text: `Fixture summary of ${request.materials.map(item => item.title).join("; ")}.`, citations: request.materials.slice(0, 3).map(item => item.id) };
    },
  };
}

// Runs before agent tests so the hourly admission limit never trips across a full suite.
export async function clearRuns(scopes: Scope[]) {
  for (const scope of scopes) {
    await owner.query("DELETE FROM aura_agent_tool_call WHERE institution_id=$1 AND run_id IN (SELECT id FROM aura_agent_run WHERE institution_id=$1 AND actor_id=$2)", [scope.institution, scope.account]);
    await owner.query("DELETE FROM aura_agent_run WHERE institution_id=$1 AND actor_id=$2", [scope.institution, scope.account]);
  }
}

// Runs `body` with the deployment's own model switch set to the deterministic test model (lib/providers/ai.ts), so the
// production wiring is exercised: no model is passed in, the runtime picks it from environment variables alone.
export async function withTestModel<T>(body: () => Promise<T>): Promise<T> {
  const previous = process.env.NEXUS_AI_PROVIDER;
  process.env.NEXUS_AI_PROVIDER = "fake";
  try { return await body(); } finally {
    if (previous === undefined) delete process.env.NEXUS_AI_PROVIDER; else process.env.NEXUS_AI_PROVIDER = previous;
  }
}

// A passage the runtime accepted from the environment-selected model: every sentence cites a supplied material.
export function assertWrittenFromSources(run: { mode?: string | null; model_calls?: number; preview?: { generated?: { text: string; citations: string[] }; needsModel?: string } | null } | null | undefined) {
  if (!run?.preview?.generated) throw new Error(`no generated passage (mode ${run?.mode}, note ${run?.preview?.needsModel ?? "none"})`);
  const { text, citations } = run.preview.generated;
  if (run.mode !== "model" || run.model_calls !== 1) throw new Error(`expected one model call, got mode ${run.mode} and ${run.model_calls} calls`);
  if (!citations.length || citations.some(id => !text.includes(`[${id}]`))) throw new Error("every citation appears in the passage");
  if (run.preview.needsModel) throw new Error("no 'needs a model' note once a model wrote the passage");
}
