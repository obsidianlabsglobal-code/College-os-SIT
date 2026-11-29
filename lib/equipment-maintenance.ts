import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// DH-019: equipment maintenance schedule. The office schedules one open service per item and records its outcome;
// the office and department heads read the schedule. No borrower names appear here.
const unavailable = () => new WorkflowError("This action is unavailable.");

export type Maintenance = { id: string; name: string; location: string; service_id: string | null; task: string | null; due_on: string | null;
  overdue: boolean; last_outcome: "serviced" | "needs_repair" | "retired" | null; last_done_on: string | null };

export async function maintenanceSchedule(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "hod") return [];
  return (await db.query<Maintenance>(`SELECT r.id,r.name,r.location,o.id AS service_id,o.task,to_char(o.due_on,'YYYY-MM-DD') AS due_on,
      coalesce(o.due_on < (clock_timestamp() AT TIME ZONE i.timezone)::date,false) AS overdue,
      l.outcome AS last_outcome,to_char((l.completed_at AT TIME ZONE i.timezone)::date,'YYYY-MM-DD') AS last_done_on
    FROM campus_resource r JOIN institution i ON i.id=r.institution_id
    LEFT JOIN equipment_maintenance o ON (o.institution_id,o.resource_id)=(r.institution_id,r.id) AND o.completed_at IS NULL
    LEFT JOIN LATERAL (SELECT x.outcome,x.completed_at FROM equipment_maintenance x WHERE (x.institution_id,x.resource_id)=(r.institution_id,r.id)
      AND x.completed_at IS NOT NULL ORDER BY x.completed_at DESC LIMIT 1) l ON true
    WHERE r.institution_id=$1 AND r.kind='equipment'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY o.due_on NULLS LAST,r.name LIMIT 300`, [scope.institution, scope.account, scope.role])).rows;
}

async function office(client: PoolClient, scope: Scope) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account]);
  if (scope.role !== "admin" || !rowCount) throw unavailable();
}

const scheduleInput = z.object({ item: z.uuid(), task: z.string().trim().min(1).max(200), due: z.iso.date() });
export function scheduleMaintenance(scope: Scope, raw: unknown) {
  const input = scheduleInput.parse(raw);
  return transaction(async client => {
    await office(client, scope);
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO equipment_maintenance (institution_id,resource_id,task,due_on,scheduled_by)
        SELECT r.institution_id,r.id,$3,$4,$5 FROM campus_resource r JOIN institution i ON i.id=r.institution_id
        WHERE r.institution_id=$1 AND r.id=$2 AND r.kind='equipment' AND $4::date >= (clock_timestamp() AT TIME ZONE i.timezone)::date
        RETURNING id`, [scope.institution, input.item, input.task, input.due, scope.account]);
      if (!row) throw new WorkflowError("Choose equipment of this college and a date from today onward.");
      await audit(client, scope, row.id, "maintenance.scheduled");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This equipment already has a service scheduled.");
      throw error;
    }
  });
}

const completeInput = z.object({ service: z.uuid(), outcome: z.enum(["serviced", "needs_repair", "retired"]), note: z.string().trim().max(500).optional() });
export function completeMaintenance(scope: Scope, raw: unknown) {
  const input = completeInput.parse(raw);
  return transaction(async client => {
    await office(client, scope);
    const { rowCount } = await client.query(`UPDATE equipment_maintenance SET completed_at=clock_timestamp(),completed_by=$3,outcome=$4,note=$5
      WHERE institution_id=$1 AND id=$2 AND completed_at IS NULL`, [scope.institution, input.service, scope.account, input.outcome, input.note || null]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, input.service, `maintenance.${input.outcome}`);
  });
}
