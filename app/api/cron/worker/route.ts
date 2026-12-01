import { handleCronWorker, hostedWorkerPass } from "../../../../lib/cron-worker";

// AI-013: one bounded worker pass for free hosting (docs/DEPLOY_FREE.md). Off (404) until CRON_SECRET is set.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const handle = (request: Request) => handleCronWorker(request, { env: process.env, runPass: hostedWorkerPass });

// Vercel Cron calls GET; the GitHub Actions schedule calls POST. Both carry the same bearer secret.
export const GET = handle;
export const POST = handle;
