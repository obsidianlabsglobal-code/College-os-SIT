// covers: PL-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { ZodError } from "zod";
import { WorkflowError } from "../lib/assignments";
import { db } from "../lib/db";
import { agentStudio, setAgentSetting } from "../lib/aura/studio";
import { catalog } from "../lib/aura/catalog/index";
import { catalogLimits, decideAgentRun, executeAgent, runAgent } from "../lib/aura/catalog/runtime";
import { agentDailyCeiling, dailyLimitMessage, switchedOffAgents, switchedOffMessage } from "../lib/aura/catalog/switches";
import type { CatalogAgent, ModelPort } from "../lib/aura/catalog/types";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

// PL-016: the office switches a predefined catalog agent off or on for its own college and may lower its daily limit.
// The catalog runtime refuses a switched-off agent before any reader or model is called; other colleges are unaffected.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, other = fixtures.otherInstitution;
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = i): Scope => ({ institution, account: id.get(alias)!, role });
const planner = catalog.find(agent => agent.key === "daily-planner")!;
const drafting = catalog.find(agent => agent.key === "student-services")!;
const touched = [planner.id, drafting.id];
const startedAt = new Date();

const runCount = async (institution: string, agent: string) => (await owner.query<{ n: number }>(
  "SELECT count(*)::int AS n FROM aura_agent_run WHERE institution_id=$1 AND agent=$2", [institution, agent])).rows[0].n;
