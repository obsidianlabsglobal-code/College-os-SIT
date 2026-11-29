import type { Pool } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// ID-009: scheduled end of access. The office schedules a date; on that date (India time) the worker ends the person's
// memberships, rosters and mentoring here, as an office offboard would, and audits it as the admin who scheduled it.
const unavailable = () => new WorkflowError("This action is unavailable.");
const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("schedule"), account: z.string().min(1).max(100), endsOn: z.iso.date(), reason: z.string().trim().min(1).max(300) }),
  z.object({ operation: z.literal("cancel"), account: z.string().min(1).max(100) }),
]);

export async function scheduleAccess(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "admin" || x.account === scope.account) throw unavailable();
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    if (x.operation === "cancel") {
      const { rowCount: n } = await client.query("DELETE FROM account_expiry WHERE institution_id=$1 AND account_id=$2 AND done_at IS NULL", [scope.institution, x.account]);
      if (!n) throw unavailable();
    } else {
      const { rows: [who] } = await client.query<{ admin: boolean }>(`SELECT bool_or(role='admin') AS admin FROM membership
        WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL HAVING count(*) > 0`, [scope.institution, x.account]);
      if (!who) throw new WorkflowError("This person holds no current post here.");
      if (who.admin) throw new WorkflowError("End this person's administrator post through the platform operator first.");
      const { rowCount: n } = await client.query(`INSERT INTO account_expiry (institution_id,account_id,ends_on,reason,set_by)
        SELECT $1,$2,$3::date,$4,$5 WHERE $3::date > ${today}
        ON CONFLICT (institution_id,account_id) DO UPDATE SET ends_on=EXCLUDED.ends_on,reason=EXCLUDED.reason,set_by=EXCLUDED.set_by,set_at=clock_timestamp()
          WHERE account_expiry.done_at IS NULL`, [scope.institution, x.account, x.endsOn, x.reason, scope.account]);
      if (!n) throw new WorkflowError("Choose a future date. For today, use Offboard a person.");
    }
    await audit(client, scope, scope.institution, `account.expiry_${x.operation === "cancel" ? "cancelled" : "scheduled"}`, undefined, x.account);
  });
}

export async function scheduledEnds(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ account_id: string; name: string; ends_on: string; reason: string; done: boolean }>(`SELECT e.account_id,u.name,
      to_char(e.ends_on,'YYYY-MM-DD') AS ends_on,e.reason,e.done_at IS NOT NULL AS done
    FROM account_expiry e JOIN "user" u ON u.id=e.account_id
    WHERE e.institution_id=$1 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)
      AND (e.done_at IS NULL OR e.done_at > now() - interval '30 days')
    ORDER BY e.done_at IS NOT NULL,e.ends_on,u.name LIMIT 100`, [scope.institution, scope.account])).rows;
}

/** Worker: end access whose date has come. Each person is ended in its own transaction. */
export async function runScheduledEnds(pool: Pool = db) {
  const { rows } = await pool.query<{ institution_id: string; account_id: string; set_by: string }>(
    `SELECT institution_id,account_id,set_by FROM account_expiry WHERE done_at IS NULL AND ends_on <= ${today} ORDER BY ends_on LIMIT 100`);
  let ended = 0;
  for (const row of rows) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rowCount } = await client.query("UPDATE account_expiry SET done_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND done_at IS NULL",
        [row.institution_id, row.account_id]);
      if (rowCount) {
        const args = [row.institution_id, row.account_id];
        // Admin posts are never ended by schedule (checked again in case one was granted after scheduling).
        await client.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL AND role<>'admin'", args);
        await client.query("UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", args);
        await client.query("UPDATE mentor_assignment SET ended_at=clock_timestamp() WHERE institution_id=$1 AND (mentor_id=$2 OR student_id=$2) AND ended_at IS NULL", args);
        await audit(client, { institution: row.institution_id, account: row.set_by, role: "admin" }, row.institution_id, "account.offboarded_on_schedule", undefined, row.account_id);
        ended++;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  return ended;
}
