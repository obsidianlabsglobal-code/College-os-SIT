import { createHash, timingSafeEqual } from "node:crypto";
import { createDatabasePool, routeDatabase, type NexusPool } from "./db";
import { runJobs } from "./automation";
import { runSchedules } from "./schedules";
import { deliverChannels } from "./channel-delivery";
import { fetchResearchFeeds } from "./research-feeds";
import { runWorkerPass, type PassResult, type WorkerStep } from "./worker-pass";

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

export async function handleCronWorker(request: Request, { env, runPass }: { env: Env; runPass: (budgetMs: number) => Promise<PassResult> }) {
  // No secret configured: the route is switched off and says nothing more.
  if (!env.CRON_SECRET || env.CRON_SECRET.length < CRON_SECRET_MIN_LENGTH) return new Response(null, { status: 404, headers });
  if (!cronAuthorized(request.headers.get("authorization"), env.CRON_SECRET)) {
    return new Response(null, { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } });
  }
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

/** The same four steps, in the same order, as one loop of scripts/worker.ts, with smaller batches for a short budget. */
export function hostedWorkerSteps(worker = "hosted-cron"): WorkerStep[] {
  return [
    { name: "schedules", run: () => runSchedules() },
    { name: "jobs", run: () => runJobs({ worker, limit: 10 }) },
    { name: "channels", run: () => deliverChannels({ limit: 10 }) },
    { name: "feeds", run: () => fetchResearchFeeds({ limit: 3 }) },
  ];
}

let workerPool: NexusPool | null = null;

/**
 * Runs the pass as the least-privilege nexus_worker role (WORKER_DATABASE_URL, checked against NEXUS_WORKER_TARGET when
 * remote) even though this web process's own pool is nexus_app: routeDatabase sends every query of the pass there.
 */
export async function hostedWorkerPass(budgetMs: number, env: Env = process.env): Promise<PassResult> {
  workerPool ??= createDatabasePool("worker", env, { max: 2 });
  const pool = workerPool;
  return routeDatabase(pool, () => runWorkerPass(hostedWorkerSteps(), { budgetMs }));
}

/** Tests only: close the cached worker pool. */
export async function closeHostedWorkerPool() {
  const pool = workerPool;
  workerPool = null;
  await pool?.end();
}
