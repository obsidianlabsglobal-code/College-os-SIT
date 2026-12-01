import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// AGHD-002: the office records each current teacher's approved weekly teaching-hour limit. Heads of department read it
// through workload planning (lib/department.ts adds it to each teacher's load); only the office writes it.

const unavailable = () => new WorkflowError("Teaching-hour limits are unavailable.");
const office = `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)`;

export type TeachingLimit = { account: string; name: string; weekly_hours: string | null; revision: number | null };

/** Current teachers with their recorded limit, for the office only. */
export async function teachingLimits(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<TeachingLimit>(`SELECT u.id AS account,u.name,l.weekly_hours::text,l.revision
    FROM membership m JOIN "user" u ON u.id=m.account_id
    LEFT JOIN teaching_hour_limit l ON (l.institution_id,l.account_id)=(m.institution_id,m.account_id)
    WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL AND ${office}
    ORDER BY u.name,u.id LIMIT 500`, [scope.institution, scope.account])).rows;
}

const input = z.object({ faculty: z.string().min(1).max(100), hours: z.number().min(1).max(40).multipleOf(0.5) }).strict();

export async function setTeachingLimit(scope: Scope, raw: unknown) {
  const { faculty, hours } = input.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!actor.rowCount) throw unavailable();
    const teacher = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
      [scope.institution, faculty]);
    if (!teacher.rowCount) throw new WorkflowError("Choose a current teacher.");
    const { rows: [row] } = await client.query<{ id: string; revision: number }>(`INSERT INTO teaching_hour_limit (institution_id,account_id,weekly_hours,set_by)
      VALUES ($1,$2,$3,$4) ON CONFLICT (institution_id,account_id) DO UPDATE
      SET weekly_hours=excluded.weekly_hours,set_by=excluded.set_by,set_at=clock_timestamp(),revision=teaching_hour_limit.revision+1
      RETURNING id,revision`, [scope.institution, faculty, hours, scope.account]);
    await audit(client, scope, row.id, "teaching_limit.set", row.revision, faculty);
    return row.id;
  });
}
