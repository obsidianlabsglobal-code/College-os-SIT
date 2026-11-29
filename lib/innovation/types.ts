import type { z } from "zod";
import type { AgentSection, AgentField, FieldOption } from "../aura/catalog/types";
import type { Role, Scope } from "../scope";

// Research and invention portfolio (registry INV-001..015). An experiment states a hypothesis, its baseline (the way
// the college works today), a prototype (the new mechanism) and a failure condition, then measures both from records
// the caller can already read. Results hold aggregate numbers only. Nothing here claims a hypothesis is proven:
// a measurement is evidence for a human decision to retain, revise or stop it.

export type Metric = { value: number | null; unit: string; detail: string };
export type Comparison = { measure: string; baseline: Metric; prototype: Metric; better: "higher" | "lower" };
export type Guardrail = { label: string; ok: boolean | null; detail: string };

export type ExperimentResult = {
  summary: string;
  comparisons: Comparison[];
  guardrails: Guardrail[];
  sections: AgentSection[];          // supporting rows; aggregate or the caller's own records only
  sampleSize: number;                // how many records or people the numbers rest on
  limits: string[];                  // what this measurement cannot show, in plain words
  needsModel?: string;
};

export type ExperimentContext = {
  scope: Scope;
  timezone: string;
  // Runs one declared reader and records its name.
  call<T>(tool: string, run: () => Promise<T>): Promise<T>;
  // Accounts that opted in to this experiment and have not withdrawn (for prototypes over personal records).
  participants(): Promise<{ account: string; role: Role }[]>;
};

export type Experiment<I = Record<string, unknown>> = {
  id: string;                        // "INV-001"
  key: string;                       // URL slug
  label: string;                     // plain name on screen
  hypothesis: string;                // one sentence, plain words
  baseline: string;                  // how it works today
  prototype: string;                 // what the prototype does
  failureCondition: string;          // when the hypothesis is rejected
  roles: readonly Role[];            // who may run the measurement
  participation?: { roles: readonly Role[]; explanation: string }; // opt-in for people whose records the prototype uses
  version: number;
  mode: "deterministic" | "model";
  tools: readonly string[];
  fields: readonly AgentField[];
  input: z.ZodType<I>;
  options?(scope: Scope): Promise<Record<string, FieldOption[]>>;
  measure(context: ExperimentContext, input: I): Promise<ExperimentResult>;
};

export function defineExperiment<I>(experiment: Experiment<I>): Experiment { return experiment as unknown as Experiment; }
