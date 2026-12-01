// covers: AI-005, AI-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { aiModelFor, aiStatus, geminiFreeNotice, geminiPort, ModelNotSent, testModel } from "../lib/providers/ai";
import { geminiConfig, geminiEndpoint, geminiProvider, geminiSchema, geminiUsage } from "../lib/providers/gemini";
import { dbCallLog, memberNames, rateRefusals, type CallLog } from "../lib/providers/gemini-calls";
import { containsPersonalData, guardPrompt, guardRefusals, restoreNames } from "../lib/providers/personal-data";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { importStatement, reserveFeatureSpend, setSpendCap, removeSpendCap, settleFeatureSpend, statement } from "../lib/aura/spend";
import type { ModelRequest } from "../lib/aura/catalog/types";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { AiModelStatus } from "../app/aura/ai-model-status";
import { actor, clearRuns, owner } from "./aura-catalog-support";
import { z } from "zod";

// Google Gemini behind the one AI switch. No real Gemini call is made: every request goes to a stub fetch that records
// what would have been sent. Fictional colleges and members only.

const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const started = new Date();
const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(new Date());
const model = "gemini-test-flash-lite"; // fictional id: the code never assumes a real model id
const local = { DATABASE_URL: "postgresql://nexus_app:x@127.0.0.1:55432/nexus" };
const gemini = (extra: Record<string, string> = {}) => ({ ...local, NEXUS_AI_PROVIDER: "gemini", GEMINI_API_KEY: "stub-gemini-key-never-sent",
  GEMINI_INSTITUTIONS: i, GEMINI_MODEL_ROUTINE: model, GEMINI_RPM: "1000", GEMINI_RPD: "100000", ...extra }) as unknown as NodeJS.ProcessEnv;
const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
const names = ["Asha Sen", "Riya Rao", "Dev Iyer", "Mira Bose", "Will Kumar", "Leela Varma"];
const created = { statements: [] as string[], policies: [] as string[] };
let faculty: Scope, admin: Scope;

// ---- stub transport ----
type Sent = { url: string; method: string; headers: Headers; body: Record<string, unknown> | null; raw: string };
const geminiAnswer = (text: string, extra: Record<string, unknown> = {}) => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP", index: 0 }],
  usageMetadata: { promptTokenCount: 812, candidatesTokenCount: 40, thoughtsTokenCount: 12, totalTokenCount: 864 },
  modelVersion: model, responseId: `gem_resp_${tag}`, ...extra });
function stubGemini(reply: (body: Record<string, unknown>) => { status: number; json: unknown } | Error) {
  const sent: Sent[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = String(init?.body ?? "");
    const body = raw ? JSON.parse(raw) : null;
    sent.push({ url: String(input), method: init?.method ?? "GET", headers: new Headers(init?.headers), body, raw });
    if (!String(input).startsWith(geminiEndpoint)) throw new Error(`unexpected address ${String(input)}`);
    const answer = reply(body ?? {});
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer.json), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}
const promptOf = (call: Sent) => (call.body?.contents as { parts: { text: string }[] }[])[0].parts[0].text;

// ---- in-memory call log for the pure port tests (the database log is tested separately) ----
function memoryLog(limit = Infinity) {
  const rows: { outcome: string; requestId?: string | null; usage?: unknown; removed: number }[] = [];
  const log: CallLog = {
    async claim({ removed }) { if (rows.filter(r => !r.outcome.startsWith("refused")).length >= limit) { rows.push({ outcome: "refused_rate", removed }); return { refused: rateRefusals.minute }; }
      rows.push({ outcome: "sent", removed }); return { id: String(rows.length - 1) }; },
    async refusedPersonal({ removed }) { rows.push({ outcome: "refused_personal", removed }); },
    async finish(id, outcome) { Object.assign(rows[Number(id)], { outcome: outcome.state, requestId: outcome.requestId, usage: outcome.usage }); },
  };
  return { log, rows };
}
const port = (fetch: typeof globalThis.fetch, options: { redact?: boolean; limit?: number } = {}) => {
  const memory = memoryLog(options.limit);
  return { memory, port: geminiPort(geminiProvider({ fetch, apiKey: "stub-gemini-key-never-sent" }), { model, price: { input: 0, output: 0 },
    maxOutputTokens: 1500, timeoutMs: 5000, redact: options.redact ?? true, names: async () => names, log: memory.log }) };
};
const request: ModelRequest = { agent: "AI-017", instruction: "Explain how to collect the lab keys, using only the supplied sources.", maxWords: 120, materials: [
  { id: "S1", title: "Lab keys", text: "The lab opens at 9 am. Asha Sen keeps the keys; write to asha.sen@example.invalid or call +91 98450 12345. Her USN is 4SI24EC001." },
  { id: "S2", title: "Internal test", text: "Riya Rao scored 18/25 in the internal test. The class average was 72%." },
  { id: "S3", title: "Absence", text: "Dev Iyer was absent with fever and a doctor's note. The health centre opens at 8 am." },
] };

