import { z } from "zod";
import type { ModelProvider, ModelResult, ModelUsage } from "../aura/provider";

// Google Gemini adapter (free services only, chosen by the founder). It talks to the public REST endpoint
// `models/{model}:generateContent` with the platform fetch: no extra package. Like the Anthropic client it receives text
// and a schema only, never database handles, records or tool executors, and it never retries, so an uncertain call is not
// repeated blindly. Tests pass a stub `fetch`; no real Gemini call is made anywhere in this repository's tests.
//
// Settings (environment only, see docs/AI_AND_MESSAGING_PROVIDERS.md):
//   NEXUS_AI_PROVIDER=gemini, GEMINI_API_KEY, GEMINI_INSTITUTIONS (comma-separated college ids),
//   GEMINI_MODEL_ROUTINE (required: no model id is assumed), GEMINI_MODEL_COMPLEX (optional, defaults to the routine one),
//   GEMINI_TIER=free|paid (default free), GEMINI_PAID_TERMS_APPROVED=true + GEMINI_PAID_TERMS_NOTE (paid tier without redaction),
//   GEMINI_MODEL_PRICES (USD per million tokens; 0 allowed on the free tier, which is also the default there),
//   GEMINI_RPM, GEMINI_RPD (request caps for the whole deployment), GEMINI_MAX_OUTPUT_TOKENS, GEMINI_TIMEOUT_MS,
//   GEMINI_THINKING_BUDGET (optional; passed through for models that think).

export const geminiEndpoint = "https://generativelanguage.googleapis.com/v1beta";

const modelId = z.string().regex(/^[a-z0-9.-]{3,80}$/);
const price = z.object({ input: z.number().min(0), output: z.number().min(0) }).strict();

const schema = z.object({
  apiKeyPresent: z.boolean(),
  routineModel: modelId,
  complexModel: modelId,
  tier: z.enum(["free", "paid"]),
  paidTermsApproved: z.boolean(),
  paidTermsNote: z.string().trim().max(200),
  prices: z.record(z.string(), price),
  institutions: z.array(z.uuid()),
  rpm: z.coerce.number().int().min(1).max(10_000),
  rpd: z.coerce.number().int().min(1).max(1_000_000),
  maxOutputTokens: z.coerce.number().int().min(256).max(8000),
  timeoutMs: z.coerce.number().int().min(1000).max(60000),
  thinkingBudget: z.coerce.number().int().min(0).max(24576).nullable(),
});
export type GeminiConfig = z.infer<typeof schema>;

const json = (raw: string | undefined) => { if (!raw) return {}; try { return JSON.parse(raw) as unknown; } catch { return null; } };
const list = (raw: string | undefined) => raw ? raw.split(",").map(value => value.trim()).filter(Boolean) : [];

/** Gemini settings from the environment, or a plain reason they are unusable. Nothing here is sent anywhere. */
export function geminiConfig(env: NodeJS.ProcessEnv = process.env): GeminiConfig | { error: string } {
  if (!env.GEMINI_MODEL_ROUTINE) return { error: "No Gemini model is set (GEMINI_MODEL_ROUTINE), so none can be called." };
  const result = schema.safeParse({
    apiKeyPresent: Boolean(env.GEMINI_API_KEY),
    routineModel: env.GEMINI_MODEL_ROUTINE,
    complexModel: env.GEMINI_MODEL_COMPLEX || env.GEMINI_MODEL_ROUTINE,
    tier: env.GEMINI_TIER || "free",
    paidTermsApproved: env.GEMINI_PAID_TERMS_APPROVED === "true",
    paidTermsNote: env.GEMINI_PAID_TERMS_NOTE ?? "",
    prices: json(env.GEMINI_MODEL_PRICES),
    institutions: list(env.GEMINI_INSTITUTIONS),
    rpm: env.GEMINI_RPM || 5,
    rpd: env.GEMINI_RPD || 100,
    maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS || 1500,
    timeoutMs: env.GEMINI_TIMEOUT_MS || 20000,
    thinkingBudget: env.GEMINI_THINKING_BUDGET || null,
  });
  return result.success ? result.data : { error: "Gemini settings are invalid." };
}

