import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { quickJob, runJobs } from "./automation";
import { deliverChannels, quickMail } from "./channel-delivery";
import { hostedWorkerPool } from "./cron-worker";
import { db, routeDatabase } from "./db";
import { deliverPush, neverHostedKinds, nightHeldKinds, quickPush } from "./push";
import { quickSince } from "./quick-alerts-sql";
import { reminderSchedules, runSchedules } from "./schedules";
import { drainBatches, runWorkerPass, type WorkerStep } from "./worker-pass";

// Alerts within seconds on free hosting. The host runs the worker once a night (lib/cron-worker.ts), so the web request that queued work
// also starts one small worker pass, after its own answer has been sent (Next.js `after`). It needs no new service, secret or setting:
// the pass uses the worker login the host already has, and does nothing where there is none.
//
//  - The request pays nothing: lib/queued-work.ts hears from the database that a job was added; the pass starts when the answer is out.
//  - One pass at a time for the whole server, claimed in quick_alert_pass with the web app's own connection. Only the pass that got the
//    claim opens a worker connection, so a burst of requests costs one short statement each and no pile-up.
//  - Recent work only (lib/quick-alerts-sql.ts). Older work, and whatever does not fit in the time, stays queued for the nightly pass.
//  - Jobs, phone alerts and emails keep their own leases, retries and "never twice" rules, so a crash anywhere loses nothing.

type Env = Readonly<Record<string, string | undefined>>;
/** How long one pass may start new work. */
export const QUICK_BUDGET_MS = 5_000;
/** The claim outlives the budget by the longest single wait inside a pass, a phone service that does not answer. */
const LEASE_SECONDS = 20;

/** The work of a pass, in order. Tests replace the phone step's transport, nothing else. */
export function quickSteps(push: Pick<NonNullable<Parameters<typeof deliverPush>[0]>, "env" | "fetch"> = {}): WorkerStep[] {
  const due = async (sql: string) => Boolean((await db.query(sql)).rowCount);
  const reached = (r: Awaited<ReturnType<typeof deliverPush>>) => r.sent + r.retried + r.failed + r.no_phone + r.skipped;
  return [
    { name: "jobs", share: 0.7, run: until => drainBatches(until, 10, () => runJobs({ worker: "after-request", limit: 10, quick: true, until })) },
    { name: "phones", share: 0.9, run: async until => await due(`SELECT 1 FROM push_message p WHERE ${quickPush} LIMIT 1`)
      ? drainBatches(until, 45, () => deliverPush({ ...push, quick: true, limit: 45, parallel: 15, until, holdAtNight: nightHeldKinds, leave: neverHostedKinds }), reached) : {} },
    { name: "email", run: async until => await due(`SELECT 1 FROM channel_delivery d WHERE ${quickMail} LIMIT 1`)
      ? drainBatches(until, 5, () => deliverChannels({ quick: true, limit: 5 })) : {} },
  ];
}

export type QuickPass = { rounds: number; ms: number; more: boolean; counts: Record<string, number> };

/** Takes the claim if there is recent work and nobody else holds it, works for a few seconds, and gives the claim back. Null: nothing done here.
 * `pool` is the web app's own; only the claim goes through it. */
