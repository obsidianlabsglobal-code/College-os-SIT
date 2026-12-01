import type { z } from "zod";
import type { ModelProvider, ModelResult } from "../aura/provider";
import { ModelNotSent, type CallLog } from "./gemini-calls";
import { containsPersonalData, guardPrompt, restoreNames } from "./personal-data";

// One structured (JSON-schema) Gemini request with the same protections as the catalog's Gemini port (lib/providers/ai.ts):
// personal data guard (unless the paid tier's data terms are approved), the deployment-wide request caps, then the one call.
// Used by the typed-request assistant (lib/aura/assistant.ts), whose prompt is a fixed system text plus a few values that
// come from records (club names) and the person's own message. Both the message and those values pass the guard, and a last
// check runs over exactly the system text and message that would leave; if anything the guard recognises remains, nothing
// is sent. A refusal throws ModelNotSent, which the caller settles as failed at no cost.

export type GuardedStructuredOptions = {
  model: string;
  // True unless the paid tier's data terms are approved (lib/providers/gemini.ts `redacts`).
  redact: boolean;
  // The college's own member names, read when a request is made.
  names: () => Promise<readonly string[]>;
  log: CallLog;
};

export type GuardedStructuredRequest<T extends z.ZodType> = {
  /** The person's own words. */
  message: string;
  /** Values from records that go into the system text (for example club names), in order. */
  values: readonly string[];
  /** Builds the system text from the values after the guard has cleaned them. */
  system: (values: readonly string[]) => string;
  schema: T;
  maxTokens: number;
  timeoutMs: number;
};

const prefix = "Item: ";

/** Puts members' names back into every string of a parsed answer. Local only. */
function restoreDeep(value: unknown, people: ReadonlyMap<string, string>): unknown {
  if (!people.size) return value;
  if (typeof value === "string") return restoreNames(value, people);
  if (Array.isArray(value)) return value.map(item => restoreDeep(item, people));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, restoreDeep(inner, people)]));
  return value;
}

/**
 * Sends one structured request to Gemini through the guard and the request caps. Returns the provider's result (with names
 * put back into the parsed answer) and how many personal items were removed; throws ModelNotSent when it was not sent.
 */
export async function guardedStructured<T extends z.ZodType>(provider: ModelProvider, options: GuardedStructuredOptions, request: GuardedStructuredRequest<T>):
  Promise<{ result: ModelResult<z.infer<T>>; removed: number }> {
  const { model, log } = options;
  let message = request.message;
  let values = [...request.values];
  let people: ReadonlyMap<string, string> = new Map();
  let removed = 0;
  if (options.redact) {
    const names = await options.names();
    // Each value is a material of its own, with a fixed prefix so a short value is never dropped as empty.
    const guarded = guardPrompt({ instruction: message, materials: values.map((text, index) => ({ id: `v${index}`, title: "", text: `${prefix}${text}` })) }, { names });
    if (!guarded.ok) {
      await log.refusedPersonal({ model, removed: 0 });
      throw new ModelNotSent(guarded.reason, "personal_data");
    }
    message = guarded.instruction;
    const byId = new Map(guarded.materials.map(item => [item.id, item.text]));
    values = values.map((_, index) => (byId.get(`v${index}`) ?? "(removed)").replace(/^Item:\s*/, "").trim() || "(removed)");
    people = guarded.people;
    removed = Object.values(guarded.removed).reduce((sum, n) => sum + n, 0);
  }
  const system = request.system(values);
  // A last check on exactly what would leave: nothing the guard recognises may remain anywhere in the request.
  if (options.redact && containsPersonalData(`${system}\n${message}`, await options.names())) {
    await log.refusedPersonal({ model, removed });
    throw new ModelNotSent("This request carries personal details that cannot be removed, so it was not sent to the free AI model.", "personal_data");
  }
  const claim = await log.claim({ model, redacted: options.redact, removed });
  if ("refused" in claim) throw new ModelNotSent(claim.refused, "rate_limit");
  const result = await provider.structured({ model, system, message, schema: request.schema, maxTokens: request.maxTokens, timeoutMs: request.timeoutMs });
  await log.finish(claim.id, { state: result.ok ? "succeeded" : result.indeterminate ? "indeterminate" : "failed", requestId: result.requestId,
    usage: result.usage ? { input: result.usage.input, output: result.usage.output } : null });
  return { result: result.ok ? { ...result, parsed: restoreDeep(result.parsed, people) as z.infer<T> } : result, removed };
}
