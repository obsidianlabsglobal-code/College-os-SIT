// covers: AI-005, AI-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { z } from "zod";
import { askAura, spendSummary } from "../lib/aura/assistant";
import { decideEventPlan, prepareEventPlan } from "../lib/aura/tasks";
import { reserveFeatureSpend } from "../lib/aura/spend";
import { changeClub } from "../lib/clubverse";
import { db } from "../lib/db";
import { geminiFreeNotice } from "../lib/providers/ai";
import { geminiEndpoint } from "../lib/providers/gemini";
import { rateRefusals } from "../lib/providers/gemini-calls";
import { guardRefusals } from "../lib/providers/personal-data";
import type { ModelProvider, ModelResult } from "../lib/aura/provider";
import { demoEmail, fixtures } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// The typed-request assistant (lib/aura/assistant.ts) on the one AI switch. Gemini answers through a stub transport that
// records exactly what would have been sent; no real Gemini or Anthropic call is made. Fictional college and members only.

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution;
const started = new Date();
const tag = randomUUID().slice(0, 8);
const model = "gemini-test-flash-lite"; // fictional id: the code never assumes a real model id
let student: Scope, faculty: Scope, admin: Scope;

const gemini = (extra: Record<string, string> = {}) => ({ NEXUS_AI_PROVIDER: "gemini", GEMINI_API_KEY: "stub-gemini-key-never-sent",
  GEMINI_INSTITUTIONS: i, GEMINI_MODEL_ROUTINE: model, GEMINI_RPM: "1000", GEMINI_RPD: "100000", ...extra }) as unknown as NodeJS.ProcessEnv;
const anthropic = (extra: Record<string, string> = {}) => ({ AURA_MODEL_ENABLED: "true", ANTHROPIC_API_KEY: "test-double-not-sent", AURA_MODEL_INSTITUTIONS: i,
  AURA_MODEL_PRICES: JSON.stringify({ "claude-haiku-5-5": { input: 0.1, output: 0.5 }, "claude-opus-5-5": { input: 4, output: 20 } }), ...extra }) as unknown as NodeJS.ProcessEnv;
const proposal = (fields: Record<string, unknown>) => ({ intent: "explain", capability: null, reply: "", uncertainty: null, event: null, ...fields });

// ---- stub Gemini transport ----
type Sent = { url: string; method: string; key: string | null; body: Record<string, unknown> | null; raw: string };
function stubGemini(answer: (system: string, message: string) => unknown, responseId = `gem_resp_${tag}`) {
  const sent: Sent[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input), raw = String(init?.body ?? ""), method = init?.method ?? "GET";
    const body = raw ? JSON.parse(raw) as Record<string, unknown> : null;
    sent.push({ url, method, key: new Headers(init?.headers).get("x-goog-api-key"), body, raw });
    if (!url.startsWith(geminiEndpoint)) throw new Error(`unexpected address ${url}`);
    if (method === "GET") return Response.json({ name: `models/${model}` });
    const system = (body!.systemInstruction as { parts: { text: string }[] }).parts[0].text;
    const message = (body!.contents as { parts: { text: string }[] }[])[0].parts[0].text;
    return Response.json({
      candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(answer(system, message)) }] }, finishReason: "STOP", index: 0 }],
      usageMetadata: { promptTokenCount: 812, candidatesTokenCount: 40, thoughtsTokenCount: 12, totalTokenCount: 864 }, modelVersion: model, responseId });
  }) as typeof globalThis.fetch;
  return { fetch, sent, posts: () => sent.filter(call => call.method === "POST") };
}

// A test double in place of the Gemini client: proves the guard runs even when the client itself is replaced.
function double(script: (request: { system: string; message: string }) => ModelResult<unknown>) {
  const calls: { model: string; system: string; message: string }[] = [];
  const provider: ModelProvider = {
    id: "test-double",
    async available() { return true; },
    async structured<T extends z.ZodType>(request: { model: string; system: string; message: string }) {
      calls.push(request);
      return script(request) as ModelResult<z.infer<T>>;
    },
  };
  return { provider, calls };
}
const usage = { input: 900, output: 300, cacheRead: 0, cacheWrite: 0 };
const ok = (parsed: unknown): ModelResult<unknown> => ({ ok: true, parsed, usage, requestId: `gem_double_${tag}`, model, stopReason: "STOP", latencyMs: 9 });