before(async () => {
  [faculty, admin] = await Promise.all([actor("faculty", "faculty"), actor("admin", "admin")]);
  await clearRuns([faculty]);
  await owner.query("DELETE FROM aura_spend_cap WHERE institution_id=$1", [i]);
});

after(async () => {
  await owner.query("DELETE FROM aura_spend_cap WHERE institution_id=$1", [i]);
  for (const id of created.statements) {
    await owner.query("DELETE FROM aura_reconciliation_item WHERE institution_id=$1 AND statement_id=$2", [i, id]);
    await owner.query("DELETE FROM aura_statement_line WHERE institution_id=$1 AND statement_id=$2", [i, id]);
    await owner.query("DELETE FROM aura_provider_statement WHERE institution_id=$1 AND id=$2", [i, id]);
  }
  await owner.query("DELETE FROM aura_usage_reservation WHERE institution_id=$1 AND created_at >= $2", [i, started]);
  await owner.query("DELETE FROM ai_provider_call WHERE created_at >= $1", [started]);
  for (const id of created.policies) {
    await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=$2", [i, id]).catch(() => undefined);
    await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=$2", [i, id]).catch(() => undefined);
  }
  await clearRuns([faculty]);
  await owner.end();
});

// ---- the switch ----

test("Gemini is off by default and needs every setting; Anthropic and the test model are unchanged", () => {
  for (const values of [{}, local]) assert.equal(aiStatus(i, { env: env(values) }).state, "not_configured");
  const reasons: [Record<string, string>, RegExp][] = [
    [{ GEMINI_MODEL_ROUTINE: "" }, /No Gemini model is set/],
    [{ GEMINI_API_KEY: "" }, /No Gemini API key/],
    [{ GEMINI_INSTITUTIONS: fixtures.otherInstitution }, /not approved for this college/],
    [{ GEMINI_INSTITUTIONS: "" }, /not approved for this college/],
    [{ GEMINI_MODEL_ROUTINE: "Not A Model!" }, /settings are invalid/],
    [{ GEMINI_RPM: "0" }, /settings are invalid/],
    [{ GEMINI_TIER: "paid" }, /No verified price is set for gemini-test-flash-lite on the paid tier/],
    [{ GEMINI_TIER: "enterprise" }, /settings are invalid/],
  ];
  for (const [change, reason] of reasons) {
    const status = aiStatus(i, { env: gemini(change) });
    assert.equal(status.state, "not_configured", JSON.stringify(change));
    assert.match(status.detail, reason);
    assert.equal(status.notice, undefined, "nothing is sent, so no notice");
    assert.equal(aiModelFor(i, { env: gemini(change) }), null);
  }
  assert.equal(aiStatus(null, { env: gemini() }).state, "not_configured", "approved per college, never globally");
  // Anthropic settings alone still select Anthropic; the Gemini key alone selects nothing.
  const anthropic = env({ ...local, AURA_MODEL_ENABLED: "true", ANTHROPIC_API_KEY: "stub", AURA_MODEL_INSTITUTIONS: i,
    AURA_MODEL_PRICES: JSON.stringify({ "claude-haiku-5-5": { input: 1, output: 5 } }), GEMINI_API_KEY: "stub", GEMINI_MODEL_ROUTINE: model, GEMINI_INSTITUTIONS: i });
  assert.deepEqual([aiStatus(i, { env: anthropic }).provider, aiModelFor(i, { env: anthropic })?.id], ["anthropic", "anthropic"]);
  assert.equal(aiModelFor(i, { env: env({ ...local, NEXUS_AI_PROVIDER: "fake" }) }), testModel);
});

