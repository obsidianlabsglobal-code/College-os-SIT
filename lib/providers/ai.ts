import { z } from "zod";
import { auraModelConfig, modelGate } from "../aura/config";
import { anthropicProvider, type ModelProvider } from "../aura/provider";
import type { ModelPort, ModelRequest } from "../aura/catalog/types";
import { geminiConfig, geminiPrice, geminiProvider, redacts, type GeminiConfig } from "./gemini";
import { dbCallLog, memberNames, ModelNotSent, type CallLog } from "./gemini-calls";
import { containsPersonalData, guardPrompt, restoreNames } from "./personal-data";

export { ModelNotSent } from "./gemini-calls";

// One AI model switch for every AURA writing path (catalog agents, the course tutor, the knowledge and faculty
// assistants). Which provider answers is decided by environment variables only:
//
//   nothing set                          -> not configured: every page shows the cited records and says writing is off
//   AURA_MODEL_ENABLED=true + ANTHROPIC_API_KEY + AURA_MODEL_INSTITUTIONS (this college) + AURA_MODEL_PRICES (routine model)
//                                        -> Anthropic, priced, so every call is reserved under the office's AI spend limits
//   NEXUS_AI_PROVIDER=fake               -> deterministic test model, only against a local database or the fictional pilot
//   NEXUS_AI_PROVIDER=gemini + GEMINI_API_KEY + GEMINI_INSTITUTIONS (this college) + GEMINI_MODEL_ROUTINE
//                                        -> Google Gemini (lib/providers/gemini.ts). On the free tier (the default) every
//                                           prompt passes the personal data guard (lib/providers/personal-data.ts) inside the
//                                           port, so no caller can skip it; requests are capped per minute and per day.
//
// The real providers are never called from tests: they use the test model or pass a stub fetch to the provider client.

export type ProviderState = "not_configured" | "test" | "live";
// `notice` is a plain sentence the office must see beside the status (for example what the free Gemini tier means).
export type ProviderStatus = { state: ProviderState; provider: string | null; model: string | null; detail: string; notice?: string };

export const geminiFreeNotice = "Free-tier AI (Gemini) may be used by Google to improve its products, so NEXUS removes personal data before sending, and some requests are refused.";

const localOnly = (env: NodeJS.ProcessEnv) => {
  const host = (() => { try { return new URL(env.DATABASE_URL ?? "").hostname; } catch { return ""; } })();
  return ["127.0.0.1", "localhost"].includes(host) || env.NEXUS_FICTIONAL_PILOT === "true";
};

const generated = z.object({ text: z.string().trim().min(1).max(4000), citations: z.array(z.string().max(160)).min(1).max(10) }).strict();

/** Splits text into sentences; keeps only ones with letters in them. */
const sentences = (text: string) => text.replace(/\s+/g, " ").split(/(?<=[.!?])\s+/).map(part => part.trim()).filter(part => /[a-z]{2}/i.test(part));
// Words that would make a passage claim a decision or carry a link; the test model leaves such sentences out.
const unsafe = /https?:\/\/|www\.|\b(?:approved|booked|confirmed|granted|issued|sent|submitted|reserved|published|signed)\b/i;

/**
 * Deterministic test model. It "writes" by quoting the first usable sentence of each supplied material (up to three),
 * each ending with that material's id in brackets, so every passage is grounded and its citations are exactly the
 * materials it quoted. Same input, same output. It never calls anything outside this process.
 */
export const testModel: ModelPort = {
  id: "test-model",
  async generate(request: ModelRequest) {
    const parts: string[] = [];
    const cited: string[] = [];
    let words = 0;
    for (const material of request.materials) {
      if (cited.length >= 3) break;
      const pick = sentences(material.text).find(part => !unsafe.test(part) && !/\[[^\]]*\]/.test(part));
      if (!pick) continue;
      // The citation goes before the full stop, so the runtime's sentence check finds it inside the sentence.
      const clipped = pick.split(" ").slice(0, Math.max(5, Math.min(40, request.maxWords - words - 2))).join(" ").replace(/[.!?,;:]*$/, "");
      words += clipped.split(" ").length + 1;
      if (words > request.maxWords) break;
      parts.push(`${clipped} [${material.id}].`);
      cited.push(material.id);
    }
    if (!cited.length) throw new Error("The test model found no usable sentence in the supplied materials.");
    return { text: parts.join(" "), citations: cited };
  },
};

