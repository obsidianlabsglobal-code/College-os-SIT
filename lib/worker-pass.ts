// AI-013 (free hosting): one bounded worker pass. Each step runs only while time is left in the budget; a step still
// running when the budget ends is reported as unfinished and the pass returns, so a serverless function answers before
// its platform limit. Unfinished work is safe to leave: jobs, deliveries and feeds are claimed with leases that expire
// and are claimed again by the next pass (lib/automation.ts, lib/channel-delivery.ts, lib/research-feeds.ts).

export type WorkerStep = { name: string; run: () => Promise<unknown> };
export type StepOutcome =
  | { status: "done"; ms: number; result: unknown }
  | { status: "failed"; ms: number; code: string }
  | { status: "unfinished"; ms: number }
  | { status: "skipped" };
export type PassResult = { complete: boolean; budgetMs: number; elapsedMs: number; steps: Record<string, StepOutcome> };

const errorCode = (error: unknown) => String((error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code) || "unknown");

export async function runWorkerPass(steps: WorkerStep[], { budgetMs, minStepMs = 1_500, now = Date.now }:
  { budgetMs: number; minStepMs?: number; now?: () => number }): Promise<PassResult> {
  const started = now(), deadline = started + budgetMs;
  const outcomes: Record<string, StepOutcome> = {};
  for (const step of steps) {
    const remaining = deadline - now();
    if (remaining < minStepMs) { outcomes[step.name] = { status: "skipped" }; continue; }
    const begun = now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">(resolve => { timer = setTimeout(() => resolve("late"), remaining); });
    const work = step.run().then(result => ({ ok: true as const, result }), error => ({ ok: false as const, error }));
    const settled = await Promise.race([work, late]);
    clearTimeout(timer);
    if (settled === "late") {
      // Keep the step's own failure from becoming an unhandled rejection after the pass has answered.
      void work.then(outcome => { if (!outcome.ok) console.error("Worker step failed after the pass ended", { step: step.name, code: errorCode(outcome.error) }); });
      outcomes[step.name] = { status: "unfinished", ms: now() - begun };
    } else if (settled.ok) {
      outcomes[step.name] = { status: "done", ms: now() - begun, result: settled.result };
    } else {
      console.error("Worker step failed", { step: step.name, code: errorCode(settled.error) });
      outcomes[step.name] = { status: "failed", ms: now() - begun, code: errorCode(settled.error) };
    }
  }
  return { complete: Object.values(outcomes).every(o => o.status === "done"), budgetMs, elapsedMs: now() - started, steps: outcomes };
}