async function actor(role: "faculty" | "student" | "admin"): Promise<Scope> {
  const { rows: [row] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(role)]);
  return { role, account: row.id, institution: i };
}
const row = async (id: string) => (await owner.query("SELECT * FROM aura_request WHERE id=$1", [id])).rows[0];
const calls = async (id: string) => (await owner.query("SELECT * FROM aura_model_call WHERE request_id=$1 ORDER BY sequence", [id])).rows;
const providerCalls = async () => (await owner.query("SELECT * FROM ai_provider_call WHERE provider='gemini' AND created_at >= $1 ORDER BY created_at", [started])).rows;
const ask = (scope: Scope, message: string, deps = {}, allowModel = true) => askAura(scope, { message, nonce: randomUUID(), allowModel }, deps);

// A club the student leads, named after the student (a member name in a record value, not only in the typed message).
async function officerClub() {
  // Letters only: a random suffix made mostly of digits looks like a phone or roll number and the guard rightly hides it, name and all.
  const name = `Asha Sen robotics circle ${`${tag}${randomUUID().slice(0, 4)}`.replace(/\d/g, digit => "ghijklmnop"[Number(digit)])}`;
  const club = await changeClub(faculty, { operation: "draft", name, purpose: "Plan workshops.", rules: "Be kind.", joining: "open", category: "technical", audience: "campus" });
  await changeClub(faculty, { operation: "proposal", id: club, revision: 0, next: "submitted" });
  await changeClub(admin, { operation: "proposal", id: club, revision: 1, next: "under_review" });
  await changeClub(admin, { operation: "proposal", id: club, revision: 2, next: "approved" });
  await changeClub(student, { operation: "join", club });
  await changeClub(faculty, { operation: "grant", club, person: student.account, kind: "officer" });
  return { club, name };
}

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  [student, faculty, admin] = await Promise.all([actor("student"), actor("faculty"), actor("admin")]);
});
afterEach(async () => {
  await owner.query("DELETE FROM aura_model_call WHERE created_at >= $1", [started]);
  await owner.query("DELETE FROM aura_request WHERE created_at >= $1", [started]);
});
after(async () => {
  await owner.query("DELETE FROM ai_provider_call WHERE created_at >= $1", [started]);
  await Promise.all([owner.end(), db.end()]);
});

test("off by default; Gemini needs every setting and the per-message allow step names Google Gemini", async () => {
  const off = await ask(student, "Explain recursion with a short example", { env: {} as NodeJS.ProcessEnv });
  assert.match((await row(off)).failure, /Model assistance is turned off/);
  const unapproved = await ask(student, "Explain recursion with a short example", { env: gemini({ GEMINI_INSTITUTIONS: fixtures.otherInstitution }) });
  assert.equal((await row(unapproved)).failure, "Gemini is not approved for this college's data.");
  const noModel = await ask(student, "Explain recursion with a short example", { env: gemini({ GEMINI_MODEL_ROUTINE: "" }) });
  assert.match((await row(noModel)).failure, /No Gemini model is set/);
  // Gemini selected: Anthropic settings alone do not open the Anthropic path.
  const both = await ask(student, "Explain recursion with a short example", { env: { ...anthropic(), ...gemini({ GEMINI_API_KEY: "" }) } });
  assert.match((await row(both)).failure, /No Gemini API key/);
  const stub = stubGemini(() => { throw new Error("must not be called"); });
  const notAllowed = await ask(student, "Explain recursion with a short example", { env: gemini(), fetch: stub.fetch }, false);
  assert.equal((await row(notAllowed)).failure, "Allow this message to be sent to Google Gemini before requesting model assistance.");
  for (const id of [off, unapproved, noModel, both, notAllowed]) {
    assert.equal((await row(id)).state, "failed");
    assert.equal((await calls(id)).length, 0);
  }
  assert.equal(stub.sent.length, 0, "nothing reaches Gemini before every setting and the allow step");
  // Wrong role, another college and a non-member are refused before anything is recorded.
  await assert.rejects(ask(admin, "Explain recursion", { env: gemini() }), /unavailable/);
  await assert.rejects(ask({ ...student, institution: fixtures.otherInstitution }, "Explain recursion", { env: gemini() }), /unavailable/);
  await assert.rejects(ask({ ...student, role: "faculty" }, "Explain recursion", { env: gemini() }), /unavailable/);

  const summary = await spendSummary(student, gemini());
  assert.deepEqual([summary.gate, summary.provider, summary.routineModel, summary.notice], [null, "Google Gemini", model, geminiFreeNotice]);
  assert.equal((await spendSummary(student, gemini({ GEMINI_INSTITUTIONS: "" }))).gate, "Gemini is not approved for this college's data.");
  const anthropicSummary = await spendSummary(student, anthropic());
  assert.deepEqual([anthropicSummary.gate, anthropicSummary.provider, anthropicSummary.notice], [null, "Anthropic", null]);
});