const system = [
  "You write short, plain-English passages for students and staff of one college.",
  "Use only the supplied materials. After every sentence, cite the material it came from by its id in square brackets, for example [m1].",
  "Never include web links. Never say that anything was approved, booked, confirmed, granted, issued, sent, submitted, reserved, published or signed: only people decide those.",
  "If the materials do not answer the instruction, say so in one sentence citing the closest material.",
  "Return JSON with `text` (the passage) and `citations` (the ids you cited).",
].join(" ");

/** Wraps a structured-output provider as the catalog's priced model port. Throws on any failed call so the runtime refuses. */
export function anthropicPort(provider: ModelProvider, model: string, price: { input: number; output: number }, limits: { maxOutputTokens: number; timeoutMs: number }): ModelPort {
  return {
    id: provider.id,
    // Prices are USD per million tokens, so micro-dollars per token are the same numbers.
    pricing: { model, inputMicrosPerToken: price.input, outputMicrosPerToken: price.output },
    async generate(request) {
      const materials = request.materials.map(item => `<material id="${item.id.replace(/"/g, "")}" title="${item.title.replace(/"/g, "'")}">\n${item.text}\n</material>`).join("\n");
      const result = await provider.structured({
        model, system: `${system} Keep it under ${request.maxWords} words.`, schema: generated,
        message: `${request.instruction}\n\n${materials}`,
        maxTokens: Math.min(limits.maxOutputTokens, request.maxWords * 3 + 200), timeoutMs: limits.timeoutMs,
      });
      if (!result.ok) throw new Error(result.failure);
      return { ...result.parsed, usage: { input: result.usage.input, output: result.usage.output }, ...(result.requestId ? { requestId: result.requestId } : {}) };
    },
  };
}

export type GeminiPortOptions = {
  model: string; price: { input: number; output: number }; maxOutputTokens: number; timeoutMs: number;
  // True unless the paid tier's data terms are approved: every prompt passes the personal data guard before it is sent.
  redact: boolean;
  // The college's own member names, read when a request is made.
  names: () => Promise<readonly string[]>;
  log: CallLog;
};

/**
 * Wraps the Gemini provider as a priced model port. The order inside `generate` is fixed: guard (free tier), request cap,
 * then the one call. A request the guard or the cap refuses throws ModelNotSent and is never sent; a failed call throws
 * so the runtime refuses it. Names replaced by "Person A" placeholders are put back into the answer here, locally.
 */
export function geminiPort(provider: ModelProvider, options: GeminiPortOptions): ModelPort {
  const { model, price, log } = options;
  return {
    id: provider.id,
    // Free-tier prices are 0, but the runtime still reserves and settles every call, so the office's limits and counts apply.
    pricing: { model, inputMicrosPerToken: price.input, outputMicrosPerToken: price.output },
    async generate(request) {
      let { instruction, materials } = request;
      let people: ReadonlyMap<string, string> = new Map();
      let removed = 0;
      if (options.redact) {
        const names = await options.names();
        const guarded = guardPrompt({ instruction, materials }, { names });
        if (!guarded.ok) {
          await log.refusedPersonal({ model, removed: 0 });
          throw new ModelNotSent(guarded.reason, "personal_data");
        }
        ({ instruction, materials, people } = guarded);
        removed = Object.values(guarded.removed).reduce((sum, n) => sum + n, 0);
        // A last check on exactly what would leave: nothing the guard recognises may remain.
        if (containsPersonalData([instruction, ...materials.flatMap(m => [m.title, m.text])].join("\n"), names)) {
          await log.refusedPersonal({ model, removed });
          throw new ModelNotSent("This request carries personal details that cannot be removed, so it was not sent to the free AI model.", "personal_data");
        }
      }
      const claim = await log.claim({ model, redacted: options.redact, removed });
      if ("refused" in claim) throw new ModelNotSent(claim.refused, "rate_limit");
      const body = materials.map(item => `<material id="${item.id.replace(/"/g, "")}" title="${item.title.replace(/"/g, "'")}">\n${item.text}\n</material>`).join("\n");
      const result = await provider.structured({
        model, system: `${system} Keep it under ${request.maxWords} words.`, schema: generated,
        message: `${instruction}\n\n${body}`,
        maxTokens: Math.min(options.maxOutputTokens, request.maxWords * 3 + 200), timeoutMs: options.timeoutMs,
      });
      await log.finish(claim.id, { state: result.ok ? "succeeded" : result.indeterminate ? "indeterminate" : "failed", requestId: result.requestId,
        usage: result.usage ? { input: result.usage.input, output: result.usage.output } : null });
      if (!result.ok) throw new Error(result.failure);
      return { text: restoreNames(result.parsed.text, people), citations: result.parsed.citations,
        usage: { input: result.usage.input, output: result.usage.output }, ...(result.requestId ? { requestId: result.requestId } : {}) };
    },
  };
}

