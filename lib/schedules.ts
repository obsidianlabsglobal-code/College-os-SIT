import type { Pool } from "pg";
import { db } from "./db";
import { runRetention } from "./retention";
import { runScheduledEnds, runSuspensionLifts } from "./lifecycle";

type Handler = (pool: Pool) => Promise<number>;
export const scheduleHandlers: Record<string, Handler> = {
  retention: async pool => Object.values(await runRetention(pool)).reduce((sum, count) => sum + count, 0),
  // ID-009: the same hourly run ends scheduled access and lifts suspensions whose end date has come.
  "scheduled-ends": async pool => await runScheduledEnds(pool) + await runSuspensionLifts(pool),
  // Attendance insights (db/930): shortage alerts to students on each fall below the minimum, and a daily mentor digest.
  // AD-013 (db/971): fee due reminders, status only, three days before and on the due date.
  "fee-due-reminders": async pool => (await pool.query<{ sent: number }>("SELECT public.fee_due_reminder_scan() AS sent")).rows[0].sent,
  "attendance-shortage": async pool => (await pool.query<{ sent: number }>("SELECT public.attendance_shortage_scan() AS sent")).rows[0].sent,
};

/** AI-013: run each due recurring schedule once. The claim moves next_run_at forward in the same statement, so a
 * second worker, a restart or a crash mid-run cannot repeat it inside the interval. A failed run retries after
 * at most five minutes. Writes counts only; the worker never writes audit_event. */
export async function runSchedules(pool: Pool = db, handlers: Record<string, Handler> = scheduleHandlers) {
  const { rows } = await pool.query<{ key: string }>(
    `UPDATE worker_schedule s SET next_run_at=clock_timestamp()+s.every,last_started_at=clock_timestamp()
     WHERE s.key IN (SELECT key FROM worker_schedule WHERE next_run_at<=clock_timestamp() ORDER BY next_run_at FOR UPDATE SKIP LOCKED)
     RETURNING s.key`);
  const ran: Record<string, number | "failed"> = {};
  for (const { key } of rows) {
    try {
      const handler = handlers[key];
      if (!handler) throw new Error("unknown_schedule");
      const count = await handler(pool);
      await pool.query("UPDATE worker_schedule SET last_finished_at=clock_timestamp(),last_outcome='succeeded',last_count=$2 WHERE key=$1", [key, count]);
      ran[key] = count;
    } catch {
      await pool.query(`UPDATE worker_schedule SET last_finished_at=clock_timestamp(),last_outcome='failed',last_count=NULL,
        next_run_at=LEAST(next_run_at,clock_timestamp()+interval '5 minutes') WHERE key=$1`, [key]);
      ran[key] = "failed";
    }
  }
  return ran;
}
