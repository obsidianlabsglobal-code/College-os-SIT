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
