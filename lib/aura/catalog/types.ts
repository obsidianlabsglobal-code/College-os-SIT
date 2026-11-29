import type { z } from "zod";
import type { Role, Scope } from "../../scope";

// Contracts for the AURA agent catalog (registry rows AGST, AGFT, AGHD and later areas). An agent is a registry
// entry: typed input, a fixed list of read tools that wrap existing access-checked domain readers, a deterministic
// plan that builds a cited preview, and optionally one draft that is written only after the owner confirms.
// Agents never query tables of their own and never decide grades, money, credentials or access.

export type AgentItem = { title: string; detail: string; href?: string; source: string };
export type AgentSection = { heading: string; items: AgentItem[]; empty?: string };

// One editable record the agent proposes. `fields` is what the owner sees and what `commit` receives back.
export type AgentDraft = {
  label: string;               // plain name of the record, e.g. "Service request"
  target: string;              // where it will be saved, in plain words, e.g. "Your service requests, as a new open request"
  fields: Record<string, string | number | boolean | null>;
  fieldLabels?: Record<string, string>;
  // Context the save step needs that the owner neither sees nor edits (for example the preview it must match).
  hidden?: Record<string, string>;
  // Fields the owner cannot edit, with the plain text shown in place of the stored value (e.g. a record's title for its ID).
  fixed?: Record<string, string>;
};

// A model-generated passage. Only produced through ModelPort with a validated schema; citations must name
// material IDs the agent supplied.
export type AgentGenerated = { text: string; citations: string[] };

export type AgentPreview = {
  summary: string;
  sections: AgentSection[];
  draft?: AgentDraft;
  generated?: AgentGenerated;
  // Set when the agent needs an approved model and none is configured. Plain words, shown to the user.
  needsModel?: string;
};

export type FieldOption = { value: string; label: string };
export type AgentField = {
  name: string; label: string;
  kind: "text" | "textarea" | "select" | "date" | "datetime" | "number";
  required?: boolean; max?: number; help?: string;
  example?: string;                  // a valid fictional value; browser checks fill required fields with it
  options?: FieldOption[];           // static options
  optionsFrom?: string;              // key into the agent's options() result
};

export type ModelMaterial = { id: string; title: string; text: string };
export type ModelRequest = { agent: string; instruction: string; materials: ModelMaterial[]; maxWords: number };
// The only way a catalog agent can reach a model. Production wiring returns null until a model, price, budget
// and institution are approved; tests inject a fixture. It receives text only: no scope, client or tools.
export interface ModelPort {
  id: string;
  generate(request: ModelRequest): Promise<unknown>;
  // AI-010: a priced port has its worst-case spend reserved under the office's limits before each call, and may return
  // `usage` ({ input, output } tokens) and `requestId` beside the passage so the reservation is settled and reconcilable.
  pricing?: { model: string; inputMicrosPerToken: number; outputMicrosPerToken: number };
}

export type AgentContext = {
  scope: Scope;
  timezone: string;
  // Runs one declared tool, records it (name, record count, duration) and enforces the agent's tool budget.
  call<T>(tool: string, run: () => Promise<T>, records?: (value: T) => number): Promise<T>;
  // Generates text from supplied materials when an approved model exists; returns null otherwise.
  generate(request: Omit<ModelRequest, "agent">): Promise<AgentGenerated | null>;
};

export type AgentTool = { name: string; domainService: string; permission: string };

export type CatalogAgent<I = Record<string, unknown>> = {
  id: string;                         // permanent registry ID, e.g. "AGST-001"
  key: string;                        // URL slug, e.g. "daily-planner"
  area: "student" | "faculty" | "department" | "leadership" | "office" | "community" | "campus";
  label: string;                      // plain name on screen
  purpose: string;                    // one sentence on screen
  roles: readonly Role[];
  version: number;
  mode: "deterministic" | "model";    // model: needs an approved model for its generated part
  // "sentence": every sentence of a generated passage must cite a supplied material as [id], and a passage that claims a
  // decision (approved, booked, sent) or carries a web link is withheld. Agents without it keep the whole-passage check.
  grounding?: "sentence";
  tools: readonly AgentTool[];
  maxToolCalls: number;
  fields: readonly AgentField[];
  input: z.ZodType<I>;
  options?(scope: Scope): Promise<Record<string, FieldOption[]>>;
  plan(context: AgentContext, input: I): Promise<AgentPreview>;
  // Saves the confirmed draft through an existing domain service, which re-checks the caller's authority.
  // Returns the new record's ID and the in-app path where the owner can open it (without the workspace query).
  commit?(scope: Scope, draft: AgentDraft): Promise<{ entity: string; href: string; message: string }>;
};

export const anyAgent = <I>(agent: CatalogAgent<I>) => agent as unknown as CatalogAgent<Record<string, unknown>>;

// Declare one agent with its own typed input; lists of agents hold the erased type.
export function defineAgent<I>(agent: CatalogAgent<I>): CatalogAgent { return anyAgent(agent); }
