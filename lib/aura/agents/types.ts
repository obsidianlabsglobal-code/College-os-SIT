import type { PoolClient } from "pg";
import { z } from "zod";
import type { Role, Scope } from "../../scope";
import { viewerLocale } from "../../locale-format";

// aura-b's catalog agent definitions. They run on the shared catalog runtime in lib/aura/catalog (one run table, one
// set of screens) through lib/aura/catalog/catalog-b.ts, which adapts each entry to that runtime's CatalogAgent.
// A catalog agent is a versioned registry entry on the existing AURA runtime, not a framework of its own. It declares
// who may use it, a strict input schema, the read tools it may call (each wrapping an existing access-checked domain
// reader) and, optionally, one write that only runs after the run owner confirms the exact preview.

export type AgentArea = "leadership" | "administration" | "community" | "campus";
export type Tone = "attention" | "ok" | "info";

export type PreviewItem = { title: string; detail: string; href?: string; tone?: Tone };
export type PreviewSection = { heading: string; items: PreviewItem[]; empty?: string };
/** Editable text an agent proposes (a notice, a document, a message). Shown as text, saved only on confirmation. */
export type DraftText = { title: string; body: string };

export type AgentPreview = {
  summary: string;
  sections: PreviewSection[];
  /** Plain-language names of the records the preview was built from. */
  sources: string[];
  assumptions?: string[];
  draft?: DraftText;
  /** Set when part of the job needs generated language and no approved model is configured. */
  modelNeeded?: string;
};

export type FieldOption = { value: string; label: string };
export type AgentField = {
  name: string; label: string;
  type: "text" | "textarea" | "number" | "date" | "datetime" | "select";
  required?: boolean; max?: number; min?: number; hint?: string; placeholder?: string;
  /** A valid fictional value; browser checks fill the field with it. */
  example?: string;
  /** Static options, or options read for the caller (their clubs, routes, labs). */
  options?: FieldOption[] | ((scope: Scope) => Promise<FieldOption[]>);
};

export type ToolContext = { scope: Scope; query: string };
export type AgentTool<T = unknown> = {
  name: string;
  /** Existing domain service the tool calls, and the permission it relies on (for the tool catalog). */
  domainService: string; permission: string;
  run: (context: ToolContext, args?: unknown) => Promise<T>;
  /** How many records the result holds, for the invocation log. */
  count?: (result: T) => number;
};

/** Generated language for a "needs_model" agent. No approved provider exists; tests inject a fixture writer. */
export type DraftWriter = {
  id: string;
  write: (request: { agent: string; purpose: string; facts: string[]; maxCharacters: number }, signal: AbortSignal) => Promise<string>;
};

export type PrepareContext = {
  scope: Scope; query: string;
  /** Calls one of the agent's declared tools and records it. Undeclared tools are refused. */
  call: <T>(tool: AgentTool<T>, args?: unknown) => Promise<T>;
  /** Present only when a model writer was supplied; otherwise the agent must say what needs a model. */
  writer?: DraftWriter;
  now: Date;
};

export type AgentWrite<I> = {
  /** Lower-case key stored on the run, e.g. "draft_notice". */
  action: string;
  /** Button text, e.g. "Save as draft notice". Must say it is a draft or a request, never a final decision. */
  label: string;
  /** One sentence on what confirming does and what stays with people. */
  effect: string;
  domainService: string;
  /**
   * Runs inside the confirmation transaction (domain services' own transactions join it as savepoints). Recheck access
   * through the domain service, write, and return the persistent record it created.
   */
  run: (scope: Scope, input: I, preview: AgentPreview, client: PoolClient) => Promise<{ kind: string; ref: string }>;
  /** In-app path (no workspace query) where the owner opens what was saved. Defaults to the agent's own page. */
  resultHref?: (ref: string, input: I) => string;
};

export type CatalogAgent<I extends Record<string, unknown> = Record<string, unknown>> = {
  id: `aura.${AgentArea}.${string}`;
  registryId: string;
  area: AgentArea;
  version: number;
  label: string;
  description: string;
  roles: readonly Role[];
  generation: "deterministic" | "needs_model";
  input: z.ZodType<I>;
  fields: AgentField[];
  tools: AgentTool<any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  maxToolCalls: number;
  /** Extra access check beyond the role (club officer grant, transport office, lab custodian). Throw to refuse. */
  authorize?: (scope: Scope, input: I) => Promise<void>;
  prepare: (context: PrepareContext, input: I) => Promise<AgentPreview>;
  write?: AgentWrite<I>;
};

export const defineAgent = <I extends Record<string, unknown>>(agent: CatalogAgent<I>) => agent as unknown as CatalogAgent;

// Shared input helpers so each agent stays strict and bounded.
export const text = (max: number) => z.string().trim().min(1).max(max);
export const optionalText = (max: number) => z.string().trim().max(max).optional().transform(value => value || undefined);
export const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01.");
export const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Use a date and time.");
export const count = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

export const formatDate = (value: Date | string, timezone = "Asia/Kolkata") =>
  new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone }).format(new Date(value));
export const formatDateTime = (value: Date | string, timezone = "Asia/Kolkata") =>
  new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(value));
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
