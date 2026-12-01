import { admissionLimits, findCapability, type CapabilityName, type CapabilityResult } from "./capabilities";
import type { Scope } from "../scope";

// AI-012: bounded deterministic orchestration. A plan is a fixed, declared list of AURA read tools; a step may need
// an earlier step to have succeeded. No model plans or reorders anything. Each step runs through the tool's own
// domain service and the caller's live grants, with a step timeout; a failed step skips its dependants and the
// remaining independent steps still run.

export type PlanStep = { tool: CapabilityName; needs?: CapabilityName };
export type StepOutcome = { tool: CapabilityName; label: string; status: "succeeded" | "failed" | "skipped" };

export const maxPlanSteps = admissionLimits.toolCallsPerRequest;  // also the aura_request.tool_calls CHECK
export const stepTimeoutMs = 5000;

export const plans = {
  student: { name: "day_briefing", label: "Your day", steps: [
    { tool: "get_next_class" }, { tool: "list_my_timetable", needs: "get_next_class" },
    { tool: "list_pending_assignments" }, { tool: "list_notices" }] },
  faculty: { name: "teaching_briefing", label: "Your teaching day", steps: [
    { tool: "get_next_class" }, { tool: "list_my_timetable", needs: "get_next_class" },
    { tool: "list_pending_evaluations" }, { tool: "list_notices" }] },
} as const satisfies Record<"student" | "faculty", { name: string; label: string; steps: readonly PlanStep[] }>;

/** Null when the plan may run for this role; otherwise why it is refused. Checked before any step runs. */
export function checkPlan(steps: readonly PlanStep[], role: Scope["role"]) {
  if (!steps.length || steps.length > maxPlanSteps) return "A plan has between one and five steps.";
  const seen = new Set<string>();
  for (const step of steps) {
    const tool = findCapability(step.tool, role);
    // Plans only combine reads. Anything that writes keeps its own confirmation path.
    if (!tool || !("run" in tool) || tool.level !== 0) return "A step in this plan is not available for your role.";
    if (seen.has(step.tool)) return "A plan step is repeated.";
    if (step.needs && !seen.has(step.needs)) return "A step depends on one that does not run before it.";
    seen.add(step.tool);
  }
  return null;
}

type Runner = (tool: CapabilityName, signal: AbortSignal) => Promise<CapabilityResult>;

export async function executePlan(scope: Scope, steps: readonly PlanStep[], run?: Runner) {
  const refused = checkPlan(steps, scope.role);
  if (refused) throw new Error(refused);
  const query = new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();
  const runner: Runner = run ?? (async tool => {
    const capability = findCapability(tool, scope.role);
    if (!capability || !("run" in capability)) throw new Error("unavailable");
    return capability.run(scope as Scope & { role: "student" | "faculty" }, query);
  });
  const outcomes: StepOutcome[] = [];
  const results = new Map<CapabilityName, CapabilityResult>();
  for (const step of steps) {
    const label = findCapability(step.tool, scope.role)!.label;
    if (step.needs && !results.has(step.needs)) { outcomes.push({ tool: step.tool, label, status: "skipped" }); continue; }
    const signal = AbortSignal.timeout(stepTimeoutMs);
    try {
      const output = await Promise.race([runner(step.tool, signal), new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(new Error("timed_out")), { once: true }))]);
      results.set(step.tool, output);
      outcomes.push({ tool: step.tool, label, status: "succeeded" });
    } catch {
      outcomes.push({ tool: step.tool, label, status: "failed" });
    }
  }
  return { outcomes, results, toolCalls: outcomes.filter(outcome => outcome.status !== "skipped").length };
}