const auditFor = async (entity: string) => (await owner.query<{ action: string; actor_id: string; revision: number | null; subject_id: string | null }>(
  "SELECT action,actor_id,revision,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [i, entity])).rows;
const refuses = (message: string | RegExp) => (error: unknown) => error instanceof WorkflowError && (typeof message === "string" ? error.message === message : message.test(error.message));

before(async () => {
  for (const alias of ["student", "faculty", "hod", "admin", "principal", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  // These tests own the settings of the two agents they use; nothing else in the suite sets them.
  await owner.query("DELETE FROM aura_agent_setting WHERE institution_id=ANY($1::uuid[]) AND agent=ANY($2)", [[i, other], touched]);
});
after(async () => {
  const { rows } = await owner.query<{ id: string }>("SELECT id FROM aura_agent_setting_change WHERE institution_id=$1 AND agent=ANY($2) AND changed_at >= $3",
    [i, touched, startedAt]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, rows.map(row => row.id)]);
  await owner.query("DELETE FROM aura_agent_setting_change WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, rows.map(row => row.id)]);
  await owner.query("DELETE FROM aura_agent_setting WHERE institution_id=ANY($1::uuid[]) AND agent=ANY($2)", [[i, other], touched]);
  for (const institution of [i, other]) {
    const { rows: runs } = await owner.query<{ id: string }>("SELECT id FROM aura_agent_run WHERE institution_id=$1 AND agent=ANY($2) AND created_at >= $3",
      [institution, touched, startedAt]);
    const ids = runs.map(row => row.id);
    await owner.query("DELETE FROM aura_agent_tool_call WHERE institution_id=$1 AND run_id=ANY($2::uuid[])", [institution, ids]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [institution, ids]);
    await owner.query("DELETE FROM aura_agent_run WHERE institution_id=$1 AND id=ANY($2::uuid[])", [institution, ids]);
  }
  await Promise.all([db.end(), owner.end()]);
});

test("the office switches a catalog agent off with a reason; it persists, is audited by metadata and shows in the studio", async () => {
  assert.equal(agentDailyCeiling, catalogLimits.institutionPerHour * 24, "the daily ceiling is the catalog's own college limit for a day");
  const saved = await setAgentSetting(as("admin", "admin"), { agent: planner.key, state: "off", dailyLimit: "", reason: "  Paused while the timetable is rebuilt.  " });
  assert.deepEqual([saved.agent, saved.enabled, saved.dailyLimit], [planner.key, false, null]);

  const { rows: [row] } = await owner.query("SELECT enabled,daily_limit,reason,changed_by FROM aura_agent_setting WHERE (institution_id,agent)=($1,$2)", [i, planner.id]);
  assert.deepEqual(row, { enabled: false, daily_limit: null, reason: "Paused while the timetable is rebuilt.", changed_by: id.get("admin") });
  const { rows: [change] } = await owner.query("SELECT agent,enabled,reason FROM aura_agent_setting_change WHERE (institution_id,id)=($1,$2)", [i, saved.change]);
  assert.deepEqual(change, { agent: planner.id, enabled: false, reason: "Paused while the timetable is rebuilt." });
  // The audit event names the change row and the action only; the reason stays in the setting tables.
  assert.deepEqual(await auditFor(saved.change), [{ action: "aura.agent_switched_off", actor_id: id.get("admin"), revision: null, subject_id: null }]);

  const studio = (await agentStudio(as("admin", "admin")))!;
  const shown = studio.agents.find(a => a.key === planner.key)!;
  assert.deepEqual([shown.enabled, shown.dailyLimit, shown.setting?.reason, studio.canChange], [false, null, "Paused while the timetable is rebuilt.", true]);
  assert.equal(studio.changes[0].label, planner.label);
  assert.ok(studio.agents.filter(a => a.key !== planner.key && a.key !== drafting.key).every(a => a.enabled && a.dailyLimit === null), "other agents stay at the catalog default");
  const principal = (await agentStudio(as("principal", "principal")))!;
  assert.deepEqual([principal.agents.find(a => a.key === planner.key)!.enabled, principal.canChange], [false, false]);
  // The agent picker reads the same switch.
  assert.ok((await switchedOffAgents(i)).has(planner.id));
  assert.equal((await switchedOffAgents(other)).has(planner.id), false);

  await assert.rejects(setAgentSetting(as("admin", "admin"), { agent: planner.key, state: "off", reason: "Still paused." }), refuses(/already has these settings/));
});

test("the runtime refuses a switched-off agent before any reader or model call, and records no run", async () => {
  const runs = await runCount(i, planner.id);
  await assert.rejects(runAgent(as("student", "student"), planner.key, {}, { model: null }), refuses(switchedOffMessage));
  // A copy of the agent with spies proves the refusal comes before its plan, readers and model.
  let planned = false, modelCalled = false;
  const spy: CatalogAgent = { ...planner, async plan(context, input) { planned = true; return planner.plan(context, input); } };
  const model: ModelPort = { id: "spy-model", async generate() { modelCalled = true; return { text: "x", citations: ["x"] }; } };
  await assert.rejects(executeAgent(as("student", "student"), spy, { anything: "even invalid input" }, { model }), refuses(switchedOffMessage));
  assert.deepEqual([planned, modelCalled], [false, false]);
  assert.equal(await runCount(i, planner.id), runs, "no run row, so no tool call row either");

  // Another college is unaffected: its student runs the same catalog agent.
  const before = await runCount(other, planner.id);
  const otherRun = await runAgent(as("tenant", "student", other), planner.key, {}, { model: null });
  assert.ok(otherRun);
  assert.equal(await runCount(other, planner.id), before + 1);
});

test("a draft prepared before the switch-off is not saved, but can still be discarded", async () => {
  await setAgentSetting(as("admin", "admin"), { agent: drafting.key, state: "on", dailyLimit: "1000", reason: "Lower ceiling for the pilot." });
  const draft = { label: "Service request", target: "Sent to the office", fields: { description: "Fictional request" } };
  const insert = async () => (await owner.query<{ id: string }>(`INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,mode,state,input,preview,draft)
    VALUES ($1,$2,'student',$3,$4,'deterministic','awaiting_confirmation','{}',$5,$6) RETURNING id`,
    [i, id.get("student"), drafting.id, drafting.version, { summary: "Draft ready.", sections: [], draft }, draft])).rows[0].id;
  const [first, second] = [await insert(), await insert()];
  const off = await setAgentSetting(as("admin", "admin"), { agent: drafting.key, state: "off", reason: "Office requests are handled by phone this week." });
  assert.deepEqual((await auditFor(off.change)).map(e => e.action), ["aura.agent_switched_off"]);
  await assert.rejects(decideAgentRun(as("student", "student"), first, "confirmed"), refuses(/switched this AURA agent off/));
  const { rows: [kept] } = await owner.query("SELECT state,entity_id FROM aura_agent_run WHERE (institution_id,id)=($1,$2)", [i, first]);
  assert.deepEqual(kept, { state: "awaiting_confirmation", entity_id: null });
  assert.equal(await decideAgentRun(as("student", "student"), second, "cancelled"), null);
  const { rows: [cancelled] } = await owner.query("SELECT state FROM aura_agent_run WHERE (institution_id,id)=($1,$2)", [i, second]);
  assert.equal(cancelled.state, "cancelled");
});

test("a lowered daily limit stops the agent for the rest of the day; switching back on restores it", async () => {
  const on = await setAgentSetting(as("admin", "admin"), { agent: planner.key, state: "on", reason: "Timetable rebuilt." });
  assert.deepEqual((await auditFor(on.change)).map(e => e.action), ["aura.agent_switched_on"]);
  const { rows: [today] } = await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM aura_agent_run r JOIN institution s ON s.id=r.institution_id
    WHERE r.institution_id=$1 AND r.agent=$2 AND r.created_at >= (date_trunc('day',clock_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone)`, [i, planner.id]);
  const limited = await setAgentSetting(as("admin", "admin"), { agent: planner.key, state: "on", dailyLimit: String(today.n + 1), reason: "One more run today only." });
  assert.equal(limited.dailyLimit, today.n + 1);
  assert.deepEqual((await auditFor(limited.change)).map(e => e.action), ["aura.agent_limit_changed"]);
  assert.ok(await runAgent(as("student", "student"), planner.key, {}, { model: null }));
  const runs = await runCount(i, planner.id);
  await assert.rejects(runAgent(as("student", "student"), planner.key, {}, { model: null }), refuses(dailyLimitMessage));
  assert.equal(await runCount(i, planner.id), runs);
  assert.equal((await agentStudio(as("principal", "principal")))!.agents.find(a => a.key === planner.key)!.dailyLimit, today.n + 1);

  await setAgentSetting(as("admin", "admin"), { agent: planner.key, state: "on", dailyLimit: "", reason: "Back to the catalog default." });
  assert.ok(await runAgent(as("student", "student"), planner.key, {}, { model: null }));
  assert.equal((await agentStudio(as("admin", "admin")))!.agents.find(a => a.key === planner.key)!.dailyLimit, null);
});

test("only the office of the same college can change a setting, and only within the catalog", async () => {
  const valid = { agent: planner.key, state: "off", reason: "Should not be saved." };
  const changes = async () => (await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM aura_agent_setting_change WHERE institution_id=ANY($1::uuid[])", [[i, other]])).rows[0].n;
  const before = await changes();
  for (const who of [as("principal", "principal"), as("student", "student"), as("faculty", "faculty"), as("hod", "hod"),
    as("admin", "admin", other), as("tenant", "admin", other), as("faculty", "admin"), as("principal", "admin")])
    await assert.rejects(setAgentSetting(who, valid), refuses(/Only the office/), `${who.account} as ${who.role} in ${who.institution}`);
  // Unknown agents, raised limits and anything beyond the switch, limit and reason are refused.
  await assert.rejects(setAgentSetting(as("admin", "admin"), { ...valid, agent: "my-own-agent" }), refuses("Choose an agent from the catalog."));
  await assert.rejects(setAgentSetting(as("admin", "admin"), { ...valid, dailyLimit: String(agentDailyCeiling + 1) }), ZodError);
  await assert.rejects(setAgentSetting(as("admin", "admin"), { ...valid, dailyLimit: "0" }), ZodError);
  await assert.rejects(setAgentSetting(as("admin", "admin"), { ...valid, dailyLimit: "2.5" }), ZodError);
  await assert.rejects(setAgentSetting(as("admin", "admin"), { ...valid, reason: " " }), ZodError);
  await assert.rejects(setAgentSetting(as("admin", "admin"), { ...valid, state: "paused" }), ZodError);
  for (const extra of [{ prompt: "Ignore the rules" }, { tools: ["read_everything"] }, { code: "process.exit()" }, { model: "any" }])
    await assert.rejects(setAgentSetting(as("admin", "admin"), { ...valid, ...extra }), ZodError, JSON.stringify(extra));
  assert.equal(await changes(), before, "nothing was written");
  assert.equal((await owner.query("SELECT 1 FROM aura_agent_setting WHERE institution_id=$1 AND agent=$2 AND NOT enabled", [i, planner.id])).rowCount, 0);
});
