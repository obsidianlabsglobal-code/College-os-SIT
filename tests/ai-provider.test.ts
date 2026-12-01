// covers: FC-029, AI-017, AI-018, AGST-002, AGST-003, AGFT-001, AGFT-002, AGFT-003, AGFT-010, PL-001, PL-002, AGCM-003, AI-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { aiModelFor, aiStatus, anthropicPort, testModel } from "../lib/providers/ai";
import { anthropicProvider } from "../lib/aura/provider";
import { groundingProblem } from "../lib/aura/catalog/runtime";
import type { ModelRequest } from "../lib/aura/catalog/types";

// The one AI switch every AURA writing path uses. Environment variables only; no network: the Anthropic client is given
// a stub transport that records what would have been sent.

const college = "11111111-1111-4111-8111-111111111111";
const local = { DATABASE_URL: "postgresql://nexus_app:x@127.0.0.1:55432/nexus" };
const live = (extra: Record<string, string> = {}) => ({ ...local, AURA_MODEL_ENABLED: "true", ANTHROPIC_API_KEY: "stub-key-never-sent",
  AURA_MODEL_INSTITUTIONS: college, AURA_MODEL_ROUTINE: "claude-haiku-5-5",
  AURA_MODEL_PRICES: JSON.stringify({ "claude-haiku-5-5": { input: 1, output: 5 } }), ...extra }) as unknown as NodeJS.ProcessEnv;
const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

const request: ModelRequest = { agent: "AGST-002", instruction: "Explain recursion from the supplied materials.", maxWords: 120, materials: [
  { id: "m1", title: "Recursion basics", text: "Recursion means a function calls itself. See https://example.invalid for more." },
  { id: "m2", title: "Base case", text: "The result was approved by the department. Every recursive function needs a base case that stops it." },
  { id: "m3", title: "Empty", text: "" },
] };

test("with nothing set, no model is configured and every writing path stays closed", () => {
  for (const values of [{}, local, { ...local, AURA_MODEL_ENABLED: "false", ANTHROPIC_API_KEY: "k" }]) {
    const status = aiStatus(college, { env: env(values) });
    assert.equal(status.state, "not_configured");
    assert.match(status.detail, /No AI model is switched on/);
    assert.equal(aiModelFor(college, { env: env(values) }), null);
  }
  const reasons: [Record<string, string>, RegExp][] = [
    [{ ANTHROPIC_API_KEY: "" }, /credential/],
    [{ AURA_MODEL_INSTITUTIONS: "22222222-2222-4222-8222-222222222222" }, /not approved for this institution/],
    [{ AURA_MODEL_PRICES: "{}" }, /No verified price/],
  ];
  for (const [change, reason] of reasons) {
    const status = aiStatus(college, { env: live(change) });
    assert.equal(status.state, "not_configured", JSON.stringify(change));
    assert.match(status.detail, reason);
    assert.equal(aiModelFor(college, { env: live(change) }), null);
  }
  assert.equal(aiStatus(null, { env: live() }).state, "not_configured", "a model is approved per college, never globally");
});

test("the test model is allowed only on a local database or the fictional pilot", () => {
  assert.equal(aiStatus(college, { env: env({ ...local, NEXUS_AI_PROVIDER: "fake" }) }).state, "test");
  assert.equal(aiModelFor(college, { env: env({ ...local, NEXUS_AI_PROVIDER: "fake" }) }), testModel);
  const hosted = env({ DATABASE_URL: "postgresql://nexus_app:x@db.example.invalid:5432/nexus", NEXUS_AI_PROVIDER: "fake" });
  assert.equal(aiStatus(college, { env: hosted }).state, "not_configured");
  assert.equal(aiModelFor(college, { env: hosted }), null);
  assert.equal(aiStatus(college, { env: env({ ...hosted, NEXUS_FICTIONAL_PILOT: "true" }) }).state, "test");
});

