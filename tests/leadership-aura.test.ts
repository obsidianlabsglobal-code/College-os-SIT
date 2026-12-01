// covers: LE-020
// LE-020 Leadership AURA: briefings and decision-support drafts are prepared only for current leadership members, only
// from records those members may already read, deterministically (no model), and a draft is saved only after its owner
// confirms the exact preview. Fictional demo data only.
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { leadershipAgents } from "../lib/aura/agents/leadership";
import { agentRun, catalogFor, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { db } from "../lib/db";
import { actionMeasures, improvementActions } from "../lib/improvement";
import { campusOperations, institutionSummary, operationsReport } from "../lib/reporting";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, owner } from "./aura-agents-support";

let principal: Scope, admin: Scope, faculty: Scope, hod: Scope, student: Scope, outsider: Scope;
const institution = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const created = { actions: [] as string[], runs: [] as string[] };
const leadershipIds = leadershipAgents.map(agent => agent.registryId);

/** The hourly agent limit is per person; age earlier runs so this file stays under it. */
const age = (scope: Scope) => owner.query("UPDATE aura_agent_run SET created_at=created_at-interval '2 hours' WHERE institution_id=$1 AND actor_id=$2",
  [scope.institution, scope.account]);
const start = async (scope: Scope, key: string, input: Record<string, unknown> = {}) => {
  await age(scope);
  const id = await runAgent(scope, key, input, { model: null });
  created.runs.push(id);
  return id;
};
const stored = async (id: string) => (await owner.query<{ state: string; mode: string; model_calls: number; entity_id: string | null; actor_role: string; preview: { summary: string } }>(
  "SELECT state,mode,model_calls,entity_id,actor_role,preview FROM aura_agent_run WHERE institution_id=$1 AND id=$2", [institution, id])).rows[0];
const auditActions = async (id: string) => (await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id",
  [institution, id])).rows.map(row => row.action);
const followUps = async (title: string) => Number((await owner.query("SELECT count(*) FROM improvement_action WHERE institution_id=$1 AND owner_id=$2 AND title=$3",
  [institution, principal.account, title])).rows[0].count);

