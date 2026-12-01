import { z } from "zod";
import { auraModelConfig, modelGate } from "../aura/config";
import { anthropicProvider, type ModelProvider } from "../aura/provider";
import type { ModelPort, ModelRequest } from "../aura/catalog/types";

// One AI model switch for every AURA writing path (catalog agents, the course tutor, the knowledge and faculty
// assistants). Which provider answers is decided by environment variables only:
//
//   nothing set                          -> not configured: every page shows the cited records and says writing is off
//   AURA_MODEL_ENABLED=true + ANTHROPIC_API_KEY + AURA_MODEL_INSTITUTIONS (this college) + AURA_MODEL_PRICES (routine model)
//                                        -> Anthropic, priced, so every call is reserved under the office's AI spend limits
//   NEXUS_AI_PROVIDER=fake               -> deterministic test model, only against a local database or the fictional pilot
//
// The real provider is never called from tests: they use the test model or pass a stub fetch to the Anthropic client.

export type ProviderState = "not_configured" | "test" | "live";
export type ProviderStatus = { state: ProviderState; provider: string | null; model: string | null; detail: string };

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

export type AiDeps = { env?: NodeJS.ProcessEnv; fetch?: typeof fetch };

/** Why the AI model is off for this college, in plain words, or null when a model is switched on. */
export function aiStatus(institution: string | null, deps: AiDeps = {}): ProviderStatus {
  const env = deps.env ?? process.env;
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
  const config = auraModelConfig(deps.env ?? process.env);
  if ("error" in config) return null;
  return anthropicPort(anthropicProvider({ fetch: deps.fetch, apiKey: (deps.env ?? process.env).ANTHROPIC_API_KEY }), config.routineModel,
    config.prices[config.routineModel], { maxOutputTokens: config.maxOutputTokens, timeoutMs: config.timeoutMs });
}
