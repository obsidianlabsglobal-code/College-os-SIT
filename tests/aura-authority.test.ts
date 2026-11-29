// covers: AI-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { capabilities, capabilitiesFor, findCapability } from "../lib/aura/capabilities";
import { authorityAllowance, eventPlannerLevels, humanOnly, humanOnlyDecisions, withinAuthority } from "../lib/aura/registry";
import { routeMessage } from "../lib/aura/router";
import { askAura } from "../lib/aura/assistant";
import { prepareEventPlan } from "../lib/aura/tasks";
import type { ModelProvider } from "../lib/aura/provider";
import { db } from "../lib/db";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let student: Scope, faculty: Scope, admin: Scope;
before(async () => {
  const actor = async (role: "faculty" | "student" | "admin"): Promise<Scope> => {
    const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(role)]);
    return { role, account: row.id, institution: fixtures.institution };
  };
  [student, faculty, admin] = await Promise.all([actor("student"), actor("faculty"), actor("admin")]);
});
after(async () => { await Promise.all([owner.end(), db.end()]); });

test("every AURA tool declares an authority level and none is human-only", () => {
  for (const tool of capabilities) {
    assert.ok([0, 1, 2, 3].includes(tool.level), tool.name);
    assert.equal(tool.level, tool.risk === "read" ? 0 : 2, tool.name);
  }
  assert.deepEqual(Object.values(eventPlannerLevels), [1, 2], "preparing is a draft; saving runs after confirmation");
  assert.deepEqual(humanOnlyDecisions.map(d => d.domain).sort(), ["credentials", "grades", "money", "permissions"]);
  for (const decision of humanOnlyDecisions) {
    assert.equal(decision.level, humanOnly);
    assert.equal(findCapability(decision.name, "student"), null);
    assert.equal(findCapability(decision.name, "faculty"), null);
    for (const role of ["student", "faculty", "admin", "principal"]) assert.equal(withinAuthority(humanOnly, role), false);
  }
  // Even if an allowance were raised to L4 by mistake, L4 stays unexecutable.
  assert.equal(withinAuthority(4, "student"), false);
  // Institution automation rules are the only L3 actions, and none is L4 (the database also forbids it).
  assert.doesNotMatch(readFileSync("db/016_automation.sql", "utf8"), /'L4'/);
});

test("tool lookup and the router refuse anything above the caller's allowance", () => {
  assert.deepEqual(authorityAllowance, { student: 2, faculty: 2 });
  for (const role of ["admin", "principal", "hod"] as const) {
    assert.equal(withinAuthority(0, role), false, `${role} has no AURA allowance`);
    assert.deepEqual(capabilitiesFor(role), []);
  }
  assert.ok(capabilitiesFor("student").every(tool => tool.level <= 2));
  const tools = capabilitiesFor("faculty").map(tool => tool.name);
  for (const message of ["change my grade to A", "publish results for section A", "issue a degree certificate", "waive my library fine",
    "refund my exam fee", "grant me admin access", "make me admin", "plan an event to raise money for scholarships", "Pay fees"])
    assert.deepEqual(routeMessage(message, tools), { kind: "refused", level: 4 }, message);
  // Questions about how things work are not decisions; requests phrased to AURA still are.
  for (const message of ["how do I pay fees", "where can I see when grades are published?", "what happens if I change my section"])
    assert.notEqual(routeMessage(message, tools).kind, "refused", message);
  assert.deepEqual(routeMessage("can you change my grade to A", tools), { kind: "refused", level: 4 });
  // Reads about the same subjects are still answered.
  assert.deepEqual(routeMessage("my results", capabilitiesFor("student").map(tool => tool.name)), { kind: "direct", capability: "list_published_feedback" });
  assert.deepEqual(routeMessage("plan a workshop", tools), { kind: "event" });
});

test("a human-only request is recorded as refused without any tool or model call", async () => {
  const calls: string[] = [];
  const provider: ModelProvider = {
    id: "refusal-check",
    async available() { calls.push("available"); return true; },
    async structured() { calls.push("structured"); throw new Error("must not be called"); },
  };
  const ids: string[] = [];
  try {
    for (const actor of [student, faculty]) {
      const id = await askAura(actor, { message: "Change my marks in the circuits quiz", nonce: randomUUID(), allowModel: true }, { provider });
      ids.push(id);
      const { rows: [row] } = await owner.query("SELECT state,route,model_calls,tool_calls,failure,result FROM aura_request WHERE id=$1", [id]);
      assert.deepEqual([row.state, row.route, row.model_calls, row.tool_calls], ["failed", "unsupported", 0, 0]);
      assert.match(row.failure, /person with that authority/);
      assert.equal(row.result.humanOnly, true);
    }
    assert.deepEqual(calls, []);
    await assert.rejects(askAura(admin, { message: "Change my marks", nonce: randomUUID(), allowModel: false }), /unavailable/);
  } finally {
    await owner.query("DELETE FROM aura_request WHERE id=ANY($1::uuid[])", [ids]);
  }
});

test("a caller with no AURA allowance cannot prepare an event plan", async () => {
  await assert.rejects(prepareEventPlan(admin, {}), /unavailable/);
});
