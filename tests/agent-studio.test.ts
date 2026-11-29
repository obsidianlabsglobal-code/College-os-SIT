// covers: PL-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { agentStudio, plainTool } from "../lib/aura/studio";
import { catalog } from "../lib/aura/catalog/index";
import { catalogLimits, runAgent } from "../lib/aura/catalog/runtime";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution;
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = i): Scope => ({ institution, account: id.get(alias)!, role });
const runs: string[] = [];

before(async () => {
  for (const alias of ["student", "faculty", "hod", "admin", "principal", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => {
  await owner.query("DELETE FROM aura_agent_tool_call WHERE institution_id=$1 AND run_id=ANY($2::uuid[])", [i, runs]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, runs]);
  await owner.query("DELETE FROM aura_agent_run WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, runs]);
  await Promise.all([db.end(), owner.end()]);
});

test("the office and the principal see every catalog agent's governed configuration, read-only", async () => {
  const studio = (await agentStudio(as("admin", "admin")))!;
  assert.equal(studio.agents.length, catalog.length);
  assert.deepEqual(studio.agents.map(a => a.key), catalog.map(a => a.key), "in registry order");
  assert.equal(studio.modelApproved, false, "no model is approved for agents in this deployment");
  assert.deepEqual(studio.limits, { perPersonPerHour: catalogLimits.actorPerHour, perCollegePerHour: catalogLimits.institutionPerHour,
    modelCallsPerRun: catalogLimits.maxModelCalls, wordsPerAnswer: catalogLimits.maxWords });
  for (const [index, agent] of catalog.entries()) {
    const shown = studio.agents[index];
    assert.equal(shown.writes, typeof agent.commit === "function");
    assert.equal(shown.needsModel, agent.mode === "model");
    assert.equal(shown.tools.length, agent.tools.length);
    assert.deepEqual(shown.tools.map(t => t.permission), agent.tools.map(t => t.permission));
    assert.ok(shown.maxToolCalls <= catalogLimits.maxToolCalls);
    assert.ok(shown.roles.length === agent.roles.length && shown.roles.every(r => /^[A-Z][a-z ]+$/.test(r)));
    // Nothing on screen is a raw key or registry identifier.
    for (const value of [shown.label, shown.purpose, shown.area, ...shown.roles, ...shown.inputs, ...shown.tools.map(t => t.name)])
      assert.doesNotMatch(value, /\b[a-z]+(?:_[a-z0-9]+)+\b|\b[A-Z]{2,6}-\d{3}\b/, value);
  }
  const learning = studio.agents.find(a => a.key === "learning-assistant")!;
  assert.deepEqual([learning.roles, learning.needsModel, learning.writes, learning.tools[0].name], [["Students"], true, false, "List my courses"]);
  assert.equal(plainTool("read_material_text"), "Read material text");
  assert.equal((await agentStudio(as("principal", "principal")))!.agents.length, catalog.length);
});

test("run counts reflect this college's own agent runs; other roles and colleges see nothing", async () => {
  const before = (await agentStudio(as("principal", "principal")))!.agents.find(a => a.key === "daily-planner")!.runs;
  runs.push(await runAgent(as("student", "student"), "daily-planner", {}, { model: null }));
  const after = (await agentStudio(as("principal", "principal")))!.agents.find(a => a.key === "daily-planner")!.runs;
  assert.equal(after.total, before.total + 1);
  assert.equal(after.saved, before.saved);
  assert.ok(after.lastAt && +after.lastAt >= +(before.lastAt ?? 0));

  for (const who of [as("student", "student"), as("faculty", "faculty"), as("hod", "hod"), as("admin", "admin", fixtures.otherInstitution),
    as("faculty", "admin"), as("student", "principal"), as("tenant", "admin", fixtures.otherInstitution)])
    assert.equal(await agentStudio(who), null);
});