/**
 * Personal data is removed before every prompt leaves NEXUS unless the deployment is on Gemini's paid tier and the office's
 * approval of the paid data terms is recorded (flag plus a short note naming who approved it and when).
 */
export const redacts = (config: GeminiConfig) => !(config.tier === "paid" && config.paidTermsApproved && config.paidTermsNote.length >= 3);

/** USD per million tokens for the routine model. The free tier costs nothing unless a price is given; the paid tier needs one. */
export function geminiPrice(config: GeminiConfig, model = config.routineModel) {
  return config.prices[model] ?? (config.tier === "free" ? { input: 0, output: 0 } : null);
}

// ---- Structured output: zod -> the OpenAPI subset Gemini's responseSchema accepts ----

const kept = new Set(["type", "properties", "required", "items", "enum", "minItems", "maxItems", "minimum", "maximum", "nullable", "description", "anyOf", "format"]);
/** Converts a zod schema to Gemini's response schema (upper-case types, no additionalProperties or length keywords). */
export function geminiSchema(schema: z.ZodType): Record<string, unknown> {
  const convert = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(convert);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (!kept.has(key)) continue;
      if (key === "type" && typeof value === "string") out.type = value.toUpperCase();
      else if (key === "properties" && value && typeof value === "object") {
        out.properties = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, inner]) => [name, convert(inner)]));
        out.propertyOrdering = Object.keys(value as Record<string, unknown>);
      } else if (key === "format" && !["date-time", "enum"].includes(String(value))) continue;
      // zod's integer bounds (the safe-integer range) say nothing useful and are left out.
      else if ((key === "minimum" || key === "maximum") && Math.abs(Number(value)) >= Number.MAX_SAFE_INTEGER) continue;
      else out[key] = convert(value);
    }
    return out;
  };
  return convert(z.toJSONSchema(schema, { target: "openapi-3.0" })) as Record<string, unknown>;
}

// ---- Response shapes we read (everything else in the answer is ignored) ----

const usageMetadata = z.object({
  promptTokenCount: z.number().int().min(0).optional(), candidatesTokenCount: z.number().int().min(0).optional(),
  thoughtsTokenCount: z.number().int().min(0).optional(), cachedContentTokenCount: z.number().int().min(0).optional(),
}).loose();
const answer = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({ text: z.string().optional(), thought: z.boolean().optional() }).loose()).optional() }).loose().optional(),
    finishReason: z.string().optional(),
  }).loose()).optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).loose().optional(),
  usageMetadata: usageMetadata.optional(),
  modelVersion: z.string().optional(),
  responseId: z.string().optional(),
}).loose();
const failure = z.object({ error: z.object({ code: z.number().optional(), status: z.string().optional() }).loose() }).loose();

/**
 * Maps Gemini's token counts to the spend ledger. Thinking tokens are billed as output, so they count as output here.
 * Cached prompt tokens are part of the prompt count; they are reported separately for the record.
 */
export function geminiUsage(raw: unknown): ModelUsage | null {
  const parsed = usageMetadata.safeParse(raw);
  if (!parsed.success || parsed.data.promptTokenCount === undefined) return null;
  return { input: parsed.data.promptTokenCount, output: (parsed.data.candidatesTokenCount ?? 0) + (parsed.data.thoughtsTokenCount ?? 0),
    cacheRead: parsed.data.cachedContentTokenCount ?? 0, cacheWrite: 0 };
}

// A provider id is kept for reconciliation only if it is a plain token the spend ledger accepts.
const requestIdOf = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_.:-]{3,120}$/.test(value) ? value : null;

const verified = new Map<string, { ok: boolean; at: number }>();