async function overdueAction(title: string) {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO improvement_action (institution_id,title,measure,owner_id,due_on,created_by,progress)
    VALUES ($1,$2,'Fictional measure for a test',$3,'2001-03-01',$4,10) RETURNING id`, [institution, title, hod.account, principal.account]);
  created.actions.push(row.id);
}

before(async () => {
  assertLocal();
  [principal, admin, faculty, hod, student] = await Promise.all([actor("principal"), actor("admin"), actor("faculty"), actor("hod"), actor("student")]);
  outsider = await actor("outsider", "principal");
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal'", [institution, outsider.account]);
});
after(async () => {
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal'", [institution, outsider.account]);
  const actions = [...created.actions, ...(await owner.query<{ entity_id: string }>("SELECT entity_id FROM aura_agent_run WHERE institution_id=$1 AND id=ANY($2) AND entity_id IS NOT NULL",
    [institution, created.runs])).rows.map(row => row.entity_id)];
  await owner.query("DELETE FROM aura_agent_tool_call WHERE institution_id=$1 AND run_id=ANY($2)", [institution, created.runs]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [institution, [...created.runs, ...actions]]);
  await owner.query("DELETE FROM aura_agent_run WHERE institution_id=$1 AND id=ANY($2)", [institution, created.runs]);
  await owner.query("DELETE FROM improvement_update WHERE institution_id=$1 AND action_id=ANY($2)", [institution, actions]);
  await owner.query("DELETE FROM improvement_action WHERE institution_id=$1 AND id=ANY($2)", [institution, actions]);
  await Promise.all([owner.end(), db.end()]);
});

test("leadership agents are deterministic and offered only to the principal (and the office for the room scenario)", () => {
  assert.equal(leadershipAgents.length, 7);
  for (const agent of leadershipAgents) {
    assert.equal(agent.generation, "deterministic", `${agent.registryId} makes no model call`);
    assert.ok(agent.roles.every(role => role === "principal" || role === "admin"), `${agent.registryId} roles`);
    assert.ok(agent.roles.includes("principal"));
  }
  const offered = (role: Scope["role"]) => catalogFor(role).filter(agent => leadershipIds.includes(agent.id)).map(agent => agent.id).sort();
  assert.deepEqual(offered("principal"), [...leadershipIds].sort());
  assert.deepEqual(offered("admin"), ["AGEX-003"]);
  for (const role of ["faculty", "hod", "student"] as const) assert.deepEqual(offered(role), [], `${role} is offered no leadership agent`);
});

test("a briefing is refused to other roles, other colleges, a claimed role without membership and an ended membership", async () => {
  for (const scope of [admin, faculty, hod, student, { ...principal, institution: fixtures.otherInstitution }, { ...faculty, role: "principal" as const }, outsider]) {
    await assert.rejects(start(scope, "executive-briefing"), /unavailable/);
  }
  // A current principal membership is enough; once it ends, the same person is refused again.
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'principal')", [institution, outsider.account]);
  const id = await start(outsider, "executive-briefing");
  assert.equal((await stored(id)).state, "answered");
  await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role='principal'", [institution, outsider.account]);
  await assert.rejects(start(outsider, "executive-briefing"), /unavailable/);
  assert.equal(await agentRun(outsider, id), null, "an ended member no longer sees their own earlier preview");
});

test("the executive briefing is built only from the principal's own reports, with no model and nothing to confirm", async () => {
  const title = `LE-020 overdue action ${tag}`;
  await overdueAction(title);
  const id = await start(principal, "executive-briefing");
  const row = await stored(id);
  assert.deepEqual([row.state, row.mode, row.model_calls, row.actor_role], ["answered", "deterministic", 0, "principal"]);
  // Each figure in the summary equals what the principal's own domain readers return now.
  const [queue, repairs, actions] = await Promise.all([operationsReport(principal), campusOperations(principal), improvementActions(principal)]);
  const measures = actionMeasures(actions);
  const [, requests, estate, overdue, open] = row.preview.summary.match(/^Briefing for .+: (\d+) open service requests?, (\d+) open estate repairs? and (\d+) of (\d+) open improvement actions overdue\.$/)!;
  assert.deepEqual([requests, estate, overdue, open].map(Number), [queue!.open, repairs!.open, measures.overdue, measures.open]);
  assert.ok(JSON.stringify(row.preview).includes(title), "the overdue action the principal can read is listed");
  const [summary] = await institutionSummary(principal);
  assert.ok(JSON.stringify(row.preview).includes(`Published assignments: ${summary.assignments}`));
  // Tool calls are logged by name and record count, through declared readers only.
  const { rows: tools } = await owner.query<{ tool: string }>("SELECT tool FROM aura_agent_tool_call WHERE institution_id=$1 AND run_id=$2 ORDER BY sequence", [institution, id]);
  assert.deepEqual(tools.map(t => t.tool), ["read_institution_summary", "read_service_queue", "read_quality_indicators", "read_estate_repairs", "read_improvement_actions", "read_weekly_digest"]);
  // A briefing saves nothing: there is no draft to confirm, and the audit row carries no copied text.
  await assert.rejects(decideAgentRun(principal, id, "confirmed"), /no longer waiting/);
  assert.deepEqual(await auditActions(id), ["aura.agent_answered"]);
  const { rows: [auditRow] } = await owner.query("SELECT * FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [institution, id]);
  assert.ok(!JSON.stringify(auditRow).includes(title), "audit is metadata only");
  // Only the owner reads the preview.
  assert.ok((await agentRun(principal, id))?.preview);
  for (const scope of [admin, hod, { ...principal, institution: fixtures.otherInstitution }]) assert.equal(await agentRun(scope, id), null);
});

test("a decision-support draft is saved only on its owner's confirmation, once, and never after cancelling or expiry", async () => {
  await overdueAction(`LE-020 follow-up item ${tag}`);
  const due = new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10);
  const id = await start(principal, "follow-up", { due });
  const run = await agentRun(principal, id);
  assert.equal(run?.state, "awaiting_confirmation");
  const title = String(run!.draft!.fields.draftTitle);
  const edited = `${title} (LE-020 ${tag})`;
  assert.equal(await followUps(edited), 0, "nothing is saved while the draft waits");
  // Other people, other colleges and unknown fields cannot confirm or change it.
  for (const scope of [admin, hod, faculty, { ...principal, institution: fixtures.otherInstitution }]) await assert.rejects(decideAgentRun(scope, id, "confirmed"), /unavailable/);
  await assert.rejects(decideAgentRun(principal, id, "confirmed", { owner: admin.account }), /draft's own fields/);
  assert.equal(await followUps(edited), 0);
  // The owner confirms an edited title: exactly one task with that title is saved; a second confirm replays it.
  const saved = await decideAgentRun(principal, id, "confirmed", { draftTitle: edited });
  assert.ok(saved?.entity);
  assert.equal((await decideAgentRun(principal, id, "confirmed"))?.entity, saved.entity);
  assert.equal(await followUps(edited), 1);
  const after = await stored(id);
  assert.deepEqual([after.state, after.entity_id, after.mode, after.model_calls], ["confirmed", saved.entity, "deterministic", 0]);
  assert.deepEqual(await auditActions(id), ["aura.agent_draft_prepared", "aura.agent_draft_confirmed"]);
  assert.deepEqual(await auditActions(saved.entity), ["improvement.created"]);

  // A cancelled draft cannot be confirmed later.
  const cancelled = await start(principal, "follow-up", { due });
  await decideAgentRun(principal, cancelled, "cancelled");
  await assert.rejects(decideAgentRun(principal, cancelled, "confirmed", { draftTitle: `Cancelled ${tag}` }), /no longer waiting/);
  assert.equal(await followUps(`Cancelled ${tag}`), 0);
  // An expired draft is refused and saves nothing.
  const expired = await start(principal, "follow-up", { due });
  await owner.query("UPDATE aura_agent_run SET expires_at=clock_timestamp()-interval '1 minute' WHERE institution_id=$1 AND id=$2", [institution, expired]);
  await assert.rejects(decideAgentRun(principal, expired, "confirmed", { draftTitle: `Expired ${tag}` }), /expired/);
  assert.equal(await followUps(`Expired ${tag}`), 0);
  assert.equal((await stored(expired)).state, "awaiting_confirmation");
});