test("a typed request is answered by Gemini through the stub transport, reserved and settled at 0 with the response id kept", async () => {
  const stub = stubGemini(() => proposal({ intent: "explain", reply: "Recursion is when a function calls itself on a smaller input.", uncertainty: null }));
  const id = await ask(student, "Explain recursion with a short example", { env: gemini(), fetch: stub.fetch });
  const saved = await row(id);
  assert.equal(saved.state, "succeeded", saved.failure);
  assert.deepEqual([saved.route, saved.model_calls, saved.result.kind], ["model", 1, "explanation"]);
  assert.match(saved.result.reply, /calls itself/);
  assert.deepEqual(stub.sent.map(call => [call.method, new URL(call.url).pathname, call.key]),
    [["GET", `/v1beta/models/${model}`, "stub-gemini-key-never-sent"], ["POST", `/v1beta/models/${model}:generateContent`, "stub-gemini-key-never-sent"]]);
  const [post] = stub.posts();
  assert.equal((post.body!.generationConfig as { responseMimeType: string }).responseMimeType, "application/json");
  assert.ok((post.body!.generationConfig as { responseSchema: unknown }).responseSchema, "the proposal schema goes as Gemini's response schema");
  const [call] = await calls(id);
  assert.deepEqual([call.provider, call.model, call.purpose, call.status, call.provider_request_id], ["gemini", model, "interpret", "succeeded", `gem_resp_${tag}`]);
  assert.deepEqual([Number(call.reserved_micros), Number(call.cost_micros), call.input_tokens, call.output_tokens], [1, 0, 812, 52],
    "free tier: a 1 micro-dollar reservation under the office's limits, settled at 0 from Google's token counts");
  const [logged] = (await providerCalls()).filter(entry => entry.provider_request_id === `gem_resp_${tag}`);
  assert.deepEqual([logged.outcome, logged.redacted, logged.model], ["succeeded", true, model]);
});

