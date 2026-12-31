import type { Pool } from "pg";
import { feedbackRounds } from "./course-feedback";
import { db } from "./db";
import { runRetention } from "./retention";
import { runScheduledEnds, runSuspensionLifts } from "./lifecycle";

/** `until` is when this pass wants its schedules finished (Date.now() milliseconds); Infinity for the always-on worker. */
type Handler = (pool: Pool, until: number) => Promise<number>;

/** A database scan covers every college in one statement. It may take longer than a page's 5 s limit (a big college on a small
 * database), and a scan stopped at 5 s would fail the same way every night, so it gets what is left of the pass, 5 to 20 s. */
const scan = (name: string): Handler => async (pool, until) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL statement_timeout = ${Math.round(Math.min(Math.max(until - Date.now(), 5_000), 20_000))}`);
    const { rows: [{ sent }] } = await client.query<{ sent: number | string }>(`SELECT public.${name}() AS sent`);
    await client.query("COMMIT");
    return Number(sent);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
};
const inOrder = (...handlers: Handler[]): Handler => async (pool, until) => {
  let sum = 0;
  for (const handler of handlers) sum += await handler(pool, until);
  return sum;
};
/** Repeats a bounded batch while it comes back full and there is time; the rest waits for the next run. */
const drained = (batch: (pool: Pool, until: number) => Promise<number>, size: number): Handler => async (pool, until) => {
  let sum = 0, n: number;
  do sum += n = await batch(pool, until); while (n >= size && Date.now() < until);
  return sum;
};

/** The next 7 days' bus trips of every college that has weekly services and left automatic trips on, by the function behind the
 * office's own button (db/999_…_070). Live trips only, so nothing is made while the server's live switch is off. One college at
 * a time in its own transaction: if one fails the others still get their trips, and the run is marked as failed. */
const weekTrips: Handler = async (pool, until) => {
  if (process.env.NEXUS_TRANSPORT_LIVE_ENABLED !== "true") return 0;
  const { rows } = await pool.query<{ college: string }>("SELECT c AS college FROM public.transport_automatic_colleges() c");
  let made = 0, failed = 0;
  for (const { college } of rows) {
    if (Date.now() >= until) { failed++; continue; }
    try { made += (await pool.query<{ made: number }>("SELECT public.transport_make_trips_nightly($1) AS made", [college])).rows[0]!.made; }
    catch (error) { failed++; console.error("Automatic bus trips failed for one college", { code: (error as { code?: string })?.code ?? "unknown" }); }
  }
  if (failed) throw new Error("transport_trips_incomplete");
  return made;
};

export const scheduleHandlers: Record<string, Handler> = {
  retention: async pool => Object.values(await runRetention(pool)).reduce((sum, count) => sum + count, 0),
  // ID-009: the same hourly run ends scheduled access and lifts suspensions whose end date has come.
  // A whole batch of leavers can share one end date, so batches of 100 repeat instead of waiting a day each.
  "scheduled-ends": inOrder(drained(runScheduledEnds, 100), runSuspensionLifts),
  // AD-013 (db/971): fee due reminders, status only, three days before and on the due date.
  "fee-due-reminders": scan("fee_due_reminder_scan"),
  // Attendance insights (db/930): shortage alerts to students on each fall below the minimum, and a daily mentor digest after
  // 17:00. On a host that only runs at night the digest goes out on the next pass instead of never (db/999_…_020).
  "attendance-shortage": inOrder(scan("attendance_shortage_scan"), scan("attendance_digest_catch_up")),
  // OP-003 / OP-004: the next person in a title's queue, and due soon, due today and overdue reminders.
  "library-reminders": scan("library_reminder_scan"),
  // Old bus positions, and driver documents that expire in 7 or 30 days (db/460, db/069): nothing else runs them on free hosting.
  "transport-upkeep": inOrder(drained(scan("transport_position_purge"), 5_000), scan("transport_driver_enqueue_reminders")),
  "transport-trips": weekTrips,
  // Course feedback (db/231): counts rounds that closed, tells students that one opened, and reminds those who have not answered.
  "course-feedback": feedbackRounds,
};

/** The schedules that tell people something in time. A page view may start these during the day (lib/quick-alerts.ts); the rest is tidying up by date,
 * which the night does. */
export const reminderSchedules = ["library-reminders", "fee-due-reminders", "attendance-shortage", "course-feedback"] as const;

/** AI-013: run each due recurring schedule once, longest waiting first. The claim moves next_run_at forward in the same
 * statement, so a second worker, a restart or a crash mid-run cannot repeat it inside the interval. Schedules are claimed one
 * at a time: when the pass stops early, the ones not started stay due and come first next time. A failed run retries after at
 * most five minutes. Writes counts only; the worker never writes audit_event. `only` leaves every other schedule as it is. */
export async function runSchedules(pool: Pool = db, handlers: Record<string, Handler> = scheduleHandlers, until = Infinity, only: readonly string[] | null = null) {
  const ran: Record<string, number | "failed"> = {};
  do {
    const { rows: [due] } = await pool.query<{ key: string }>(
      `UPDATE worker_schedule s SET next_run_at=clock_timestamp()+s.every,last_started_at=clock_timestamp()
       WHERE s.key=(SELECT key FROM worker_schedule WHERE next_run_at<=clock_timestamp() AND key<>ALL($1) AND ($2::text[] IS NULL OR key=ANY($2)) ORDER BY next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING s.key`, [Object.keys(ran), only]);
    if (!due) break;
    const { key } = due;
    try {
      const handler = handlers[key];
      if (!handler) throw new Error("unknown_schedule");
      const count = await handler(pool, until);
      await pool.query("UPDATE worker_schedule SET last_finished_at=clock_timestamp(),last_outcome='succeeded',last_count=$2 WHERE key=$1", [key, count]);
      ran[key] = count;
    } catch {
      await pool.query(`UPDATE worker_schedule SET last_finished_at=clock_timestamp(),last_outcome='failed',last_count=NULL,
        next_run_at=LEAST(next_run_at,clock_timestamp()+interval '5 minutes') WHERE key=$1`, [key]);
      ran[key] = "failed";
    }
  } while (Date.now() < until);
  return ran;
}
