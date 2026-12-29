import type { Pool } from "pg";

// How the web server hears that a request queued work, and what it does about it. Whichever page, action or database function adds a job, the
// database answers that statement with one INFO message (JOB_QUEUED, db/999_…_060). lib/db.ts passes it on here, inside the request
// that caused it, so no action has to announce anything and no query is spent on finding out. Scripts and tests set no handler.

export const JOB_QUEUED = "NXJOB";
/** `used`: a request takes a connection (must cost nothing). `queued`: a statement of this request added a job. Both get the web app's own pool. */
export type QueuedWork = { used: (pool: Pool) => void; queued: (pool: Pool) => void };
// On globalThis because the server's start-up file and its pages are separate bundles.
const key = Symbol.for("nexus.queued-work");
export const queuedWork = () => (globalThis as { [key]?: QueuedWork })[key];
export const setQueuedWork = (handler: QueuedWork | undefined) => { (globalThis as { [key]?: QueuedWork })[key] = handler; };

/** Work whose time comes later (a phone alert held for the night, a second try, "due within 24 hours", a reminder) queues nothing new when it falls
 * due. So the first request a server answers, and then one request in five minutes, also looks once whether any is due, and all servers together look
 * once in that time (runLook). No timer, no page polls. */
export const LOOK_EVERY_MS = 5 * 60_000;
const SOON_MS = 20_000;
type Done = { rounds: number; ms: number; more: boolean; counts: Record<string, number> } | null;

/**
 * Called once when the web server starts (instrumentation.ts). `after` is Next's: it runs the callback when the response is finished and
 * keeps a serverless function alive until it has settled. Requests of one server share one pass at a time here, before the claim in the
 * database. The pass itself (lib/quick-alerts.ts) is loaded the first time it is needed, so starting a server is no slower.
 */
export function startQuickAlerts(after: (run: () => Promise<void>) => void,
  run: (pool: Pool, look: boolean) => Promise<Done> = async (pool, look) => { const alerts = await import("./quick-alerts"); return look ? alerts.runLook({ pool }) : alerts.runQuickPass({ pool }); }, now: () => number = Date.now) {
  let running = false, again = false, nextLook = 0, soon = false;
  const pass = async (pool: Pool, look: boolean) => {
    if (running) { again = true; return; }
    running = true;
    nextLook = now() + LOOK_EVERY_MS;
    try {
      let rounds = 0, more = false;
      do {
        again = false;
        const done = await run(pool, look && !rounds);
        more = done?.more ?? false;
        // Counts only: no names, titles or colleges.
        if (done) console.log("Alerts sent after a request", { ...done.counts, rounds: done.rounds, ms: done.ms, more });
      } while (again && ++rounds < 3);
      // Known to be left over: the next look goes straight to it.
      soon = more || again;
      if (soon) nextLook = now() + SOON_MS;
    } catch (error) {
      // The work is still queued. The next request that looks, or the nightly pass, sends it.
      console.error("Alerts after a request could not run", { code: (error as { code?: string })?.code ?? "unknown" });
    } finally {
      running = false;
    }
  };
  // Outside a request (a script, a build step) `after` refuses; then there is nothing to do.
  const later = (pool: Pool, look = false) => { try { after(() => pass(pool, look)); } catch { /* no request to follow */ } };
  setQueuedWork({ queued: pool => later(pool), used: pool => {
    if (now() < nextLook) return;
    nextLook = now() + LOOK_EVERY_MS;
    later(pool, !soon);
  } });
}