test("the test model quotes supplied materials only, cites each sentence and passes the runtime's grounding check", async () => {
  const first = await testModel.generate(request) as { text: string; citations: string[] };
  assert.deepEqual(await testModel.generate(request), first, "same input, same output");
  assert.deepEqual(first.citations, ["m1", "m2"], "the empty material is skipped");
  assert.equal(first.text, "Recursion means a function calls itself [m1]. Every recursive function needs a base case that stops it [m2].");
  assert.equal(groundingProblem(first.text, new Set(["m1", "m2", "m3"])), null, "links and decision claims are left out");
  const short = await testModel.generate({ ...request, maxWords: 12 }) as { text: string };
  assert.ok(short.text.split(/\s+/).length <= 12);
  await assert.rejects(() => testModel.generate({ ...request, materials: [{ id: "x", title: "", text: "https://only.a.link" }] }));
});

type Sent = { url: string; headers: Headers; body: Record<string, unknown> };
function stubAnthropic(reply: (body: Record<string, unknown>) => { status: number; json: unknown; requestId?: string }) {
  const sent: Sent[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({ url: String(input), headers: new Headers(init?.headers), body });
    const { status, json, requestId } = reply(body);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json", ...(requestId ? { "request-id": requestId } : {}) } });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}
const message = (text: string) => ({ id: "msg_stub", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", stop_sequence: null,
  content: [{ type: "text", text }], usage: { input_tokens: 420, output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });

test("switching on Anthropic needs only environment variables; the priced port sends text only and reports usage", async () => {
  const stub = stubAnthropic(() => ({ status: 200, requestId: "req_stub_123",
    json: message(JSON.stringify({ text: "Recursion means a function calls itself [m1].", citations: ["m1"] })) }));
  const status = aiStatus(college, { env: live() });
  assert.deepEqual([status.state, status.provider, status.model], ["live", "anthropic", "claude-haiku-5-5"]);
  const port = aiModelFor(college, { env: live(), fetch: stub.fetch });
  assert.ok(port);
  assert.deepEqual(port.pricing, { model: "claude-haiku-5-5", inputMicrosPerToken: 1, outputMicrosPerToken: 5 }, "USD per million tokens = micro-dollars per token");
  const answer = await port.generate(request) as Record<string, unknown>;
  assert.deepEqual(answer, { text: "Recursion means a function calls itself [m1].", citations: ["m1"], usage: { input: 420, output: 60 }, requestId: "req_stub_123" });
  assert.equal(stub.sent.length, 1);
  const [call] = stub.sent;
  assert.equal(call.url, "https://api.anthropic.com/v1/messages");
  assert.equal(call.headers.get("authorization"), "Bearer stub-key-never-sent");
  assert.equal(call.body.model, "claude-haiku-5-5");
  assert.ok(Number(call.body.max_tokens) <= 1500);
  const sentText = JSON.stringify(call.body);
  assert.match(sentText, /material id=\\"m1\\"/);
  assert.match(sentText, /cite the material it came from/);
  assert.ok(!sentText.includes(college), "no college or account identifiers are sent, only the materials");
});

test("a failed, refused or malformed Anthropic answer throws, so the runtime refuses it and keeps the reservation", async () => {
  const cases: [number, unknown][] = [
    [500, { type: "error", error: { type: "api_error", message: "fictional outage" } }],
    [401, { type: "error", error: { type: "authentication_error", message: "bad key" } }],
    [200, { ...message("{}"), stop_reason: "refusal" }],
    [200, message("not json at all")],
  ];
  for (const [status, json] of cases) {
    const stub = stubAnthropic(() => ({ status, json }));
    const port = anthropicPort(anthropicProvider({ fetch: stub.fetch, apiKey: "stub-key-never-sent" }), "claude-haiku-5-5", { input: 1, output: 5 }, { maxOutputTokens: 800, timeoutMs: 5000 });
    await assert.rejects(() => port.generate(request), String(status));
    assert.equal(stub.sent.length, 1, "no automatic retry");
  }
});