test("NEXUS_AI_PROVIDER=gemini selects a zero-priced Gemini port on the free tier, with the office notice", () => {
  const status = aiStatus(i, { env: gemini() });
  assert.deepEqual([status.state, status.provider, status.model], ["live", "gemini", model]);
  assert.match(status.detail, /free tier, within the office's AI spending limits and at most 1000 requests a minute and 100000 a day/);
  assert.equal(status.notice, geminiFreeNotice);
  assert.equal(geminiFreeNotice, "Free-tier AI (Gemini) may be used by Google to improve its products, so NEXUS removes personal data before sending, and some requests are refused.");
  const live = aiModelFor(i, { env: gemini(), fetch: stubGemini(() => ({ status: 200, json: {} })).fetch });
  assert.ok(live);
  assert.deepEqual([live.id, live.pricing], ["gemini", { model, inputMicrosPerToken: 0, outputMicrosPerToken: 0 }], "free tier price 0, but still a priced port, so spend is reserved");
  const priced = aiModelFor(i, { env: gemini({ GEMINI_MODEL_PRICES: JSON.stringify({ [model]: { input: 0.1, output: 0.4 } }) }) });
  assert.deepEqual(priced?.pricing, { model, inputMicrosPerToken: 0.1, outputMicrosPerToken: 0.4 });
  // Paid tier: redaction stops only with the approval flag and a note; otherwise the free-tier guard stays on.
  const paidPrice = { GEMINI_TIER: "paid", GEMINI_MODEL_PRICES: JSON.stringify({ [model]: { input: 0.1, output: 0.4 } }) };
  assert.match(aiStatus(i, { env: gemini(paidPrice) }).notice!, /approval of its data terms is not recorded, so personal data is still removed/);
  assert.match(aiStatus(i, { env: gemini({ ...paidPrice, GEMINI_PAID_TERMS_APPROVED: "true" }) }).notice!, /still removed/, "a flag without a note is not a recorded approval");
  const approved = aiStatus(i, { env: gemini({ ...paidPrice, GEMINI_PAID_TERMS_APPROVED: "true", GEMINI_PAID_TERMS_NOTE: "Office approval 2026-11-30, fictional ref 12" }) });
  assert.match(approved.notice!, /^Paid-tier AI \(Gemini\): the office recorded approval .*Office approval 2026-11-30/);
  const config = geminiConfig(gemini());
  assert.ok(!("error" in config));
  assert.deepEqual([config.tier, config.complexModel, config.timeoutMs, config.maxOutputTokens], ["free", model, 20000, 1500], "complex model defaults to the routine one");
});

test("the office sees the free-tier note wherever the AI model is shown", () => {
  const html = renderToStaticMarkup(createElement(AiModelStatus, { status: aiStatus(i, { env: gemini() }), sent: { sent: 4, refused_personal: 2, refused_rate: 1, redacted: 3 } }));
  assert.ok(html.includes(geminiFreeNotice.replace(/'/g, "&#x27;")), html);
  assert.match(html, /Switched on/);
  assert.match(html, /Last 24 hours: 4 sent \(3 with personal details removed\) · 2 refused to protect\s+personal data · 1 refused at the request limit/);
  const off = renderToStaticMarkup(createElement(AiModelStatus, { status: aiStatus(i, { env: env(local) }) }));
  assert.match(off, /Not configured/);
  assert.ok(!off.includes("data-ai-notice"), "no note when Gemini is not in use");
});

// ---- the personal data guard (pure) ----

test("the guard removes members' names, USNs, roll numbers, emails and phones, and puts names back only in the answer", () => {
  const result = guardPrompt({ instruction: "Summarise the notices for Asha Sen.", materials: [
    { id: "m1", title: "Contacts", text: "Write to asha.sen@example.invalid or dev.iyer@college.example.invalid. Call +91 98450 12345, 98450 12345, 09845012345 or 0821-2345678." },
    { id: "m2", title: "Asha Sen", text: "USN 4SI24EC001 and 1AB23CSE045 belong to the section. Roll No: 23 and Register number 77A are listed. ASHA collects forms; Asha brings them. asha is a word here." },
    { id: "m3", title: "Helpers", text: "Will Kumar will help. We will meet in May. Ira Mehta visits from another college." },
  ] }, { names });
  assert.ok(result.ok);
  const sent = JSON.stringify([result.instruction, result.materials]);
  for (const leak of ["Asha", "ASHA", "asha.sen", "dev.iyer", "98450", "0821", "4SI24EC001", "1AB23CSE045", "Roll No: 23", "77A", "Will Kumar"]) assert.ok(!sent.includes(leak), leak);
  assert.equal(result.instruction, "Summarise the notices for Person A.");
  assert.match(result.materials[1].text, /\(ID removed\) and \(ID removed\) belong to the section\. \(ID removed\) and \(ID removed\) are listed\. Person A collects forms; Person A brings them\. asha is a word here\./,
    "a name part in lower case is an ordinary word");
  assert.match(result.materials[2].text, /^Person B will help\. We will meet in May\. Ira Mehta visits/, "common words stay; only this college's members are recognised");
  assert.deepEqual(result.removed, { names: 5, ids: 4, emails: 2, phones: 4, marks: 0, health: 0 });
  assert.equal(result.people.get("Person A"), "Asha Sen");
  assert.equal(restoreNames("Person A collects the forms [m2]. Person B helps [m3].", result.people), "Asha Sen collects the forms [m2]. Will Kumar helps [m3].");
  assert.equal(containsPersonalData(sent, names), false);
  assert.equal(containsPersonalData("Ask Riya Rao.", names), true);
});

test("the guard drops sentences that tie a person to marks, results or health, and keeps the rest", () => {
  const result = guardPrompt(request, { names });
  assert.ok(result.ok);
  const [keys, test1, absence] = result.materials;
  assert.equal(keys.text, "The lab opens at 9 am. Person A keeps the keys; write to (email removed) or call (number removed). Her USN is (ID removed).");
  assert.equal(test1.text, "(Personal marks removed.) The class average was 72%.", "a class average is not about one person");
  assert.equal(absence.text, "(Personal health detail removed.) The health centre opens at 8 am.", "health words alone are kept");
  const pronoun = guardPrompt({ instruction: "Summarise.", materials: [{ id: "x", title: "Note", text: "Mira Bose joined in June. She got 41 percent in the test. She was hospitalised in July." }] }, { names });
  assert.ok(pronoun.ok);
  assert.equal(pronoun.materials[0].text, "Person A joined in June. (Personal marks removed.) (Personal health detail removed.)");
  const grades = guardPrompt({ instruction: "Summarise.", materials: [{ id: "g", title: "Grades", text: "Leela Varma has a CGPA of 8.4. Leela Varma has attendance shortage. Leela Varma leads the club." }] }, { names });
  assert.ok(grades.ok);
  assert.equal(grades.materials[0].text, "(Personal marks removed.) (Personal marks removed.) Person A leads the club.");
  assert.deepEqual(grades.removed, { names: 3, ids: 0, emails: 0, phones: 0, marks: 2, health: 0 });
});

test("the guard refuses a request that cannot be made safe", () => {
  const cases: [Parameters<typeof guardPrompt>[0], keyof typeof guardRefusals][] = [
    [{ instruction: "Explain why Riya Rao failed the internal test.", materials: request.materials }, "personal_task"],
    [{ instruction: "List the marks of USN 4SI24EC001.", materials: request.materials }, "personal_task"],
    [{ instruction: "Summarise Dev Iyer's medical leave.", materials: request.materials }, "personal_task"],
    [{ instruction: "Summarise.", materials: [{ id: "asha.sen@example.invalid", title: "x", text: "Plain text here." }] }, "personal_id"],
    [{ instruction: "Summarise.", materials: [{ id: "Riya Rao", title: "x", text: "Plain text here." }] }, "personal_id"],
    [{ instruction: "Summarise.", materials: [{ id: "x", title: "Marks", text: "Asha Sen scored 40/50. Dev Iyer has asthma." }] }, "nothing_left"],
  ];
  for (const [input, kind] of cases) {
    const result = guardPrompt(input, { names });
    assert.deepEqual(result, { ok: false, reason: guardRefusals[kind], kind }, input.instruction);
  }
  // The same task without a person is fine; a material id that is a uuid stays usable as a citation.
  assert.ok(guardPrompt({ instruction: "Explain how internal test marks are moderated.", materials: [{ id: "note:10000000-0000-4000-8000-000000000001:2", title: "Rules", text: "Marks are moderated by the department." }] }, { names }).ok);
});

// ---- the port, on a stub transport ----

test("the Gemini port sends only redacted text in Google's request shape and maps the answer, usage and response id", async () => {
  const stub = stubGemini(body => {
    const prompt = (body.contents as { parts: { text: string }[] }[])[0].parts[0].text;
    assert.match(prompt, /Person A keeps the keys/);
    return { status: 200, json: geminiAnswer(JSON.stringify({ text: "Ask Person A for the keys at 9 am [S1].", citations: ["S1"] })) };
  });
  const { port: gem, memory } = port(stub.fetch);
  const answer = await gem.generate(request);
  assert.deepEqual(answer, { text: "Ask Asha Sen for the keys at 9 am [S1].", citations: ["S1"], usage: { input: 812, output: 52 }, requestId: `gem_resp_${tag}` },
    "names come back locally; thinking tokens count as output");
  assert.equal(stub.sent.length, 1);
  const [call] = stub.sent;
  assert.equal(call.url, `${geminiEndpoint}/models/${model}:generateContent`);
  assert.equal(call.method, "POST");
  assert.equal(call.headers.get("x-goog-api-key"), "stub-gemini-key-never-sent");
  assert.ok(!call.url.includes("key="), "the key is a header, never in the address");
  const config = call.body!.generationConfig as Record<string, unknown>;
  assert.equal(config.responseMimeType, "application/json");
  assert.deepEqual(config.responseSchema, { type: "OBJECT", properties: { text: { type: "STRING" }, citations: { type: "ARRAY", items: { type: "STRING" }, minItems: 1, maxItems: 10 } },
    propertyOrdering: ["text", "citations"], required: ["text", "citations"] });
  assert.ok(Number(config.maxOutputTokens) <= 1500);
  assert.match(JSON.stringify(call.body!.systemInstruction), /cite the material it came from/);
  assert.match(promptOf(call), /<material id="S1" title="Lab keys">/);
  for (const leak of ["Asha", "Riya", "Dev Iyer", "asha.sen", "98450", "4SI24EC001", "18/25", "fever", "doctor", i]) assert.ok(!call.raw.includes(leak), leak);
  assert.ok(call.raw.includes("The class average was 72%"), "what is not personal still goes");
  assert.deepEqual(memory.rows, [{ outcome: "succeeded", removed: 8, requestId: `gem_resp_${tag}`, usage: { input: 812, output: 52 } }]);
  assert.deepEqual(geminiUsage({ promptTokenCount: 5 }), { input: 5, output: 0, cacheRead: 0, cacheWrite: 0 });
  assert.equal(geminiUsage({}), null);
  assert.deepEqual(geminiSchema(z.object({ a: z.enum(["x", "y"]), b: z.number().int().min(0).optional() }).strict()),
    { type: "OBJECT", properties: { a: { type: "STRING", enum: ["x", "y"] }, b: { type: "INTEGER", minimum: 0 } }, propertyOrdering: ["a", "b"], required: ["a"] });
});

test("a refused request never reaches the transport; with approved paid terms the text goes as it is", async () => {
  const stub = stubGemini(() => ({ status: 200, json: geminiAnswer(JSON.stringify({ text: "x [S1].", citations: ["S1"] })) }));
  const { port: gem, memory } = port(stub.fetch);
  await assert.rejects(() => gem.generate({ ...request, instruction: "Explain Riya Rao's internal test marks." }),
    (error: unknown) => error instanceof ModelNotSent && error.kind === "personal_data" && error.message === guardRefusals.personal_task);
  assert.equal(stub.sent.length, 0);
  assert.deepEqual(memory.rows.map(r => r.outcome), ["refused_personal"]);
  const capped = port(stub.fetch, { limit: 0 });
  await assert.rejects(() => capped.port.generate(request), (error: unknown) => error instanceof ModelNotSent && error.kind === "rate_limit" && error.message === rateRefusals.minute);
  assert.equal(stub.sent.length, 0, "a request over the cap is refused, not sent");
  const paid = port(stub.fetch, { redact: false });
  await paid.port.generate(request);
  assert.equal(stub.sent.length, 1);
  assert.ok(stub.sent[0].raw.includes("Asha Sen"), "paid tier with recorded approval: no redaction");
});

test("Gemini errors are mapped, never retried, and thrown so the runtime refuses them", async () => {
  const cases: [string, { status: number; json: unknown } | Error, RegExp][] = [
    ["rate", { status: 429, json: { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "fictional quota" } } }, /rate limiting/],
    ["denied", { status: 403, json: { error: { code: 403, status: "PERMISSION_DENIED" } } }, /credential was rejected/],
    ["bad key", { status: 400, json: { error: { code: 400, status: "INVALID_ARGUMENT", message: "API key not valid. Please pass a valid API key.", details: [{ reason: "API_KEY_INVALID" }] } } }, /credential was rejected/],
    ["no model", { status: 404, json: { error: { code: 404, status: "NOT_FOUND" } } }, /not available to this credential/],
    ["outage", { status: 503, json: { error: { code: 503, status: "UNAVAILABLE" } } }, /returned an error \(503\)/],
    ["timeout", Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" }), /did not respond in time/],
    ["blocked", { status: 200, json: { promptFeedback: { blockReason: "SAFETY" }, usageMetadata: { promptTokenCount: 10 } } }, /declined/],
    ["safety", { status: 200, json: geminiAnswer("{}", { candidates: [{ content: { parts: [] }, finishReason: "SAFETY" }] }) }, /declined/],
    ["cut off", { status: 200, json: geminiAnswer(JSON.stringify({ text: "partial" }).slice(0, 10), { candidates: [{ content: { parts: [{ text: "{\"text\":\"par" }] }, finishReason: "MAX_TOKENS" }] }) }, /incomplete/],
    ["not json", { status: 200, json: geminiAnswer("not json at all") }, /incomplete/],
    ["wrong shape", { status: 200, json: geminiAnswer(JSON.stringify({ text: "x", citations: [] })) }, /incomplete/],
  ];
  for (const [name, reply, message] of cases) {
    const stub = stubGemini(() => reply);
    const { port: gem, memory } = port(stub.fetch);
    await assert.rejects(() => gem.generate(request), message, name);
    assert.equal(stub.sent.length, 1, `${name}: no automatic retry`);
    assert.equal(memory.rows[0].outcome, name === "outage" || name === "timeout" ? "indeterminate" : "failed", name);
  }
  // The provider's own result keeps usage and response id for a declined answer, for reconciliation.
  const declined = await geminiProvider({ fetch: stubGemini(() => ({ status: 200, json: geminiAnswer("{}", { candidates: [{ finishReason: "SAFETY" }] }) })).fetch, apiKey: "k" })
    .structured({ model, system: "s", message: "m", schema: z.object({ a: z.string() }), maxTokens: 300, timeoutMs: 1000 });
  assert.deepEqual([declined.ok, declined.requestId, declined.usage?.input], [false, `gem_resp_${tag}`, 812]);
  const lookup = stubGemini(() => ({ status: 200, json: { name: `models/${model}` } }));
  assert.equal(await geminiProvider({ fetch: lookup.fetch, apiKey: "k" }).available(model), true);
  assert.deepEqual([lookup.sent[0].method, lookup.sent[0].url], ["GET", `${geminiEndpoint}/models/${model}`], "checking a model spends nothing");
});

// ---- database: caps, member list, runtime settlement and reconciliation ----

test("the request caps are counted in the database across colleges and refuse plainly without sending", async () => {
  const counts = async () => (await owner.query<{ minute: number; day: number }>(`SELECT count(*) FILTER (WHERE created_at > clock_timestamp()-interval '1 minute')::int AS minute,
    count(*)::int AS day FROM ai_provider_call WHERE provider='gemini' AND outcome NOT IN ('refused_rate','refused_personal') AND created_at > clock_timestamp()-interval '24 hours'`)).rows[0];
  const base = await counts();
  const minute = dbCallLog(i, { rpm: base.minute + 2, rpd: 1_000_000 });
  const other = dbCallLog(fixtures.otherInstitution, { rpm: base.minute + 2, rpd: 1_000_000 });
  const first = await minute.claim({ model, redacted: true, removed: 3 });
  const second = await other.claim({ model, redacted: true, removed: 0 });
  assert.ok("id" in first && "id" in second, "two slots");
  assert.deepEqual(await minute.claim({ model, redacted: true, removed: 0 }), { refused: rateRefusals.minute }, "the other college used the last slot");
  assert.deepEqual(await minute.claim({ model, redacted: true, removed: 0 }), { refused: rateRefusals.minute }, "refusals do not use slots");
  const now = await counts();
  assert.deepEqual(await dbCallLog(i, { rpm: 1_000_000, rpd: now.day }).claim({ model, redacted: false, removed: 0 }), { refused: rateRefusals.day });
  await minute.finish(first.id, { state: "succeeded", requestId: `gem_resp_${tag}_cap`, usage: { input: 10, output: 2 } });
  await minute.finish(first.id, { state: "failed", requestId: null, usage: null });
  const { rows } = await owner.query("SELECT outcome,provider_request_id,input_tokens,output_tokens,removed_count,redacted FROM ai_provider_call WHERE institution_id=$1 AND created_at >= $2 ORDER BY created_at", [i, started]);
  assert.deepEqual(rows[0], { outcome: "succeeded", provider_request_id: `gem_resp_${tag}_cap`, input_tokens: 10, output_tokens: 2, removed_count: 3, redacted: true }, "a finished call cannot change");
  assert.deepEqual(rows.slice(1).map(r => r.outcome), ["refused_rate", "refused_rate", "refused_rate"]);
  // Through the port: a full cap means the transport is never called.
  const stub = stubGemini(() => ({ status: 200, json: {} }));
  const full = geminiPort(geminiProvider({ fetch: stub.fetch, apiKey: "k" }), { model, price: { input: 0, output: 0 }, maxOutputTokens: 1500, timeoutMs: 5000,
    redact: true, names: async () => names, log: dbCallLog(i, { rpm: 1, rpd: 1_000_000 }) });
  await assert.rejects(() => full.generate(request), /per-minute request limit has been reached, so this request was not sent/);
  assert.equal(stub.sent.length, 0);
  // The college's own member list feeds the guard: this college's members and approved name corrections, not other colleges'.
  const list = await memberNames(i);
  assert.ok(list.includes("Asha Sen") && list.includes("Riya Rao"));
  assert.ok(!list.includes("Ira Mehta"), "a member of another college only");
});

test("a catalog agent on Gemini: the deployment switch guards every prompt, settles spend at the free price and reconciles by response id", async () => {
  // An approved policy that names a member with contact details; the agent quotes it as material S1.
  const policy = randomUUID();
  created.policies.push(policy);
  await owner.query("INSERT INTO policy (institution_id,id,kind,title,audience,created_by) VALUES ($1,$2,'service',$3,'everyone',$4)", [i, policy, `Gemini letters ${tag}`, admin.account]);
  await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at,decision_reason) VALUES ($1,$2,1,$3,'approved',$4,$4,now(),'Approved')`,
    [i, policy, `For the gemini letter ${tag} process, write to Riya Rao at riya.rao@example.invalid or call +91 98450 12345, roll no 4SI24EC001.`, admin.account]);
  const question = `What is the gemini letter ${tag} process?`;
  const stub = stubGemini(body => {
    const prompt = (body.contents as { parts: { text: string }[] }[])[0].parts[0].text;
    const person = prompt.match(/Person [A-Z]/)?.[0] ?? "the office";
    return { status: 200, json: geminiAnswer(JSON.stringify({ text: `Write to ${person} for the letter [S1].`, citations: ["S1"] })) };
  });
  // Production wiring: environment variables and the platform fetch (replaced by the stub), no model passed in.
  const saved = { ...process.env }, realFetch = globalThis.fetch;
  Object.assign(process.env, { NEXUS_AI_PROVIDER: "gemini", GEMINI_API_KEY: "stub-gemini-key-never-sent", GEMINI_INSTITUTIONS: i, GEMINI_MODEL_ROUTINE: model,
    GEMINI_RPM: "1000", GEMINI_RPD: "100000" });
  globalThis.fetch = stub.fetch;
  try {
    const reservations = async () => (await owner.query("SELECT state,cost_micros,reserved_micros,input_tokens,output_tokens,provider_request_id FROM aura_usage_reservation WHERE institution_id=$1 AND actor_id=$2 AND created_at >= $3 ORDER BY created_at", [i, faculty.account, started])).rows;
    const run = (await agentRun(faculty, await runAgent(faculty, "knowledge-assistant", { question })))!;
    assert.equal(run.mode, "model");
    assert.equal(run.preview!.generated!.text, "Write to Riya Rao for the letter [S1].", "the name is put back only after the answer returns");
    assert.equal(stub.sent.length, 1);
    for (const leak of ["Riya", "riya.rao", "98450", "4SI24EC001", i, faculty.account]) assert.ok(!stub.sent[0].raw.includes(leak), leak);
    assert.match(stub.sent[0].raw, /write to Person A at \(email removed\) or call \(number removed\), roll no \(ID removed\)/);
    // AI-010: the free call is still reserved under the office's limits and settled at its real (zero) cost with usage and response id.
    const [settled] = await reservations();
    assert.deepEqual(settled, { state: "settled", cost_micros: "0", reserved_micros: "1", input_tokens: 812, output_tokens: 52, provider_request_id: `gem_resp_${tag}` });
    const { rows: [call] } = await owner.query("SELECT outcome,provider_request_id,input_tokens,output_tokens,redacted,removed_count>0 AS removed FROM ai_provider_call WHERE institution_id=$1 AND provider_request_id=$2", [i, `gem_resp_${tag}`]);
    assert.deepEqual(call, { outcome: "succeeded", provider_request_id: `gem_resp_${tag}`, input_tokens: 812, output_tokens: 52, redacted: true, removed: true });

    // A task about one named person's marks is refused inside NEXUS: nothing sent, the reservation settled at no cost, the reason shown.
    const refused = (await agentRun(faculty, await runAgent(faculty, "knowledge-assistant", { question: `What marks did Riya Rao get in the gemini letter ${tag} process?` })))!;
    assert.equal(stub.sent.length, 1, "not sent");
    assert.equal(refused.preview!.generated, undefined);
    assert.match(refused.preview!.needsModel!, /about one person's marks, results or health, so it was not sent to the free AI model/);
    assert.deepEqual((await reservations()).slice(1).map(r => [r.state, r.cost_micros]), [["failed", "0"]]);
    assert.equal((await owner.query("SELECT 1 FROM ai_provider_call WHERE institution_id=$1 AND outcome='refused_personal' AND created_at >= $2", [i, started])).rowCount, 1);

    // The office's spending limits still apply before anything is sent: earlier paid usage today has used the limit up.
    const earlier = await reserveFeatureSpend(faculty, { feature: "knowledge_assistant", operation: `paid-${tag}`, model: "earlier-model", reserveMicros: 900 });
    assert.ok("id" in earlier);
    await settleFeatureSpend(faculty, earlier.id, { state: "settled", costMicros: 900 });
    await setSpendCap(admin, { feature: "knowledge_assistant", period: "day", usd: 0.0009 });
    const capped = (await agentRun(faculty, await runAgent(faculty, "knowledge-assistant", { question })))!;
    assert.match(capped.preview!.needsModel!, /daily AI spending limit for institutional knowledge assistant/);
    assert.equal(stub.sent.length, 1, "not sent past the office's limit");
    await removeSpendCap(admin, { feature: "knowledge_assistant", period: "day" });
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    globalThis.fetch = realFetch;
  }
  // Reconciliation: a fictional usage statement line for the Gemini response id at US$0 matches what NEXUS recorded.
  const csv = ["request_id,date,model,input_tokens,output_tokens,amount_usd", `gem_resp_${tag},${today},${model},812,52,0`].join("\n");
  const id = await importStatement(admin, { reference: `Fictional Gemini statement ${tag}`, provider: "Google Gemini (fictional)", from: today, to: today, csv });
  created.statements.push(id);
  const read = (await statement(admin, id))!;
  assert.deepEqual(read.items.filter(item => item.provider_request_id === `gem_resp_${tag}`).map(item => item.kind), ["matched"]);
});
