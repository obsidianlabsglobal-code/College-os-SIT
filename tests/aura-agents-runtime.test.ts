import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { catalogAgents } from "../lib/aura/agents";
import { agentRuns, decideAgentRun, prepareAgentRun } from "../lib/aura/agents/runtime";
import { defineAgent, type AgentTool } from "../lib/aura/agents/types";
import { actionOwners, createAction } from "../lib/improvement";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, auditCount, owner, storedRun } from "./aura-agents-support";

// Runtime guarantees shared by every catalog agent, exercised with a test-only registry entry whose write is the
// existing improvement-action service. The entry is added for this file only.
let principal: Scope, admin: Scope;
const owners: AgentTool<Awaited<ReturnType<typeof actionOwners>>> = {
  name: "read_action_owners", domainService: "actionOwners", permission: "Principal", run: ({ scope }) => actionOwners(scope),
};
const testAgent = defineAgent({
  id: "aura.leadership.runtime-test", registryId: "AGEX-999", area: "leadership", version: 1, label: "Runtime test",
  description: "Test only.", roles: ["principal"], generation: "deterministic",
  input: z.object({ title: z.string().min(1).max(160), due: z.iso.date() }).strict(), fields: [], tools: [owners], maxToolCalls: 1,
  async prepare({ call }, input) {
    const people = await call(owners);
    return { summary: `Follow up: ${input.title}`, sections: [{ heading: "Owners", items: people.slice(0, 3).map(p => ({ title: p.label, detail: "Can own" })) }], sources: ["Improvement owners"] };
  },
  write: {
    action: "create_follow_up", label: "Save follow-up action", effect: "Creates one open improvement action.", domainService: "createAction",
    async run(scope, input) {
      const ref = await createAction(scope, { title: input.title, measure: "Follow-up recorded", owner: scope.account, due: input.due });
      return { kind: "improvement_action", ref };
    },
  },
});
const due = () => new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
const countActions = async (title: string) =>
  Number((await owner.query("SELECT count(*) FROM improvement_action WHERE institution_id=$1 AND title=$2", [fixtures.institution, title])).rows[0].count);

before(async () => {
  assertLocal();
  catalogAgents.push(testAgent);
  [principal, admin] = await Promise.all([actor("principal"), actor("admin")]);
});
after(async () => {
  catalogAgents.splice(catalogAgents.indexOf(testAgent), 1);
  await Promise.all([owner.end(), db.end()]);
});

test("a write waits for its owner, commits with its approval and audit, and replays to the same record", async () => {
  const title = `Runtime follow-up ${randomUUID()}`;
  const id = await prepareAgentRun(principal, testAgent.id, { title, due: due() });
  const stored = await storedRun(principal, id);
  assert.equal(stored.state, "awaiting_approval");
  assert.deepEqual(stored.tools, ["read_action_owners"]);
  assert.equal(await countActions(title), 0);
  await assert.rejects(decideAgentRun(admin, id, "confirmed"), /unavailable/);
  await assert.rejects(decideAgentRun({ ...principal, institution: fixtures.otherInstitution }, id, "confirmed"), /unavailable/);
  const [first, second] = await Promise.all([decideAgentRun(principal, id, "confirmed"), decideAgentRun(principal, id, "confirmed")]);
  assert.ok(first);
  assert.equal(first, second);
  assert.equal(await countActions(title), 1);
  const done = await storedRun(principal, id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.outcome_kind, "improvement_action");
  assert.deepEqual(done.tools, ["read_action_owners", "create_follow_up"]);
  assert.equal(await auditCount(principal, id, "aura.agent_preview_created"), 1);
  assert.equal(await auditCount(principal, id, "aura.agent_write_confirmed"), 1);
  assert.equal(await auditCount(principal, first!, "improvement.created"), 1);
  await assert.rejects(decideAgentRun(principal, id, "cancelled"), /unavailable/);
  assert.ok((await agentRuns(principal, testAgent.id)).some(row => row.id === id));
  assert.equal((await agentRuns(admin)).some(row => row.id === id), false);
});