test("an event proposal from a typed message is drafted by Gemini, names restored locally, and saved only after the owner confirms", async () => {
  const { club, name } = await officerClub();
  const stub = stubGemini(system => {
    // The club line carries the guarded name ("Person A robotics circle …"); its unique suffix finds it.
    const index = system.split("\n").find(line => line.endsWith(name.replace("Asha Sen ", "")))!.split(":")[0];
    return proposal({ intent: "plan_event", reply: "Here is a draft plan with Person A.", event: {
      club: Number(index), title: "Robotics workshop with Person A", location: "Lab 2", starts: "2099-01-09T10:00", ends: "2099-01-09T13:00",
      capacity: 60, audience: "club", agenda: ["Welcome by Person A", "Build session", "Demo"] } });
  });
  const message = "Help me plan a robotics workshop in Lab 2 next Friday for 60 students with Asha Sen, write to asha.sen@example.invalid or +91 98450 12345 (USN 4SI24EC001)";
  const id = await ask(student, message, { env: gemini(), fetch: stub.fetch });
  const saved = await row(id);
  assert.equal(saved.state, "prepared", saved.failure);
  assert.equal(saved.capability, "prepare_event_draft");
  assert.equal(saved.result.clubId, club);
  assert.equal(saved.result.clubName, name, "the real club name is shown, from the record");
  assert.equal(saved.result.draft.title, "Robotics workshop with Asha Sen", "the placeholder is put back locally");
  assert.equal(saved.result.draft.location, "Lab 2");
  assert.match(saved.result.draft.requirements, /Welcome by Asha Sen/);
  assert.match(saved.result.notes.join(" "), /No room is booked/);
  const [call] = await calls(id);
  assert.deepEqual([call.provider, call.purpose, call.status, Number(call.cost_micros)], ["gemini", "plan_event", "succeeded", 0]);

  // Personal data was stripped from the outgoing body: from the typed message and from the club name in the system text.
  const [post] = stub.posts();
  for (const value of ["Asha", "asha.sen@example.invalid", "98450", "4SI24EC001", name]) assert.equal(post.raw.includes(value), false, value);
  assert.match(post.raw, /Person A/);
  assert.match(post.raw, /\(email removed\)/);
  assert.match(post.raw, /\(number removed\)/);
  assert.match(post.raw, /\(ID removed\)/);
  const [logged] = (await providerCalls()).filter(entry => entry.provider_request_id === `gem_resp_${tag}` && entry.created_at >= call.created_at);
  assert.ok(logged.redacted && logged.removed_count >= 4, "the call log records how many items were removed, never the text");

  // Nothing is written before the owner confirms; the deterministic approval step does the write.
  assert.equal((await owner.query("SELECT 1 FROM club_event WHERE club_id=$1", [club])).rowCount, 0);
  assert.equal((await owner.query("SELECT 1 FROM aura_task WHERE club_id=$1", [club])).rowCount, 0);
  const task = await prepareEventPlan(student, { club, ...saved.result.draft }, id);
  assert.equal((await row(id)).state, "awaiting_confirmation");
  assert.equal((await owner.query("SELECT 1 FROM club_event WHERE club_id=$1", [club])).rowCount, 0, "still nothing saved while awaiting confirmation");
  await assert.rejects(decideEventPlan(faculty, task, "confirmed"), /unavailable|not available|not found/i);
  assert.equal((await owner.query("SELECT 1 FROM club_event WHERE club_id=$1", [club])).rowCount, 0, "only the owner can confirm");
  const event = await decideEventPlan(student, task, "confirmed");
  assert.ok(event);
  const events = await owner.query("SELECT state,title,location FROM club_event WHERE club_id=$1", [club]);
  assert.deepEqual(events.rows, [{ state: "draft", title: "Robotics workshop with Asha Sen", location: "Lab 2" }]);
  assert.equal((await row(id)).state, "succeeded");
});

test("the guard runs even when the Gemini client is replaced, and only an approved paid tier sends text unredacted", async () => {
  const fake = double(() => ok(proposal({ intent: "explain", reply: "Person B can help with recursion." })));
  const id = await ask(student, "Explain recursion to me, Riya Rao suggested I ask (riya.rao@example.invalid)", { env: gemini(), provider: fake.provider });
  assert.equal((await row(id)).state, "succeeded", (await row(id)).failure);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].message.includes("Riya"), false);
  assert.equal(fake.calls[0].message.includes("riya.rao@"), false);
  assert.match((await row(id)).result.reply, /^(Person B|Riya Rao) can help/, "placeholders the guard made are put back; others stay as written");

  const paid = gemini({ GEMINI_TIER: "paid", GEMINI_PAID_TERMS_APPROVED: "true", GEMINI_PAID_TERMS_NOTE: "Office approval recorded 1 Dec (fictional)",
    GEMINI_MODEL_PRICES: JSON.stringify({ [model]: { input: 0.1, output: 0.4 } }) });
  const paidFake = double(() => ok(proposal({ intent: "explain", reply: "Ask Riya Rao about recursion." })));
  const paidId = await ask(student, "Explain recursion to me, Riya Rao suggested I ask", { env: paid, provider: paidFake.provider });
  assert.equal((await row(paidId)).state, "succeeded");
  assert.match(paidFake.calls[0].message, /Riya Rao/, "approved paid terms: sent as typed");
  const [call] = await calls(paidId);
  assert.deepEqual([call.provider, call.status, Number(call.cost_micros)], ["gemini", "succeeded", 900 * 0.1 + 300 * 0.4], "a priced paid tier is settled from the token counts");
});

