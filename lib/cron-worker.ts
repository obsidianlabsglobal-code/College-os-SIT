import { createHash, timingSafeEqual } from "node:crypto";
import { createDatabasePool, routeDatabase, type NexusPool } from "./db";
import { runJobs } from "./automation";
import { runSchedules } from "./schedules";
import { deliverChannels } from "./channel-delivery";
import { fetchResearchFeeds } from "./research-feeds";
import { deliverPush, neverHostedKinds, nightHeldKinds } from "./push";
import { drainBatches, runWorkerPass, type PassResult, type WorkerStep } from "./worker-pass";

// AI-013 (free hosting, docs/DEPLOY_FREE.md): /api/cron/worker runs ONE bounded worker pass for hosts with no
// always-on worker (Vercel Hobby). Callers: Vercel's daily cron and the GitHub Actions schedule in
// .github/workflows/worker-cron.yml. Both send `Authorization: Bearer <CRON_SECRET>`.

type Env = Readonly<Record<string, string | undefined>>;
export const CRON_SECRET_MIN_LENGTH = 32;
export const CRON_BUDGET_DEFAULT_MS = 40_000;
// The route declares maxDuration = 60 s; the budget stays well under it so the answer always gets out.
const [minBudget, maxBudget] = [5_000, 50_000];

/** Constant-time comparison of the Authorization header with `Bearer <secret>`. Hashing first makes lengths equal. */
export function cronAuthorized(header: string | null, secret: string | undefined): boolean {
  if (!secret || secret.length < CRON_SECRET_MIN_LENGTH || !header) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

export function cronBudgetMs(env: Env): number {
  const value = Number(env.NEXUS_CRON_BUDGET_MS);
  return Number.isInteger(value) && value > 0 ? Math.min(Math.max(value, minBudget), maxBudget) : CRON_BUDGET_DEFAULT_MS;
}

const headers = { "Cache-Control": "no-store" };

/** The answer to a caller who may not start background work, or null. No secret configured: the route is switched off and says nothing more. */
function refused(request: Request, env: Env) {
  if (!env.CRON_SECRET || env.CRON_SECRET.length < CRON_SECRET_MIN_LENGTH) return new Response(null, { status: 404, headers });
  return cronAuthorized(request.headers.get("authorization"), env.CRON_SECRET) ? null : new Response(null, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
}

/**
 * /api/cron/alerts (the hourly schedule of the day in vercel.json): the same short look for due work that opening a page starts
 * (runLook in lib/quick-alerts.ts), for hours when nobody opens one. It is not a night run: old work, clean-up and reports stay with that.
 */
export async function handleCronLook(request: Request, { env, look }: { env: Env; look: () => Promise<{ ms: number } | null> }) {
  const no = refused(request, env);
  if (no) return no;
  try {
    const pass = await look();
    return Response.json({ status: pass ? "done" : "nothing due" }, { headers });
  } catch (error) {
    console.error("Hosted look for due work failed", { code: (error as { code?: string })?.code ?? "unknown" });
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
}

export async function handleCronWorker(request: Request, { env, runPass }: { env: Env; runPass: (budgetMs: number) => Promise<PassResult> }) {
  const no = refused(request, env);
  if (no) return no;
  const budgetMs = cronBudgetMs(env);
  try {
    const pass = await runPass(budgetMs);
    // Counts and step states only: no records, no error messages, no connection details.
    return Response.json({ status: pass.complete ? "done" : "partial", ...pass }, { headers });
  } catch (error) {
    console.error("Hosted worker pass could not start", { code: (error as { code?: string })?.code ?? "unknown" });
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
}

/**
 * The same steps, in the same order, as one loop of scripts/worker.ts. This pass may be the only one of the day
 * (docs/operation-nexus-ascension/SCHEDULED_WORK.md), so each step repeats small batches while its queue is full and its share
 * of the time lasts. "channels" is every way out of the app: phones first, then staff email and safety texts. Notices and
 * reminders never wake a phone at night; the in-app copy is already there. Safety and transport-office alerts are left alone here:
 * sending those to phones hours late needs the college's approved response policy first (RELEASE_READINESS.md, decision 2).
 */
export function hostedWorkerSteps(worker = "hosted-cron"): WorkerStep[] {
  const reached = (r: Awaited<ReturnType<typeof deliverPush>>) => r.sent + r.retried + r.failed + r.no_phone + r.skipped;
  return [
    { name: "schedules", share: 0.4, run: until => runSchedules(undefined, undefined, until) },
    { name: "jobs", share: 0.6, run: until => drainBatches(until, 10, () => runJobs({ worker, limit: 10 })) },
    { name: "channels", share: 0.7, run: async until => {
      const half = Date.now() + (until - Date.now()) / 2;
      const [phones] = await Promise.allSettled([drainBatches(half, 20, () => deliverPush({ limit: 20, parallel: 10, holdAtNight: nightHeldKinds, leave: neverHostedKinds }), reached)]);
      const messages = await drainBatches(until, 10, () => deliverChannels({ limit: 10 }));
      if (phones.status === "rejected") throw phones.reason; // the step reports failed, after email and texts had their turn
      return { ...messages, phones: phones.value };
    } },
    { name: "feeds", run: until => drainBatches(until, 3, () => fetchResearchFeeds({ limit: 3 }), r => r.fetched + r.failed) },
  ];
}

let workerPool: NexusPool | null = null;

/**
 * Runs the pass as the least-privilege nexus_worker role (WORKER_DATABASE_URL, checked against NEXUS_WORKER_TARGET when
 * remote) even though this web process's own pool is nexus_app: routeDatabase sends every query of the pass there.
 */
export async function hostedWorkerPass(budgetMs: number, env: Env = process.env): Promise<PassResult> {
  return routeDatabase(hostedWorkerPool(env), () => runWorkerPass(hostedWorkerSteps(), { budgetMs }));
}

/** The one small pool this process uses as nexus_worker, shared by the nightly pass and the quick ones (lib/quick-alerts.ts). */
export const hostedWorkerPool = (env: Env = process.env): NexusPool => workerPool ??= createDatabasePool("worker", env, { max: 2 });

/** Tests only: close the cached worker pool. */
export async function closeHostedWorkerPool() {
  const pool = workerPool;
  workerPool = null;
  await pool?.end();
}
