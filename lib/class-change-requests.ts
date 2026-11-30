import { z } from "zod";
import { changeClass } from "./academic-day";
import { audit, WorkflowError } from "./assignments";
import { db, joinTransaction, transaction } from "./db";
import type { Scope } from "./scope";

// AGFT-007: a teacher asks the office to move one of their own upcoming published classes to another time on one day.
// Nothing changes until the office decides. Approval moves the class through the office's own schedule service
// (changeClass "move") inside the same transaction, so its clash, booking and revision checks apply and a refused move
// leaves the request waiting.

const unavailable = () => new WorkflowError("This class change request is unavailable.");
const wallTime = z.iso.datetime({ local: true, precision: -1 }).refine(value => !value.endsWith("Z"), "Use institutional local time.");
const requestInput = z.object({ session: z.uuid(), start: wallTime, end: wallTime, reason: z.string().trim().min(1, "Give a reason.").max(500) }).strict()
  .refine(v => v.start.slice(0, 10) === v.end.slice(0, 10) && v.end > v.start, "Choose a start and a later end on the same day.");
const decisionInput = z.object({ request: z.uuid(), decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(500).optional() }).strict();

export async function requestClassChange(scope: Scope, raw: unknown) {
  const input = requestInput.parse(raw);
  if (scope.role !== "faculty") throw unavailable();
  return transaction(async client => {
    const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!actor.rowCount) throw unavailable();
    const { rows: [session] } = await client.query<{ revision: number; future: boolean }>(`SELECT s.revision,
        ($4::timestamp AT TIME ZONE i.timezone) > clock_timestamp() AS future
      FROM class_session s JOIN institution i ON i.id=s.institution_id
      JOIN roster r ON (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      WHERE s.institution_id=$1 AND s.id=$3 AND s.faculty_id=$2 AND s.state='published' AND lower(s.slot)>clock_timestamp()
      FOR SHARE OF s,r`, [scope.institution, scope.account, input.session, input.start]);
    if (!session) throw new WorkflowError("Choose one of your own upcoming scheduled classes.");
    if (!session.future) throw new WorkflowError("Choose a future time.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO class_change_request
        (institution_id,session_id,session_revision,requested_by,starts_local,ends_local,reason) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [scope.institution, input.session, session.revision, scope.account, input.start, input.end, input.reason]);
      await audit(client, scope, row.id, "class_change.requested", session.revision);
      return row.id;
    } catch (error) {
      if ((error as { constraint?: string }).constraint === "class_change_request_open") throw new WorkflowError("A change request for this class is already waiting for the office.");
      throw error;
    }
  });
}

export type ClassChangeRequest = { id: string; session_id: string; course: string; section: string; room: string; teacher: string;
  current_start: Date; current_end: Date; requested_start: string; requested_end: string; reason: string; state: "pending" | "approved" | "rejected";
  decision_reason: string | null; created_at: Date; decided_at: Date | null };

/** The office sees every waiting request and the last 30 days of decisions; a teacher sees their own. */
export async function classChangeRequests(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "faculty") return [];
  return (await db.query<ClassChangeRequest>(`SELECT q.id,q.session_id,c.name AS course,sec.name AS section,room.name AS room,u.name AS teacher,
      lower(s.slot) AS current_start,upper(s.slot) AS current_end,to_char(q.starts_local,'YYYY-MM-DD"T"HH24:MI') AS requested_start,
      to_char(q.ends_local,'YYYY-MM-DD"T"HH24:MI') AS requested_end,q.reason,q.state,q.decision_reason,q.created_at,q.decided_at
    FROM class_change_request q JOIN class_session s ON (s.institution_id,s.id)=(q.institution_id,q.session_id)
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id) JOIN campus_resource room ON (room.institution_id,room.id)=(s.institution_id,s.room_id)
    JOIN "user" u ON u.id=q.requested_by
    WHERE q.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND ($3='admin' OR q.requested_by=$2) AND (q.state='pending' OR q.decided_at > clock_timestamp()-interval '30 days')
    ORDER BY (q.state='pending') DESC,q.created_at,q.id LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

export async function decideClassChange(scope: Scope, raw: unknown) {
  const input = decisionInput.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  if (input.decision === "rejected" && !input.reason) throw new WorkflowError("Give a reason the teacher will see.");
  return transaction(async client => {
    const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!actor.rowCount) throw unavailable();
    const { rows: [request] } = await client.query<{ session_id: string; session_revision: number; start: string; end: string; reason: string; state: string }>(`
      SELECT session_id,session_revision,to_char(starts_local,'YYYY-MM-DD"T"HH24:MI') AS start,to_char(ends_local,'YYYY-MM-DD"T"HH24:MI') AS end,reason,state
      FROM class_change_request WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.request]);
    if (!request) throw unavailable();
    if (request.state !== "pending") throw new WorkflowError("This request has already been decided.");
    if (input.decision === "approved") {
      // The class must still be as the teacher saw it; changeClass refuses a changed revision, a clash or a past time.
      await joinTransaction(client, () => changeClass(scope, { operation: "move", session: request.session_id, revision: request.session_revision,
        reason: `Teacher request: ${request.reason}`.slice(0, 500), start: request.start, end: request.end }));
    }
    await client.query(`UPDATE class_change_request SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.request, input.decision, scope.account, input.reason || null]);
    await audit(client, scope, input.request, `class_change.${input.decision}`);
    return input.request;
  });
}

export type ChangeableClass = { id: string; label: string; start: Date; finish: Date };
/** The teacher's own published classes in the next 21 days, which a change request may name. */
export async function changeableClasses(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<ChangeableClass>(`SELECT s.id,c.name||' · '||sec.name||' · '||to_char(lower(s.slot) AT TIME ZONE i.timezone,'Dy DD Mon, HH12:MI AM') AS label,
      lower(s.slot) AS start,upper(s.slot) AS finish
    FROM class_session s JOIN institution i ON i.id=s.institution_id
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
    WHERE s.institution_id=$1 AND s.faculty_id=$2 AND s.state='published' AND lower(s.slot) BETWEEN clock_timestamp() AND clock_timestamp()+interval '21 days'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL)
    ORDER BY lower(s.slot),s.id LIMIT 100`, [scope.institution, scope.account])).rows;
}