test("a failed domain write rolls back the approval; cancellation, expiry and version changes save nothing", async () => {
  const title = `Runtime rollback ${randomUUID()}`;
  const past = await prepareAgentRun(principal, testAgent.id, { title, due: "2020-01-01" });
  await assert.rejects(decideAgentRun(principal, past, "confirmed"), /due date/);
  assert.equal((await storedRun(principal, past)).state, "awaiting_approval");
  assert.equal((await owner.query("SELECT 1 FROM aura_agent_approval WHERE institution_id=$1 AND run_id=$2", [principal.institution, past])).rowCount, 0);
  assert.equal(await decideAgentRun(principal, past, "cancelled"), null);
  assert.equal((await storedRun(principal, past)).state, "cancelled");
  assert.equal(await auditCount(principal, past, "aura.agent_preview_cancelled"), 1);

  const expired = await prepareAgentRun(principal, testAgent.id, { title, due: due() });
  await owner.query("UPDATE aura_agent_run SET expires_at=clock_timestamp()-interval '1 minute' WHERE institution_id=$1 AND id=$2", [principal.institution, expired]);
  await assert.rejects(decideAgentRun(principal, expired, "confirmed"), /expired/);
  const stale = await prepareAgentRun(principal, testAgent.id, { title, due: due() });
  await owner.query("UPDATE aura_agent_run SET agent_version=2 WHERE institution_id=$1 AND id=$2", [principal.institution, stale]);
  await assert.rejects(decideAgentRun(principal, stale, "confirmed"), /expired/);
  assert.equal(await countActions(title), 0);
});

test("prepare refuses unknown agents, extra fields, other roles and the hourly limit", async () => {
  await assert.rejects(prepareAgentRun(principal, "aura.leadership.missing", {}), /unavailable/);
  await assert.rejects(prepareAgentRun(principal, testAgent.id, { title: "x", due: due(), approved: true }), /Unrecognized/);
  await assert.rejects(prepareAgentRun(admin, testAgent.id, { title: "x", due: due() }), /unavailable/);
  await assert.rejects(decideAgentRun(principal, "not-a-run", "confirmed"), /unavailable/);
  const recent = Number((await owner.query("SELECT count(*) FROM aura_agent_run WHERE institution_id=$1 AND actor_id=$2 AND created_at > clock_timestamp()-interval '1 hour'",
    [principal.institution, principal.account])).rows[0].count);
  const fillers = Math.max(0, 30 - recent);
  const ids: string[] = [];
  for (let i = 0; i < fillers; i++) ids.push((await owner.query<{ id: string }>(`INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,registry_id,mode,input,preview,state,finished_at)
    VALUES ($1,$2,'principal','aura.leadership.runtime-test',1,'AGEX-999','deterministic','{}','{}','answered',clock_timestamp()) RETURNING id`, [principal.institution, principal.account])).rows[0].id);
  await assert.rejects(prepareAgentRun(principal, testAgent.id, { title: "x", due: due() }), /limit/);
  await owner.query("UPDATE aura_agent_run SET created_at=clock_timestamp()-interval '2 hours' WHERE institution_id=$1 AND actor_id=$2", [principal.institution, principal.account]);
});

test("registry entries are unique, bounded and point at real registry rows", async () => {
  const registry = await import("node:fs").then(fs => fs.readFileSync("docs/NEXUS_MASTER_FEATURE_REGISTRY.md", "utf8"));
  const real = catalogAgents.filter(agent => agent !== testAgent);
  assert.equal(new Set(real.map(agent => agent.id)).size, real.length);
  assert.equal(new Set(real.map(agent => agent.registryId)).size, real.length);
  for (const agent of real) {
    assert.match(registry, new RegExp(`\\| ${agent.registryId} \\|`), agent.registryId);
    assert.ok(agent.maxToolCalls >= agent.tools.length && agent.maxToolCalls <= 20, agent.id);
    assert.ok(agent.roles.length > 0, agent.id);
    for (const tool of agent.tools) assert.match(tool.name, /^[a-z_]+$/, `${agent.id} ${tool.name}`);
    if (agent.write) {
      assert.match(agent.write.action, /^[a-z_]+$/);
      assert.doesNotMatch(agent.write.label, /\b(approve|publish|grant|pay|delete)\b/i, `${agent.id} write must stay a draft or request`);
    }
    assert.doesNotMatch(`${agent.label} ${agent.description}`, /AG[A-Z]{2}-\d|aura\./, agent.id);
  }
});
