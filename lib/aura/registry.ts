import { eventInput, type EventInput } from "../club-contracts";

export interface EventPlanProvider {
  id: string;
  prepare(input: EventInput, signal: AbortSignal): Promise<unknown>;
}

const deterministicProvider: EventPlanProvider = {
  id: "deterministic",
  async prepare(input, signal) {
    signal.throwIfAborted();
    return input;
  },
};

export const eventPlanner = {
  id: "clubverse.event-planner",
  version: 1,
  roles: ["student","faculty"],
  tools: { prepare: "prepare_event_plan", execute: "create_event_draft" },
  input: eventInput.strict(),
  output: eventInput.strict(),
  timeoutMs: 1000,
  maxToolCalls: 2,
  maxModelCalls: 0,
  // Preview admission per rolling hour; enforced in tasks.ts.
  limits: { actorPerHour: 20, institutionPerHour: 200 },
  approval: "task_owner_confirmation",
  provider: deterministicProvider,
} as const;

// AI-016 authority levels. L0 read, L1 draft, L2 runs after the owner confirms, L3 pre-authorized low-risk action
// (today only institution automation rules, never chat), L4 human-only. Every AURA tool declares its level; the
// router and the tool lookup refuse a level above the caller's allowance. L4 has no executor anywhere in AURA.
export type AuthorityLevel = 0 | 1 | 2 | 3 | 4;
export const authorityLabels = ["Read only", "Prepares drafts only", "Runs after confirmation", "Pre-authorized, low risk", "People only"] as const;
export const humanOnly: AuthorityLevel = 4;
export const authorityAllowance: Partial<Record<string, AuthorityLevel>> = { student: 2, faculty: 2 };
export const eventPlannerLevels = { [eventPlanner.tools.prepare]: 1, [eventPlanner.tools.execute]: 2 } as const satisfies Record<string, AuthorityLevel>;

// Sensitive decisions AURA can recognise but never make. Declared so the refusal is explicit and testable; none has a run.
export const humanOnlyDecisions = [
  { name: "publish_or_change_grade", domain: "grades", level: 4 },
  { name: "issue_or_revoke_credential", domain: "credentials", level: 4 },
  { name: "record_payment_or_refund", domain: "money", level: 4 },
  { name: "change_role_or_access", domain: "permissions", level: 4 },
] as const satisfies readonly { name: string; domain: string; level: AuthorityLevel }[];

export function withinAuthority(level: AuthorityLevel, role: string) {
  return level < humanOnly && level <= (authorityAllowance[role] ?? -1);
}
