import { z } from "zod";
import { db } from "./db";
import { actionLabel } from "./labels";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// OP-016: one history reader for operational records, over audit metadata (who did what, when; never the record's content).
// Each kind declares who may read a record's history and which audit entities and actions belong to it. Students see their own
// steps by name and other people's steps without names, as on repair reports.
export type HistoryKind = "booking" | "equipment_request" | "equipment" | "loan" | "service_request";
export type HistoryStep = { action: string; label: string; actor: string | null; at: Date };

const member = "EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)";
const kinds: Record<HistoryKind, { table: string; where?: string; access: string; entities: string; actions: string[] }> = {
  booking: { table: "facility_booking", access: "(rec.requester_id=$2 OR (rec.supervisor_id=$2 AND $3='faculty') OR $3='admin')",
    entities: "ARRAY[rec.id]", actions: ["booking.%"] },
  equipment_request: { table: "equipment_request", access: "(rec.requester_id=$2 OR (rec.supervisor_id=$2 AND $3='faculty') OR $3='admin')",
    entities: "ARRAY[rec.id,rec.loan_id]", actions: ["equipment_request.%", "loan.%"] },
  equipment: { table: "campus_resource", where: "rec.kind='equipment'", access: "$3 IN ('admin','principal')",
    entities: `ARRAY[rec.id] || ARRAY(SELECT l.id FROM custody_loan l WHERE (l.institution_id,l.resource_id)=(rec.institution_id,rec.id))
      || ARRAY(SELECT q.id FROM equipment_request q WHERE (q.institution_id,q.resource_id)=(rec.institution_id,rec.id))
      || ARRAY(SELECT x.id FROM equipment_maintenance x WHERE (x.institution_id,x.resource_id)=(rec.institution_id,rec.id))`,
    actions: ["equipment.%", "loan.%", "equipment_request.%", "maintenance.%"] },
  loan: { table: "custody_loan", access: "(rec.borrower_id=$2 OR $3='admin')", entities: "ARRAY[rec.id]", actions: ["loan.%", "library.hold_fulfilled"] },
  service_request: { table: "service_request", access: "(rec.student_id=$2 OR $3='admin')", entities: "ARRAY[rec.id]", actions: ["service_request.%"] },
};

const labels: Record<string, string> = {
  "booking.requested": "Requested", "booking.endorsed": "Endorsed by the supervising teacher", "booking.declined_by_supervisor": "Declined by the supervising teacher",
  "booking.approved": "Approved", "booking.declined": "Declined", "booking.cancelled": "Cancelled", "booking.room_assigned": "Room assigned by the office",
  "equipment_request.requested": "Requested", "equipment_request.endorsed": "Endorsed by the supervising teacher",
  "equipment_request.declined_by_supervisor": "Declined by the supervising teacher", "equipment_request.approved": "Approved", "equipment_request.declined": "Declined",
  "equipment_request.approval_withdrawn": "Approval withdrawn by the office",
  "equipment_request.issued": "Handed over", "equipment_request.cancelled": "Cancelled", "equipment_request.returned_good": "Returned in good condition",
  "equipment_request.returned_damaged": "Returned damaged", "equipment_request.returned_lost": "Reported lost",
  "loan.issued_equipment": "Lent", "loan.issued_book": "Lent", "loan.returned_good": "Returned in good condition", "loan.returned_damaged": "Returned damaged",
  "loan.returned_lost": "Reported lost", "loan.renewed": "Renewed", "library.hold_fulfilled": "Hold fulfilled",
  "equipment.moved": "Moved", "equipment.under_repair": "Sent for repair", "equipment.in_service": "Returned to service", "equipment.retired": "Retired",
  "equipment.disposal_proposed": "Disposal proposed", "equipment.disposal_approved": "Disposal approved", "equipment.disposal_declined": "Disposal declined",
  "maintenance.scheduled": "Service scheduled", "maintenance.serviced": "Serviced", "maintenance.needs_repair": "Service found a fault", "maintenance.retired": "Retired at a service",
  "service_request.submitted": "Submitted", "service_request.assigned": "Owner assigned", "service_request.in_progress": "Review started",
  "service_request.resolved": "Resolved", "service_request.declined": "Declined", "service_request.withdrawn": "Taken back by the student", "service_request.rerouted": "Sent to another desk", "service_request.certificate_revoked": "Certificate withdrawn",
};
/** A plain name for a recorded step. */
export const stepLabel = (action: string) => labels[action] ?? actionLabel(action);

/** The history of each listed record the viewer may read now, oldest step first. Records they may not read are absent. */
export async function recordHistories(scope: Scope, kind: HistoryKind, ids: string[]) {
  const spec = kinds[kind];
  const wanted = ids.filter(id => z.uuid().safeParse(id).success).slice(0, 200);
  const out = new Map<string, HistoryStep[]>();
  if (!spec || !wanted.length) return out;
  const actionFilter = spec.actions.map((_, n) => "e.action LIKE $" + (n + 5)).join(" OR ");
  const { rows } = await db.query<{ record: string; action: string; actor: string | null; at: Date }>(`SELECT rec.id AS record,e.action,e.occurred_at AS at,
      CASE WHEN $3<>'student' OR e.actor_id=$2 THEN ${studentName("$1", "u.id", "u.name")} END AS actor
    FROM ${spec.table} rec
    JOIN audit_event e ON e.institution_id=rec.institution_id AND e.entity_id=ANY(${spec.entities}) AND (${actionFilter})
    JOIN "user" u ON u.id=e.actor_id
    WHERE rec.institution_id=$1 AND rec.id=ANY($4::uuid[]) ${spec.where ? `AND ${spec.where}` : ""} AND ${spec.access} AND ${member}
    ORDER BY rec.id,e.occurred_at,e.id`, [scope.institution, scope.account, scope.role, wanted, ...spec.actions]);
  for (const row of rows) {
    const steps = out.get(row.record) ?? [];
    steps.push({ action: row.action, label: stepLabel(row.action), actor: row.actor, at: row.at });
    out.set(row.record, steps);
  }
  return out;
}

/** One record's history, or null when the viewer may not read it. */
export async function recordHistory(scope: Scope, kind: HistoryKind, id: string) {
  return (await recordHistories(scope, kind, [id])).get(id) ?? null;
}
