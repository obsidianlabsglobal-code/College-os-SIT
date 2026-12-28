import type { Pool } from "pg";
import { z } from "zod";
import { comingClasses } from "./allocation";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// ID-009: scheduled end of access. The office schedules a date (audited as that admin); on that date (India time) the
// worker ends the person's memberships, rosters, mentoring and class mentor posts here, as an office offboard would, and records done_at.
// The worker role never writes the audit log.
const unavailable = stale;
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
      if (!n) throw new WorkflowError("Choose a future date. To end access today, use Someone has left the college.");
    }
    await audit(client, scope, scope.institution, `account.expiry_${x.operation === "cancel" ? "cancelled" : "scheduled"}`, undefined, x.account);
  });
}

export async function scheduledEnds(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ account_id: string; name: string; ends_on: string; reason: string; done: boolean; coming_classes: number }>(`SELECT e.account_id,${studentName("$1", "u.id", "u.name")} AS name,
      to_char(e.ends_on,'YYYY-MM-DD') AS ends_on,e.reason,e.done_at IS NOT NULL AS done,${comingClasses("e.institution_id", "e.account_id")} AS coming_classes
    FROM account_expiry e JOIN "user" u ON u.id=e.account_id
    WHERE e.institution_id=$1 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)
      AND (e.done_at IS NULL OR e.done_at > now() - interval '30 days')
    ORDER BY e.done_at IS NOT NULL,e.ends_on,name LIMIT 100`, [scope.institution, scope.account])).rows;
}

/** Worker: end access whose date has come. Each person is ended in its own transaction. */
export async function runScheduledEnds(pool: Pool = db) {
  const { rows } = await pool.query<{ institution_id: string; account_id: string }>(
    `SELECT institution_id,account_id FROM account_expiry WHERE done_at IS NULL AND ends_on <= ${today} ORDER BY ends_on LIMIT 100`);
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
        await client.query("UPDATE section_mentor SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", args);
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

// ---- ID-009: temporary suspension ----
// The office suspends a member's access in its own institution with a reason and an optional end date, and reinstates
// it. Memberships, rosters, grants and records are kept; lib/scope.ts withholds the institution's workspaces while the
// suspension stands, so the person's existing sessions stop working there at once. Audited as the admin. The worker
// lifts a suspension whose end date has come (India time) and records lifted_at only.
const suspendInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("suspend"), account: z.string().min(1).max(100), reason: z.string().trim().min(1, "Give a reason.").max(300),
    until: z.union([z.literal(""), z.iso.date()]).optional() }),
  z.object({ operation: z.literal("reinstate"), account: z.string().min(1).max(100) }),
]);

export async function changeSuspension(scope: Scope, raw: unknown) {
  const x = suspendInput.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  if (x.account === scope.account) throw new WorkflowError("You cannot suspend or reinstate your own access.");
  return transaction(async client => {
    // The acting admin must hold a current, unsuspended admin post here.
    const { rowCount } = await client.query(`SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_suspension s WHERE s.institution_id=m.institution_id AND s.account_id=m.account_id AND s.lifted_at IS NULL) FOR SHARE`,
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    if (x.operation === "reinstate") {
      const { rowCount: n } = await client.query(`UPDATE account_suspension SET lifted_at=clock_timestamp(),lifted_by=$3
        WHERE institution_id=$1 AND account_id=$2 AND lifted_at IS NULL`, [scope.institution, x.account, scope.account]);
      if (!n) throw new WorkflowError("This person's access is not suspended.");
      await audit(client, scope, scope.institution, "account.reinstated", undefined, x.account);
      return;
    }
    const { rows: [who] } = await client.query<{ admin: boolean }>(`SELECT bool_or(role='admin') AS admin FROM membership
      WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL HAVING count(*) > 0`, [scope.institution, x.account]);
    if (!who) throw new WorkflowError("This person holds no current post here.");
    if (who.admin) {
      // Never leave the institution without an administrator who can act.
      const { rows: [{ others }] } = await client.query<{ others: number }>(`SELECT count(DISTINCT m.account_id)::int AS others FROM membership m
        WHERE m.institution_id=$1 AND m.role='admin' AND m.ended_at IS NULL AND m.account_id<>$2
          AND NOT EXISTS (SELECT 1 FROM account_suspension s WHERE s.institution_id=m.institution_id AND s.account_id=m.account_id AND s.lifted_at IS NULL)`,
        [scope.institution, x.account]);
      if (others < 1) throw new WorkflowError("This is the last active administrator. Add another administrator first.");
    }
    const until = x.until || null;
    if (until) {
      const { rows: [{ future }] } = await client.query<{ future: boolean }>(`SELECT $1::date > ${today} AS future`, [until]);
      if (!future) throw new WorkflowError("Choose an end date after today, or leave it empty to suspend until you reinstate.");
    }
    const { rowCount: n } = await client.query(`INSERT INTO account_suspension (institution_id,account_id,reason,until,suspended_by)
      VALUES ($1,$2,$3,$4::date,$5) ON CONFLICT (institution_id,account_id) WHERE lifted_at IS NULL DO NOTHING`,
      [scope.institution, x.account, x.reason, until, scope.account]);
    if (!n) throw new WorkflowError("This person's access is already suspended.");
    await audit(client, scope, scope.institution, "account.suspended", undefined, x.account);
  });
}

export type Suspension = { account_id: string; name: string; reason: string; until: string | null; suspended_at: Date; lifted_at: Date | null; by: string };

/** Office: current suspensions, and those lifted in the last 30 days. */
export async function suspensions(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<Suspension>(`SELECT s.account_id,${studentName("$1", "u.id", "u.name")} AS name,s.reason,to_char(s.until,'YYYY-MM-DD') AS until,s.suspended_at,s.lifted_at,b.name AS by
    FROM account_suspension s JOIN "user" u ON u.id=s.account_id JOIN "user" b ON b.id=s.suspended_by
    WHERE s.institution_id=$1 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)
      AND (s.lifted_at IS NULL OR s.lifted_at > now() - interval '30 days')
    ORDER BY s.lifted_at IS NOT NULL,s.suspended_at DESC LIMIT 100`, [scope.institution, scope.account])).rows;
}

/** Worker: lift suspensions whose end date has come. Records lifted_at only (lifted_by stays empty: the worker lifted it). */
export async function runSuspensionLifts(pool: Pool = db) {
  return (await pool.query(`UPDATE account_suspension SET lifted_at=clock_timestamp()
    WHERE lifted_at IS NULL AND until IS NOT NULL AND until <= ${today}`)).rowCount ?? 0;
}

/** The signed-in person's own current suspensions, so an empty home page can say why a college is missing. */
export async function mySuspensions(accountId: string) {
  return (await db.query<{ institution: string; until: string | null }>(`SELECT i.name AS institution,to_char(s.until,'YYYY-MM-DD') AS until
    FROM account_suspension s JOIN institution i ON i.id=s.institution_id WHERE s.account_id=$1 AND s.lifted_at IS NULL ORDER BY i.name`, [accountId])).rows;
}