test("refusals by the personal data guard or the request caps are never sent, settle as failed at no cost and show the plain reason", async () => {
  const stub = stubGemini(() => proposal({ intent: "explain", reply: "Should not be sent." }));
  const personal = await ask(student, "Explain why Riya Rao scored low marks in the internal test", { env: gemini(), fetch: stub.fetch });
  const refused = await row(personal);
  assert.deepEqual([refused.state, refused.failure, refused.model_calls], ["failed", guardRefusals.personal_task, 0]);
  const [call] = await calls(personal);
  assert.deepEqual([call.provider, call.status, Number(call.cost_micros), call.failure, call.provider_request_id], ["gemini", "failed", 0, guardRefusals.personal_task, null]);
  assert.equal(stub.posts().length, 0, "nothing was sent");
  assert.ok((await providerCalls()).some(entry => entry.outcome === "refused_personal"));

  // The day's cap for the whole deployment, counted from the call log.
  const { rows: [{ day }] } = await owner.query<{ day: number }>(`SELECT count(*)::int AS day FROM ai_provider_call WHERE provider='gemini'
    AND outcome NOT IN ('refused_rate','refused_personal') AND created_at > clock_timestamp()-interval '24 hours'`);
  if (day === 0) await owner.query("INSERT INTO ai_provider_call (institution_id,provider,model,outcome,redacted,removed_count,finished_at) VALUES ($1,'gemini',$2,'succeeded',true,0,clock_timestamp())", [i, model]);
  const capped = await ask(student, "Explain recursion with a short example", { env: gemini({ GEMINI_RPD: String(Math.max(day, 1)) }), fetch: stub.fetch });
  const cappedRow = await row(capped);
  assert.deepEqual([cappedRow.state, cappedRow.failure], ["failed", rateRefusals.day]);
  const [cappedCall] = await calls(capped);
  assert.deepEqual([cappedCall.status, Number(cappedCall.cost_micros)], ["failed", 0]);
  assert.equal(stub.posts().length, 0, "still nothing sent");

  // The office's spending limits still apply on the free tier: a passed limit refuses before the guard or the call.
  const earlier = await reserveFeatureSpend(student, { feature: "request_interpretation", operation: `assistant-gemini:${tag}`, model, reserveMicros: 5 });
  assert.ok("id" in earlier);
  await owner.query("INSERT INTO aura_spend_cap (institution_id,feature,period,cap_micros,set_by) VALUES ($1,'request_interpretation','day',1,$2) ON CONFLICT (institution_id,feature,period) DO UPDATE SET cap_micros=1", [i, admin.account]);
  try {
    const overLimit = await ask(student, "Explain recursion with a short example", { env: gemini(), fetch: stub.fetch });
    assert.match((await row(overLimit)).failure, /daily AI spending limit for understanding typed requests/);
    assert.equal((await calls(overLimit)).length, 0);
  } finally {
    await owner.query("DELETE FROM aura_spend_cap WHERE (institution_id,feature,period)=($1,'request_interpretation','day')", [i]);
    await owner.query("DELETE FROM aura_usage_reservation WHERE (institution_id,id)=($1,$2)", [i, earlier.id]);
  }
  assert.equal(stub.posts().length, 0);
});

test("the Anthropic path is unchanged: same allow step, same client and ledger, and the test model setting does not select Gemini", async () => {
  const sent: { url: string; method: string }[] = [];
  const stub = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), method: init?.method ?? "GET" });
    if ((init?.method ?? "GET") === "GET") return Response.json({ type: "model", id: "claude-opus-5-5", display_name: "Fictional", created_at: "2026-01-01T00:00:00Z" });
    const text = JSON.stringify(proposal({ intent: "explain", reply: "Recursion repeats on a smaller input." }));
    return Response.json({ id: "msg_stub", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text }], usage: { input_tokens: 800, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
      { headers: { "request-id": "req_stub_anthropic" } });
  }) as typeof fetch;
  const notAllowed = await ask(student, "Explain recursion with a short example", { env: anthropic(), fetch: stub }, false);
  assert.equal((await row(notAllowed)).failure, "Allow this message to be sent to Anthropic before requesting model assistance.");
  for (const env of [anthropic(), anthropic({ NEXUS_AI_PROVIDER: "fake", DATABASE_URL: process.env.DATABASE_URL ?? "" })]) {
    const id = await ask(student, "Explain recursion with a short example", { env, fetch: stub });
    assert.equal((await row(id)).state, "succeeded", (await row(id)).failure);
    const [call] = await calls(id);
    assert.deepEqual([call.provider, call.model, call.status, call.provider_request_id], ["anthropic", "claude-opus-5-5", "succeeded", "req_stub_anthropic"]);
    assert.ok(Number(call.cost_micros) > 0);
  }
  assert.ok(sent.every(call => new URL(call.url).hostname === "api.anthropic.com"));
  assert.equal(sent.filter(call => call.method === "POST").length, 2);
});
