// covers: AI-012
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { askAura, auraRequest } from "../lib/aura/assistant";
import { checkPlan, executePlan, maxPlanSteps, plans, type PlanStep } from "../lib/aura/orchestrator";
import { routeMessage } from "../lib/aura/router";
import { capabilitiesFor } from "../lib/aura/capabilities";
import type { ModelProvider } from "../lib/aura/provider";
import { db } from "../lib/db";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let student: Scope, faculty: Scope, admin: Scope;
const created: string[] = [];
const noModel: ModelProvider = { id: "no-model", async available() { throw new Error("no model"); }, async structured() { throw new Error("no model"); } };
const ask = async (scope: Scope, message: string) => {
  const id = await askAura(scope, { message, nonce: randomUUID(), allowModel: true }, { provider: noModel });
  created.push(id);
  return id;
};
before(async () => {
  const actor = async (role: "faculty" | "student" | "admin"): Promise<Scope> => {
    const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(role)]);
    return { role, account: row.id, institution: fixtures.institution };
  };
  [student, faculty, admin] = await Promise.all([actor("student"), actor("faculty"), actor("admin")]);
});
after(async () => {
  try { await owner.query("DELETE FROM aura_request WHERE id=ANY($1::uuid[])", [created]); }
  finally { await Promise.all([owner.end(), db.end()]); }
});

test("declared plans are valid, bounded and read-only; invalid plans are refused before any step runs", () => {
  for (const role of ["student", "faculty"] as const) {
    assert.equal(checkPlan(plans[role].steps, role), null, role);
    assert.ok(plans[role].steps.length <= maxPlanSteps);
  }
  assert.equal(maxPlanSteps, 5);
  const six = capabilitiesFor("student").filter(tool => tool.level === 0).slice(0, 6).map(tool => ({ tool: tool.name })) as PlanStep[];
  assert.equal(six.length, 6);
  assert.match(checkPlan(six, "student")!, /between one and five/);
  assert.match(checkPlan([], "student")!, /between one and five/);
  assert.match(checkPlan([{ tool: "prepare_event_draft" }], "student")!, /not available/, "a write never joins a plan");
  assert.match(checkPlan([{ tool: "list_pending_evaluations" }], "student")!, /not available/, "another role's tool");
  assert.match(checkPlan(plans.student.steps, "admin")!, /not available/);
  assert.match(checkPlan([{ tool: "list_my_timetable", needs: "get_next_class" }, { tool: "get_next_class" }], "student")!, /depends/);
  assert.match(checkPlan([{ tool: "list_notices" }, { tool: "list_notices" }], "student")!, /repeated/);
  assert.deepEqual(routeMessage("Brief me", capabilitiesFor("student").map(tool => tool.name)), { kind: "plan" });
  assert.deepEqual(routeMessage("what's on today?", capabilitiesFor("faculty").map(tool => tool.name)), { kind: "plan" });
});

test("a failed step skips its dependants while independent steps still run, and a hung step times out", async () => {
  const fake = (bad: Set<string>, hang = new Set<string>()) => async (tool: string) => {
    if (hang.has(tool)) return new Promise<never>(() => undefined);
    if (bad.has(tool)) throw new Error("down");
    return { summary: tool, items: [], source: "test", checkedAt: new Date().toISOString() };
  };
  const first = await executePlan(student, plans.student.steps, fake(new Set(["get_next_class"])));
  assert.deepEqual(first.outcomes.map(o => [o.tool, o.status]), [
    ["get_next_class", "failed"], ["list_my_timetable", "skipped"], ["list_pending_assignments", "succeeded"], ["list_notices", "succeeded"]]);
  assert.equal(first.toolCalls, 3);
  const hung = await executePlan(student, plans.student.steps, fake(new Set(), new Set(["list_notices"])));
  assert.equal(hung.outcomes.at(-1)!.status, "failed");
  assert.equal(hung.outcomes.filter(o => o.status === "succeeded").length, 3);
  await assert.rejects(executePlan(admin, plans.student.steps, fake(new Set())), /not available/);
});

test("“Brief me” runs the caller's plan against the database with no model call and stores step metadata only", async () => {
  for (const [scope, tools] of [[student, plans.student.steps], [faculty, plans.faculty.steps]] as const) {
    const id = await ask(scope, "Brief me");
    const { rows: [row] } = await owner.query("SELECT state,route,capability,model_calls,tool_calls,result FROM aura_request WHERE id=$1", [id]);
    assert.deepEqual([row.state, row.route, row.model_calls, row.tool_calls], ["succeeded", "direct", 0, tools.length]);
    assert.equal(row.capability, plans[scope.role as "student" | "faculty"].name);
    assert.deepEqual(row.result.steps.map((s: { tool: string; status: string }) => [s.tool, s.status]), tools.map(s => [s.tool, "succeeded"]));
    assert.ok(row.result.steps.every((s: object) => Object.keys(s).sort().join() === "label,status,tool"), "no records are persisted");
    const shown = await auraRequest(scope, id);
    const steps = shown!.result!.steps as { summary?: string }[];
    assert.ok(steps.every(step => typeof step.summary === "string"), "records are read again for display");
    assert.equal(await auraRequest(scope.role === "student" ? faculty : student, id), null, "another person never sees the plan");
  }
  await assert.rejects(askAura(admin, { message: "Brief me", nonce: randomUUID(), allowModel: false }), /unavailable/);
  await assert.rejects(askAura({ ...student, institution: fixtures.otherInstitution }, { message: "Brief me", nonce: randomUUID(), allowModel: false }));
});
