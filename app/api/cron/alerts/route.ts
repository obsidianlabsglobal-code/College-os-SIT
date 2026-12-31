import { handleCronLook } from "../../../../lib/cron-worker";
import { runLook } from "../../../../lib/quick-alerts";

// Alerts that fall due while nobody uses the app: called every hour of the day by the schedule in vercel.json, with the same secret as
// the night run (docs/DEPLOY_FREE.md). Off (404) until CRON_SECRET is set.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export const GET = (request: Request) => handleCronLook(request, { env: process.env, look: () => runLook() });
