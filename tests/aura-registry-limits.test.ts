// covers: AI-002, AI-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { admissionLimits, capabilities, capabilitiesFor, findCapability } from "../lib/aura/capabilities";
import { eventPlanner } from "../lib/aura/registry";
import { routeMessage } from "../lib/aura/router";
import { prepareEventPlan } from "../lib/aura/tasks";
import { askAura } from "../lib/aura/assistant";
import { changeClub } from "../lib/clubverse";
import { db } from "../lib/db";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let faculty: Scope, student: Scope, admin: Scope;

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) {
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  }
  const actor = async (role: "faculty" | "student" | "admin"): Promise<Scope> => {
    const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(role)]);
    return { role, account: row.id, institution: fixtures.institution };
  };
  [faculty, student, admin] = await Promise.all([actor("faculty"), actor("student"), actor("admin")]);
});
after(async () => { await Promise.all([owner.end(), db.end()]); });

test("every AURA tool declares its version, roles, domain service, limits and confirmation boundary", () => {
  assert.ok(capabilities.length > 0);
  assert.equal(new Set(capabilities.map(tool => tool.name)).size, capabilities.length);
  for (const tool of capabilities) {
    assert.ok(Number.isInteger(tool.version) && tool.version > 0, tool.name);
    assert.ok(tool.roles.length > 0 && tool.roles.every(role => role === "student" || role === "faculty"), tool.name);
    assert.ok(tool.domainService && tool.permission, tool.name);
    assert.equal(tool.modelCallsForToolExecution, 0);
    assert.ok(tool.sqlStatementTimeoutMs > 0);
    assert.ok(tool.rateLimits.actorPerHour > 0 && tool.rateLimits.institutionPerHour >= tool.rateLimits.actorPerHour);
    if (tool.risk === "read") {
      assert.equal(tool.approval, "none");
      assert.ok("run" in tool, `${tool.name} must execute through a domain read`);
      assert.deepEqual(tool.rateLimits, admissionLimits);
    } else {
      assert.match(tool.approval, /owner confirmation/);
      assert.equal("run" in tool, false, "a write tool never runs directly");
      // The declared preview limit is the one tasks.ts enforces.
      assert.equal(tool.rateLimits.actorPerHour, eventPlanner.limits.actorPerHour);
      assert.equal(tool.rateLimits.institutionPerHour, eventPlanner.limits.institutionPerHour);
    }
  }
  assert.equal(eventPlanner.maxModelCalls, 0);
  assert.equal(eventPlanner.approval, "task_owner_confirmation");
});

test("the registry filters tools by role and the router only routes to declared tools", () => {
  assert.deepEqual(capabilitiesFor("admin"), []);
  assert.equal(findCapability("list_my_attendance", "faculty"), null);
  assert.equal(findCapability("list_pending_evaluations", "student"), null);
  assert.ok(findCapability("list_pending_evaluations", "faculty"));
  assert.equal(findCapability("delete_everything", "student"), null);
  const studentTools = capabilitiesFor("student").map(tool => tool.name);
  assert.deepEqual(routeMessage("my attendance", studentTools), { kind: "direct", capability: "list_my_attendance" });
  assert.deepEqual(routeMessage("my attendance", capabilitiesFor("faculty").map(tool => tool.name)), { kind: "interpret" });
});

async function club() {
  const id = await changeClub(faculty, { operation: "draft", name: `Limit club ${randomUUID()}`, purpose: "Plan campus activities.",
    rules: "Attend orientation.", joining: "open", category: "technical", audience: "campus" });
  await changeClub(faculty, { operation: "proposal", id, revision: 0, next: "submitted" });
  await changeClub(admin, { operation: "proposal", id, revision: 1, next: "under_review" });
  await changeClub(admin, { operation: "proposal", id, revision: 2, next: "approved" });
  return id;
}

test("event previews are bounded per account and per institution each hour", async () => {
  const id = await club();
  const at = (offset: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
    .format(new Date(Date.now() + offset)).replace(" ", "T");
  const input = { club: id, title: "Limit check", location: "Lab", requirements: "None.", starts: at(3600000), ends: at(7200000), audience: "eligible", capacity: 10 };
  const filler: string[] = [];
  const fill = async (actor: Scope, count: number) => {
    if (count <= 0) return;
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO aura_task (institution_id,club_id,actor_id,actor_role,agent,agent_version,provider,payload)
       SELECT $1,$2,$3,$4,$5,1,'deterministic','{}'::jsonb FROM generate_series(1,$6) RETURNING id`,
      [actor.institution, id, actor.account, actor.role, eventPlanner.id, count]);
    filler.push(...rows.map(row => row.id));
  };
  const recent = async (actor?: Scope) => (await owner.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM aura_task WHERE institution_id=$1 AND ($2::text IS NULL OR actor_id=$2) AND created_at > clock_timestamp()-interval '1 hour'`,
    [fixtures.institution, actor?.account ?? null])).rows[0].n;
  try {
    await fill(faculty, eventPlanner.limits.actorPerHour - await recent(faculty));
    await assert.rejects(prepareEventPlan(faculty, input), /limit has been reached/);
    // Another officer is still admitted until the institution total is reached.
    await changeClub(student, { operation: "join", club: id });
    await changeClub(faculty, { operation: "grant", club: id, person: student.account, kind: "officer" });
    const admitted = await prepareEventPlan(student, input);
    filler.push(admitted);
    await fill(faculty, eventPlanner.limits.institutionPerHour - await recent());
    await assert.rejects(prepareEventPlan(student, input), /limit has been reached/);
    // A task older than an hour no longer counts.
    await owner.query("UPDATE aura_task SET created_at=clock_timestamp()-interval '2 hours' WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.institution, filler]);
    filler.push(await prepareEventPlan(faculty, input));
  } finally {
    await owner.query("DELETE FROM aura_invocation WHERE institution_id=$1 AND task_id=ANY($2::uuid[])", [fixtures.institution, filler]);
    await owner.query("DELETE FROM aura_task WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.institution, filler]);
  }
});

test("AURA requests are bounded per account each hour, and the limit holds no matter the route", async () => {
  const created: string[] = [];
  try {
    const { rows: [{ n }] } = await owner.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM aura_request WHERE institution_id=$1 AND actor_id=$2 AND created_at > clock_timestamp()-interval '1 hour'",
      [student.institution, student.account]);
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO aura_request (institution_id,actor_id,actor_role,nonce,message,state,finished_at,route,result)
       SELECT $1,$2,'student',gen_random_uuid(),'my timetable','succeeded',clock_timestamp(),'direct','{}'::jsonb FROM generate_series(1,$3) RETURNING id`,
      [student.institution, student.account, Math.max(0, admissionLimits.actorPerHour - n)]);
    created.push(...rows.map(row => row.id));
    await assert.rejects(askAura(student, { message: "My timetable", nonce: randomUUID(), allowModel: false }), /request limit for this hour/);
    // The faculty account is counted separately.
    created.push(await askAura(faculty, { message: "My timetable", nonce: randomUUID(), allowModel: false }));
  } finally {
    await owner.query("DELETE FROM aura_request WHERE institution_id=$1 AND id=ANY($2::uuid[])", [fixtures.institution, created]);
  }
});
