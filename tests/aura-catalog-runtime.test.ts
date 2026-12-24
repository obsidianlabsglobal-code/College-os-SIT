// covers: AGST-001, AGST-012
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, agentRuns, catalogFor, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { catalog } from "../lib/aura/catalog/index";
import { findCapability } from "../lib/aura/capabilities";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, clearRuns, owner } from "./aura-catalog-support";

after(async () => { await Promise.all([owner.end(), db.end()]); });

test("every catalog agent is a well-formed registry entry", () => {
  for (const agent of catalog) {
    assert.match(agent.id, /^[A-Z]{2,6}-\d{3}$/);
    assert.match(agent.key, /^[a-z0-9-]{3,60}$/);
    assert.ok(agent.roles.length && agent.tools.length && agent.maxToolCalls >= 1 && agent.maxToolCalls <= 12, agent.id);
    for (const tool of agent.tools) assert.match(tool.name, /^[a-z_]{3,60}$/, agent.id);
    assert.ok(!/AG[A-Z]{2}-\d|_/.test(agent.label + agent.purpose), `${agent.id} shows an internal code on screen`);
  }
});

test("daily planner reads only the student's own records and logs each tool", async () => {
  const [student, faculty, tenant] = await Promise.all([actor("student", "student"), actor("faculty", "faculty"), actor("tenant", "student", fixtures.otherInstitution)]);
  await clearRuns([student, faculty, tenant]);
  assert.ok(catalogFor("student").some(agent => agent.id === "AGST-001"));
  assert.ok(!catalogFor("faculty").some(agent => agent.id === "AGST-001"));
  await assert.rejects(() => runAgent(faculty, "daily-planner", {}), /unavailable/);
  await assert.rejects(() => runAgent({ ...tenant, institution: fixtures.institution }, "daily-planner", {}), /unavailable/);
  await assert.rejects(() => runAgent(student, "daily-planner", { day: "next-year" }));
  await assert.rejects(() => runAgent(student, "daily-planner", { day: "today", role: "admin" }), "unknown fields are rejected");
  const id = await runAgent(student, "daily-planner", { day: "today" });
  const run = await agentRun(student, id);
  assert.equal(run?.state, "answered");
  assert.deepEqual(run?.tools, ["list_day_classes", "list_pending_work"]);
  assert.equal(run?.model_calls, 0);
  assert.equal(run?.preview?.sections.length, 3);
  for (const section of run!.preview!.sections) for (const item of section.items) assert.ok(item.source && (!item.href || item.href.startsWith("/")));
  assert.equal(await agentRun(faculty, id), null, "another member cannot open the run");
  assert.equal(await agentRun(tenant, id), null);
  await owner.query("UPDATE aura_agent_run SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [id]);
  assert.equal((await agentRun(student, id))?.preview, null, "an old run no longer shows copied records");
  const { rows: [audit] } = await owner.query("SELECT action FROM audit_event WHERE entity_id=$1", [id]);
  assert.equal(audit.action, "aura.agent_answered");
});

test("student services prepares a request that is saved only on the owner's confirmation", async () => {
  const [student, outsider] = await Promise.all([actor("student", "student"), actor("outsider", "student")]);
  await clearRuns([student, outsider]);
  const before = Number((await owner.query("SELECT count(*) FROM service_request WHERE institution_id=$1 AND student_id=$2", [student.institution, student.account])).rows[0].count);
  const checkOnly = await runAgent(student, "student-services", {});
  assert.equal((await agentRun(student, checkOnly))?.state, "answered");
  await assert.rejects(() => decideAgentRun(student, checkOnly, "confirmed"), /no longer waiting/);

  const id = await runAgent(student, "student-services", { kind: "letter", details: "Fictional bonafide letter for a scholarship form" });
  const run = await agentRun(student, id);
  assert.equal(run?.state, "awaiting_confirmation");
  assert.equal(run?.draft?.fields.description, "Letter or certificate: Fictional bonafide letter for a scholarship form");
  await assert.rejects(() => decideAgentRun(outsider, id, "confirmed"), /unavailable/);
  await assert.rejects(() => decideAgentRun(student, id, "confirmed", { status: "resolved" }), /own fields/);
  const count = async () => Number((await owner.query("SELECT count(*) FROM service_request WHERE institution_id=$1 AND student_id=$2", [student.institution, student.account])).rows[0].count);
  assert.equal(await count(), before, "nothing is saved before confirmation");

  const edited = "Letter or certificate: Fictional bonafide letter, two copies";
  const results = await Promise.allSettled([decideAgentRun(student, id, "confirmed", { description: edited }), decideAgentRun(student, id, "confirmed", { description: edited })]);
  assert.equal(results.filter(result => result.status === "fulfilled").length >= 1, true);
  assert.equal(await count(), before + 1, "concurrent confirmations save exactly one request");
  const saved = await agentRun(student, id);
  assert.equal(saved?.state, "confirmed");
  const { rows: [request] } = await owner.query("SELECT description FROM service_request WHERE id=$1", [saved!.entity_id]);
  assert.equal(request.description, edited);
  assert.equal((await decideAgentRun(student, id, "confirmed"))?.entity, saved!.entity_id, "a replayed confirmation returns the saved record");
  assert.equal(await count(), before + 1);

  const cancelled = await runAgent(student, "student-services", { kind: "other", details: "Fictional request to discard" });
  assert.equal(await decideAgentRun(student, cancelled, "cancelled"), null);
  await assert.rejects(() => decideAgentRun(student, cancelled, "confirmed"), /no longer waiting/);
  const expired = await runAgent(student, "student-services", { kind: "other", details: "Fictional request that expires" });
  await owner.query("UPDATE aura_agent_run SET expires_at=clock_timestamp()-interval '1 minute' WHERE id=$1", [expired]);
  await assert.rejects(() => decideAgentRun(student, expired, "confirmed"), /expired/);
  assert.equal(await count(), before + 1);
  assert.ok((await agentRuns(student)).length >= 4);
  await owner.query("DELETE FROM service_request WHERE id=$1", [saved!.entity_id]);
});

test("the hourly admission limit bounds runs per member", async () => {
  const student = await actor("student", "student");
  await clearRuns([student]);
  await owner.query(`INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,mode,state,input)
    SELECT $1,$2,'student','AGST-001',1,'deterministic','answered','{}'::jsonb FROM generate_series(1,60)`, [student.institution, student.account]);
  await assert.rejects(() => runAgent(student, "daily-planner", {}), /limit/);
  await clearRuns([student]);
});

test("a request the office has not opened yet counts as open, and the kind chosen decides its desk", async () => {
  const student = await actor("student", "student");
  await clearRuns([student]);
  const listRequests = findCapability("list_my_requests", "student") as unknown as { run(scope: Scope, query: string): Promise<{ summary: string }> };
  const count = async () => Number(/^(\d+) open/.exec((await agentRun(student, await runAgent(student, "student-services", {})))!.preview!.summary)![1]);
  const spoken = async () => Number(/; (\d+) still open/.exec((await listRequests.run(student, "")).summary)?.[1] ?? 0);
  const [open, said] = [await count(), await spoken()];
  const saved: string[] = [];
  try {
    for (const [kind, category] of [["fees", "fees"], ["transport", "transport"], ["records", "examinations"], ["other", "other"], ["letter", "enrollment_letter"]]) {
      const id = await runAgent(student, "student-services", { kind, details: `Fictional ${kind} question for the office` });
      saved.push((await decideAgentRun(student, id, "confirmed"))!.entity);
      assert.equal((await owner.query("SELECT category FROM service_request WHERE id=$1", [saved.at(-1)])).rows[0].category, category);
    }
    assert.deepEqual([await count(), await spoken()], [open + 5, said + 5], "all five wait as submitted");
  } finally {
    await owner.query("DELETE FROM service_request WHERE id=ANY($1::uuid[])", [saved]);
  }
});