/** The only code path that talks to Gemini. `fetch` and `apiKey` exist so tests can pass a stub transport. */
export function geminiProvider(options: { fetch?: typeof fetch; apiKey?: string; thinkingBudget?: number | null } = {}): ModelProvider {
  const send = options.fetch ?? globalThis.fetch;
  const key = options.apiKey ?? process.env.GEMINI_API_KEY ?? "";
  const headers = { "content-type": "application/json", "x-goog-api-key": key };
  return {
    id: "gemini",
    async available(model) {
      const cached = verified.get(model);
      if (cached && Date.now() - cached.at < 10 * 60_000) return cached.ok;
      try {
        const response = await send(`${geminiEndpoint}/models/${encodeURIComponent(model)}`, { method: "GET", headers, signal: AbortSignal.timeout(5000), redirect: "error" });
        if (response.status === 404) verified.set(model, { ok: false, at: Date.now() });
        else if (!response.ok) return false;
        else verified.set(model, { ok: true, at: Date.now() });
      } catch { return false; }
      return verified.get(model)!.ok;
    },
    async structured({ model, system, message, schema, maxTokens, timeoutMs }) {
      const started = performance.now();
      const elapsed = () => Math.round(performance.now() - started);
      type Result = ModelResult<z.infer<typeof schema>>;
      const body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: message }] }],
        generationConfig: {
          maxOutputTokens: maxTokens, candidateCount: 1, temperature: 0.2,
          responseMimeType: "application/json", responseSchema: geminiSchema(schema),
          ...(options.thinkingBudget !== undefined && options.thinkingBudget !== null ? { thinkingConfig: { thinkingBudget: options.thinkingBudget } } : {}),
        },
      };
      let response: Response;
      try {
        response = await send(`${geminiEndpoint}/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
      } catch {
        // A timeout or dropped connection may still have been counted by Google; the caller keeps the reservation as spent.
        return { ok: false, failure: "The model provider did not respond in time.", indeterminate: true, usage: null, requestId: null, latencyMs: elapsed() } satisfies Result;
      }
      let data: unknown;
      try { data = await response.json(); } catch { data = null; }
      if (!response.ok) {
        const status = failure.safeParse(data).data?.error.status ?? "";
        const failed = (text: string, indeterminate = false): Result => ({ ok: false, failure: text, indeterminate, usage: null, requestId: null, latencyMs: elapsed() });
        if (response.status === 429 || status === "RESOURCE_EXHAUSTED") return failed("The model provider is rate limiting requests.");
        if (response.status === 401 || response.status === 403 || status === "PERMISSION_DENIED" || status === "UNAUTHENTICATED"
          || (response.status === 400 && /API_KEY_INVALID|API key not valid/i.test(JSON.stringify(data ?? ""))))
          return failed("The model provider credential was rejected.");
        if (response.status === 404) return failed("The configured model is not available to this credential.");
        return failed(`The model provider returned an error (${response.status}).`, response.status >= 500);
      }
      const parsedAnswer = answer.safeParse(data);
      if (!parsedAnswer.success) {
        return { ok: false, failure: "The model response could not be validated.", indeterminate: true, usage: null, requestId: null, latencyMs: elapsed() };
      }
      const usage = geminiUsage(parsedAnswer.data.usageMetadata);
      const requestId = requestIdOf(parsedAnswer.data.responseId);
      const candidate = parsedAnswer.data.candidates?.[0];
      const finish = candidate?.finishReason ?? null;
      if (parsedAnswer.data.promptFeedback?.blockReason || ["SAFETY", "RECITATION", "BLOCKLIST", "PROHIBITED_CONTENT", "SPII", "LANGUAGE"].includes(finish ?? "")) {
        return { ok: false, failure: "The model declined this request.", indeterminate: false, usage, requestId, latencyMs: elapsed() };
      }
      const text = candidate?.content?.parts?.filter(part => !part.thought && typeof part.text === "string").map(part => part.text).join("");
      const parsed = (() => { try { return text ? schema.safeParse(JSON.parse(text)) : null; } catch { return null; } })();
      if (finish === "MAX_TOKENS" || !parsed?.success || !usage) {
        return { ok: false, failure: "The model response was incomplete.", indeterminate: !usage, usage, requestId, latencyMs: elapsed() };
      }
      return { ok: true, parsed: parsed.data, usage, requestId, model: parsedAnswer.data.modelVersion ?? model, stopReason: finish, latencyMs: elapsed() };
    },
  };
}
