// AI-013 (free hosting): one bounded worker pass. Each step runs only while time is left in the budget; a step still
// running when the budget ends is reported as unfinished and the pass returns, so a serverless function answers before
// its platform limit. Unfinished work is safe to leave: jobs, deliveries and feeds are claimed with leases that expire
// and are claimed again by the next pass (lib/automation.ts, lib/channel-delivery.ts, lib/research-feeds.ts).

/** `share` is how much of the time left when the step starts it may plan to use (1 when not given), so a long queue in one step
 * leaves time for the next. The step gets that moment as `until` and starts no new batch after it. */
export type WorkerStep = { name: string; share?: number; run: (until: number) => Promise<unknown> };
export type StepOutcome =
  | { status: "done"; ms: number; result: unknown }
  | { status: "failed"; ms: number; code: string }
  | { status: "unfinished"; ms: number }
  | { status: "skipped" };
export type PassResult = { complete: boolean; budgetMs: number; elapsedMs: number; steps: Record<string, StepOutcome> };

const errorCode = (error: unknown) => String((error && typeof error === "object" && "code" in error && (error as { code?: unknown }).code) || "unknown");

/**
 * Repeats one bounded batch until it comes back less than full, or the next one, taken to last as long as the slowest so far,
 * would pass `until`. The first batch always runs. Each batch claims its own work with its own leases, so stopping between two
 * batches leaves nothing claimed. Returns the counts added up.
 */
export async function drainBatches<T extends Record<string, number>>(until: number, size: number, batch: () => Promise<T>,
  handled: (counts: T) => number = counts => Object.values(counts).reduce((sum, n) => sum + n, 0), now: () => number = Date.now): Promise<T & { batches: number }> {
  const total: Record<string, number> = { batches: 0 };
  let slowest = 0, full: boolean;
  do {
    const begun = now(), counts = await batch();
    slowest = Math.max(slowest, now() - begun);
    for (const [key, n] of Object.entries(counts)) total[key] = (total[key] ?? 0) + n;
    total.batches++;
    full = handled(counts) >= size;
  } while (full && now() + slowest < until);
  return total as T & { batches: number };
}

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
    const work = step.run(begun + remaining * (step.share ?? 1)).then(result => ({ ok: true as const, result }), error => ({ ok: false as const, error }));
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