export type AiDeps = { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; log?: CallLog; names?: () => Promise<readonly string[]> };

function geminiStatus(institution: string | null, env: NodeJS.ProcessEnv): ProviderStatus {
  const config = geminiConfig(env);
  const off = (detail: string, model: string | null = null): ProviderStatus => ({ state: "not_configured", provider: null, model, detail });
  if ("error" in config) return off(config.error);
  if (!config.apiKeyPresent) return off("No Gemini API key is configured (GEMINI_API_KEY).");
  if (!institution || !config.institutions.includes(institution)) return off("Gemini is not approved for this college's data.");
  if (!geminiPrice(config)) return off(`No verified price is set for ${config.routineModel} on the paid tier, so it cannot be called.`, config.routineModel);
  const caps = `at most ${config.rpm} requests a minute and ${config.rpd} a day`;
  if (!redacts(config)) return { state: "live", provider: "gemini", model: config.routineModel,
    detail: `Google Gemini ${config.routineModel}, paid tier, within the office's AI spending limits and ${caps}.`,
    notice: `Paid-tier AI (Gemini): the office recorded approval of Google's paid data terms (${config.paidTermsNote}), so prompts are sent without removing personal data.` };
  return { state: "live", provider: "gemini", model: config.routineModel,
    detail: `Google Gemini ${config.routineModel}, free tier, within the office's AI spending limits and ${caps}.`,
    notice: config.tier === "paid"
      ? `${geminiFreeNotice} The paid tier is set, but the office's approval of its data terms is not recorded, so personal data is still removed.`
      : geminiFreeNotice };
}

function geminiModel(institution: string, config: GeminiConfig, deps: AiDeps, env: NodeJS.ProcessEnv): ModelPort | null {
  const price = geminiPrice(config);
  if (!price) return null;
  return geminiPort(geminiProvider({ fetch: deps.fetch, apiKey: env.GEMINI_API_KEY, thinkingBudget: config.thinkingBudget }), {
    model: config.routineModel, price, maxOutputTokens: config.maxOutputTokens, timeoutMs: config.timeoutMs, redact: redacts(config),
    names: deps.names ?? (() => memberNames(institution)), log: deps.log ?? dbCallLog(institution, { rpm: config.rpm, rpd: config.rpd }),
  });
}

/** Why the AI model is off for this college, in plain words, or null when a model is switched on. */
export function aiStatus(institution: string | null, deps: AiDeps = {}): ProviderStatus {
  const env = deps.env ?? process.env;
  if (env.NEXUS_AI_PROVIDER === "gemini") return geminiStatus(institution, env);
  if (env.NEXUS_AI_PROVIDER === "fake") {
    return localOnly(env)
      ? { state: "test", provider: "test-model", model: null, detail: "Test model for fictional data: it quotes the supplied records with citations. It is not a real AI model." }
      : { state: "not_configured", provider: null, model: null, detail: "The test model is allowed only on a local database or the fictional pilot." };
  }
  const config = auraModelConfig(env);
  const gate = modelGate(config, institution ?? "");
  if (gate || "error" in config) {
    const plain = !("error" in config) && !config.enabled ? "No AI model is switched on for this deployment." : gate ?? "AI model settings are invalid.";
    return { state: "not_configured", provider: null, model: null, detail: plain };
  }
  if (!config.prices[config.routineModel]) return { state: "not_configured", provider: null, model: config.routineModel, detail: `No verified price is set for ${config.routineModel}, so it cannot be called.` };
  return { state: "live", provider: "anthropic", model: config.routineModel, detail: `Anthropic ${config.routineModel}, within the office's AI spending limits.` };
}

/** The model port for one college, or null when none is switched on. */
export function aiModelFor(institution: string | null, deps: AiDeps = {}): ModelPort | null {
  const status = aiStatus(institution, deps);
  if (status.state === "test") return testModel;
  if (status.state !== "live") return null;
  const env = deps.env ?? process.env;
  if (status.provider === "gemini") {
    const config = geminiConfig(env);
    return "error" in config || !institution ? null : geminiModel(institution, config, deps, env);
  }
  const config = auraModelConfig(env);
  if ("error" in config) return null;
  return anthropicPort(anthropicProvider({ fetch: deps.fetch, apiKey: env.ANTHROPIC_API_KEY }), config.routineModel,
    config.prices[config.routineModel], { maxOutputTokens: config.maxOutputTokens, timeoutMs: config.timeoutMs });
}