export async function runQuickPass({ pool = db, env = process.env, budgetMs = QUICK_BUDGET_MS, steps = quickSteps() }:
  { pool?: Pool; env?: Env; budgetMs?: number; steps?: WorkerStep[] } = {}): Promise<QuickPass | null> {
  if (!env.WORKER_DATABASE_URL) return null;
  const started = Date.now(), token = randomUUID(), workers = hostedWorkerPool(env);
  const due = `(EXISTS (SELECT 1 FROM job j WHERE ${quickJob}) OR EXISTS (SELECT 1 FROM push_message p WHERE ${quickPush}))`;
  const free = "(q.lease_until IS NULL OR q.lease_until<clock_timestamp())";
  // `asked` goes up even when another pass holds the claim. That pass sees the new number when it wants to stop, and looks once more.
  // Both statements write the same row, so one waits for the other and no request falls between the two.
  const { rows: [claim] } = await pool.query<{ asked: string; mine: boolean }>(`UPDATE quick_alert_pass q SET asked=q.asked+1,
      since=CASE WHEN ${free} THEN ${quickSince("q")} ELSE q.since END,lease_token=CASE WHEN ${free} THEN $1::uuid ELSE q.lease_token END,
      lease_until=CASE WHEN ${free} THEN clock_timestamp()+make_interval(secs=>$2) ELSE q.lease_until END
    WHERE q.enabled AND ${due} RETURNING q.asked::text,coalesce(q.lease_token=$1::uuid,false) AS mine`, [token, LEASE_SECONDS]);
  if (!claim?.mine) return null;

  const counts: Record<string, number> = {};
  for (let round = 1, asked = claim.asked; ; round++) {
    const left = started + budgetMs - Date.now();
    const pass = await routeDatabase(workers, () => runWorkerPass(steps, { budgetMs: left, minStepMs: 1 }));
    for (const step of Object.values(pass.steps)) if (step.status === "done")
      for (const [key, n] of Object.entries(step.result as Record<string, number>)) if (key !== "batches" && n) counts[key] = (counts[key] ?? 0) + n;
    // A step that failed or did not end in time is not repeated at once: its work waits for its lease, a later request or the night.
    const again = !pass.complete || Boolean(counts.retried);
    const last = !pass.complete || round >= 5 || Date.now() > started + budgetMs - 500;
    const { rows: [row] } = await pool.query<{ asked: string; done: boolean; due: boolean }>(`WITH work AS MATERIALIZED (SELECT ${due} AS due)
      UPDATE quick_alert_pass q SET last_run_at=CASE WHEN $4 THEN clock_timestamp() ELSE q.last_run_at END,lease_token=CASE WHEN (q.asked=$2 AND NOT work.due) OR $3 THEN NULL ELSE q.lease_token END,
        lease_until=CASE WHEN (q.asked=$2 AND NOT work.due) OR $3 THEN NULL ELSE q.lease_until END
      FROM work WHERE q.lease_token=$1 RETURNING q.asked::text,q.lease_token IS NULL AS done,work.due`, [token, asked, last, pass.complete]);
    if (!row || row.done) return { rounds: round, ms: Date.now() - started, more: again || Boolean(row?.due) || Boolean(row && row.asked !== asked), counts };
    asked = row.asked;
  }
}

/** Shorter than the time between two looks of one server (LOOK_EVERY_MS), so a server that is alone never waits twice. */
const LOOK_GAP_SECONDS = 240;

/**
 * Somebody opened a page: send what fell due since the last look, without waiting for a change or for the night. Many servers can ask; one of
 * them gets the turn, by one short statement on the table's only row, which is all it costs the others. Reminder schedules that are due run
 * first, so what they write leaves in the same pass. They cover every college at once, so they wait for the night while one college has asked for that;
 * and after an update the first run is the night's (`reminders_from`), so a new version of the app tells nobody anything by itself.
 */
export async function runLook({ pool = db, env = process.env, steps }: { pool?: Pool; env?: Env; steps?: WorkerStep[] } = {}): Promise<QuickPass | null> {
  if (!env.WORKER_DATABASE_URL) return null;
  const { rows: [turn] } = await pool.query<{ reminders: string[] | null }>(`UPDATE quick_alert_pass q SET looked_at=clock_timestamp()
    WHERE q.enabled AND (q.looked_at IS NULL OR q.looked_at<clock_timestamp()-make_interval(secs=>$1))
    RETURNING (SELECT array_agg(s.key) FROM worker_schedule s WHERE s.key=ANY($2) AND s.next_run_at<=clock_timestamp() AND q.reminders_from<=clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM channel_setting c WHERE NOT c.quick_alerts)) AS reminders`, [LOOK_GAP_SECONDS, reminderSchedules]);
  if (!turn) return null;
  if (turn.reminders) await routeDatabase(hostedWorkerPool(env), () => runWorkerPass([{ name: "reminders", run: until => runSchedules(undefined, undefined, until, turn.reminders) }], { budgetMs: QUICK_BUDGET_MS }));
  return runQuickPass({ pool, env, steps });
}
