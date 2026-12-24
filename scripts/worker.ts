import "./environment";
import { hostname } from "node:os";
import { Client } from "pg";

// Durable worker. Runs as the least-privilege nexus_worker role (WORKER_DATABASE_URL). Work survives browser closure,
// deploys and crashes: leases expire and are re-claimed. Wakes on pg_notify('nexus_jobs') when a session connection is
// available, and otherwise polls with adaptive back-off (1 s after work, doubling to 30 s when idle).
// Free hosting runs the same steps, in the same order, as one bounded pass: hostedWorkerSteps in lib/cron-worker.ts.
// Keep the two lists in step.
process.env.NEXUS_DB_ROLE ??= "worker";
const { databaseConnection } = await import("../lib/database-target");
const { runJobs } = await import("../lib/automation");
const { db } = await import("../lib/db");
const { runSchedules } = await import("../lib/schedules");
const { deliverChannels } = await import("../lib/channel-delivery");
const { deliverPush, reminderKinds } = await import("../lib/push");
const { fetchResearchFeeds } = await import("../lib/research-feeds");

const worker = `${hostname()}:${process.pid}`;
const [minMs, maxMs] = [Number(process.env.NEXUS_WORKER_MIN_MS ?? 1000), Number(process.env.NEXUS_WORKER_MAX_MS ?? 30000)];
let running = true, wake: () => void = () => undefined, delay = minMs;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { running = false; wake(); });

let listener: Client | null = null;
if (process.env.NEXUS_WORKER_LISTEN !== "false" && !process.argv.includes("--once")) {
  // Transaction-mode poolers do not support LISTEN; the worker then relies on polling alone.
  listener = new Client({ connectionString: databaseConnection(process.env.NEXUS_DB_ROLE === "worker" ? "worker" : "runtime") });
  try {
    await listener.connect();
    await listener.query("LISTEN nexus_jobs");
    listener.on("notification", () => { delay = minMs; wake(); });
    listener.on("error", () => { listener = null; });
  } catch {
    listener = null;
    console.warn("LISTEN unavailable; polling only.");
  }
}

while (running) {
  // AI-013: recurring work (ID-010 retention, scheduled access ends) is claimed from worker_schedule, so it runs once per
  // interval across all workers and restarts.
  await runSchedules().then(ran => Object.keys(ran).length && console.log(new Date().toISOString(), "schedules", ran))
    .catch(error => console.error("Schedules failed", { code: error.code ?? "unknown" }));
  const summary = await runJobs({ worker }).catch(error => { console.error("Worker poll failed", { code: error.code ?? "unknown" }); return null; });
  // AD-023, OP-011: staff email and safety text pages queued by the notification trigger. Sends run with no transaction open.
  const channels = await deliverChannels().catch(error => { console.error("Channel delivery failed", { code: error.code ?? "unknown" }); return null; });
  // OP-011, TR-018/019/021/022: free Web Push wake-ups for bus and safety alerts, queued in push_message by the alert's own
  // transaction (or the safety page trigger) and sent here with no transaction open, retried with backoff. Fee, library and
  // loan reminders written at night wait for the morning.
  const phones = await deliverPush({ holdAtNight: reminderKinds }).catch(error => { console.error("Phone alert delivery failed", { code: error.code ?? "unknown" }); return null; });
  // FC-021: outside opportunity feeds, only when the environment switches them on (otherwise this makes no query at all).
  // Each due feed is read with no transaction open; new items wait as suggestions for the department head.
  const feeds = await fetchResearchFeeds().catch(error => { console.error("Opportunity feeds failed", { code: error.code ?? "unknown" }); return null; });
  const busy = (summary !== null && Object.values(summary).some(Boolean)) || (channels !== null && Object.values(channels).some(Boolean))
    || (phones !== null && Object.values(phones).some(Boolean))
    || (feeds !== null && Object.values(feeds).some(Boolean));
  if (busy) console.log(new Date().toISOString(), summary, channels && { channels }, phones && { phones }, feeds && { feeds });
  if (process.argv.includes("--once")) break;
  delay = busy ? minMs : Math.min(delay * 2, maxMs);
  await new Promise<void>(resolve => { const timer = setTimeout(resolve, delay); wake = () => { clearTimeout(timer); resolve(); }; });
}
await listener?.end().catch(() => undefined);
await db.end();
