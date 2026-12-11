import { z } from "zod";
import { changeClass } from "./academic-day";
import { audit, WorkflowError } from "./assignments";
import { db, joinTransaction, transaction } from "./db";
import { hasDuty } from "./delegation";
import { changeSitting } from "./exams";
import type { Scope } from "./scope";

// AGFT-007: a teacher asks the office to move one of their own upcoming published classes to another time on one day,
// to another room the college approved as an alternative for the class's room, or both. Nothing changes until the office
// decides. Approval moves the class through the office's own schedule service (changeClass "move" and "move-room") inside
// the same transaction, so its clash, booking, seat and revision checks apply and a refused move leaves the request waiting.
// An invigilator likewise asks the exam cell to swap or move a published duty; approval runs the sitting's clash checks.

const unavailable = () => new WorkflowError("This class change request is unavailable.");
const wallTime = z.iso.datetime({ local: true, precision: -1 }).refine(value => !value.endsWith("Z"), "Use institutional local time.");
const requestInput = z.object({ session: z.uuid(), start: wallTime.optional(), end: wallTime.optional(), room: z.uuid().optional(),
  reason: z.string().trim().min(1, "Give a reason.").max(500) }).strict()
  .refine(v => !!v.start || !!v.room, "Choose a new time, a new room or both.")
  .refine(v => !v.start === !v.end && (!v.start || (v.start.slice(0, 10) === v.end!.slice(0, 10) && v.end! > v.start)), "Choose a start and a later end on the same day.");
const decisionInput = z.object({ request: z.uuid(), decision: z.enum(["approved", "rejected"]), reason: z.string().trim().max(500).optional() }).strict();

export async function requestClassChange(scope: Scope, raw: unknown) {
  const input = requestInput.parse(raw);
  if (scope.role !== "faculty") throw unavailable();
  return transaction(async client => {
    const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!actor.rowCount) throw unavailable();
    const { rows: [session] } = await client.query<{ revision: number; room_id: string; future: boolean }>(`SELECT s.revision,s.room_id,
        $4::timestamp IS NULL OR ($4::timestamp AT TIME ZONE i.timezone) > clock_timestamp() AS future
      FROM class_session s JOIN institution i ON i.id=s.institution_id
      JOIN roster r ON (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL
      WHERE s.institution_id=$1 AND s.id=$3 AND s.faculty_id=$2 AND s.state='published' AND lower(s.slot)>clock_timestamp()
      FOR SHARE OF s,r`, [scope.institution, scope.account, input.session, input.start ?? null]);
    if (!session) throw new WorkflowError("Choose one of your own upcoming scheduled classes.");
    if (!session.future) throw new WorkflowError("Choose a future time.");
    if (input.room && !(await client.query(`SELECT 1 FROM teaching_room_alternative alt JOIN campus_resource room
        ON (room.institution_id,room.id)=(alt.institution_id,alt.replacement_room_id) AND room.kind='room'
      WHERE alt.institution_id=$1 AND alt.source_room_id=$2 AND alt.replacement_room_id=$3`, [scope.institution, session.room_id, input.room])).rowCount)
      throw new WorkflowError("Choose a room the college has approved as an alternative for this class's room.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO class_change_request
        (institution_id,session_id,session_revision,requested_by,starts_local,ends_local,room_id,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [scope.institution, input.session, session.revision, scope.account, input.start ?? null, input.end ?? null, input.room ?? null, input.reason]);
      await audit(client, scope, row.id, "class_change.requested", session.revision);
      return row.id;
    } catch (error) {
      if ((error as { constraint?: string }).constraint === "class_change_request_open") throw new WorkflowError("A change request for this class is already waiting for the office.");
      throw error;
    }
  });
}

export type ClassChangeRequest = { id: string; session_id: string; course: string; section: string; room: string; teacher: string;
  current_start: Date; current_end: Date; requested_start: string | null; requested_end: string | null; requested_room: string | null; reason: string;
  state: "pending" | "approved" | "rejected"; decision_reason: string | null; created_at: Date; decided_at: Date | null };

/** The office sees every waiting request and the last 30 days of decisions; a teacher sees their own. */
export async function classChangeRequests(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "faculty") return [];
  return (await db.query<ClassChangeRequest>(`SELECT q.id,q.session_id,c.name AS course,sec.name AS section,room.name AS room,u.name AS teacher,
      lower(s.slot) AS current_start,upper(s.slot) AS current_end,to_char(q.starts_local,'YYYY-MM-DD"T"HH24:MI') AS requested_start,
      to_char(q.ends_local,'YYYY-MM-DD"T"HH24:MI') AS requested_end,asked.name AS requested_room,q.reason,q.state,q.decision_reason,q.created_at,q.decided_at
    FROM class_change_request q JOIN class_session s ON (s.institution_id,s.id)=(q.institution_id,q.session_id)
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id) JOIN campus_resource room ON (room.institution_id,room.id)=(s.institution_id,s.room_id)
    LEFT JOIN campus_resource asked ON (asked.institution_id,asked.id)=(q.institution_id,q.room_id)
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
    const { rows: [request] } = await client.query<{ session_id: string; session_revision: number; start: string | null; end: string | null; room_id: string | null;
      reason: string; state: string }>(`
      SELECT session_id,session_revision,to_char(starts_local,'YYYY-MM-DD"T"HH24:MI') AS start,to_char(ends_local,'YYYY-MM-DD"T"HH24:MI') AS end,room_id,reason,state
      FROM class_change_request WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.request]);
    if (!request) throw unavailable();
    if (request.state !== "pending") throw new WorkflowError("This request has already been decided.");
    if (input.decision === "approved") {
      // The class must still be as the teacher saw it; changeClass refuses a changed revision, a clash or a past time, and
      // for a room an unapproved alternative, one in use or one without enough recorded seats.
      const reason = `Teacher request: ${request.reason}`.slice(0, 500);
      let revision = request.session_revision;
      if (request.start && request.end) {
        await joinTransaction(client, () => changeClass(scope, { operation: "move", session: request.session_id, revision, reason, start: request.start, end: request.end }));
        revision += 1;
      }
      if (request.room_id) await joinTransaction(client, () => changeClass(scope, { operation: "move-room", session: request.session_id, revision, reason, room: request.room_id }));
    }
    await client.query(`UPDATE class_change_request SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.request, input.decision, scope.account, input.reason || null]);
    await audit(client, scope, input.request, `class_change.${input.decision}`);
    return input.request;
  });
}

export type ChangeableClass = { id: string; label: string; start: Date; finish: Date };
const ownUpcoming = `s.institution_id=$1 AND s.faculty_id=$2 AND s.state='published' AND lower(s.slot) BETWEEN clock_timestamp() AND clock_timestamp()+interval '21 days'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id) AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL)`;
/** The teacher's own published classes in the next 21 days, which a change request may name. */
export async function changeableClasses(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<ChangeableClass>(`SELECT s.id,c.name||' · '||sec.name||' · '||to_char(lower(s.slot) AT TIME ZONE i.timezone,'Dy DD Mon, FMHH12:MI AM') AS label,
      lower(s.slot) AS start,upper(s.slot) AS finish
    FROM class_session s JOIN institution i ON i.id=s.institution_id
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
    WHERE ${ownUpcoming}
    ORDER BY lower(s.slot),s.id LIMIT 100`, [scope.institution, scope.account])).rows;
}

export type ClassRoomOption = { session: string; id: string; label: string };
/** Rooms the college approved as alternatives for the rooms of the teacher's changeable classes, one row per class and room. */
export async function classRoomOptions(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<ClassRoomOption>(`SELECT s.id AS session,room.id,room.name||' · '||room.location||coalesce(' · '||room.capacity||' seats','') AS label
    FROM class_session s JOIN teaching_room_alternative alt ON (alt.institution_id,alt.source_room_id)=(s.institution_id,s.room_id)
    JOIN campus_resource room ON (room.institution_id,room.id)=(alt.institution_id,alt.replacement_room_id) AND room.kind='room'
    WHERE ${ownUpcoming}
    ORDER BY room.name,room.id,s.id LIMIT 300`, [scope.institution, scope.account])).rows;
}

// ---- Invigilation duty requests ----

const dutyUnavailable = () => new WorkflowError("This invigilation request is unavailable.");
const dutyInput = z.object({ sitting: z.uuid(), swap: z.string().min(1).max(100).optional(), start: wallTime.optional(), end: wallTime.optional(),
  reason: z.string().trim().min(1, "Give a reason.").max(500) }).strict()
  .refine(v => !!v.swap !== !!v.start, "Choose either a teacher to swap with or a new time.")
  .refine(v => !v.start === !v.end && (!v.start || v.end! > v.start), "Choose a start and a later end.");

export async function requestDutyChange(scope: Scope, raw: unknown) {
  const input = dutyInput.parse(raw);
  if (scope.role !== "faculty") throw dutyUnavailable();
  return transaction(async client => {
    const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!actor.rowCount) throw dutyUnavailable();
    const { rows: [sitting] } = await client.query<{ revision: number; future: boolean }>(`SELECT e.revision,
        $4::timestamp IS NULL OR ($4::timestamp AT TIME ZONE i.timezone) > clock_timestamp() AS future
      FROM exam_sitting e JOIN institution i ON i.id=e.institution_id
      WHERE e.institution_id=$1 AND e.id=$3 AND e.invigilator_id=$2 AND e.state='published' AND lower(e.slot)>clock_timestamp() FOR SHARE OF e`,
    [scope.institution, scope.account, input.sitting, input.start ?? null]);
    if (!sitting) throw new WorkflowError("Choose one of your own upcoming invigilation duties.");
    if (!sitting.future) throw new WorkflowError("Choose a future time.");
    if (input.swap && (input.swap === scope.account || !(await client.query(
      "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL", [scope.institution, input.swap])).rowCount))
      throw new WorkflowError("Choose another current teacher to swap with.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO exam_duty_request
        (institution_id,sitting_id,sitting_revision,requested_by,kind,swap_with,starts_local,ends_local,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [scope.institution, input.sitting, sitting.revision, scope.account, input.swap ? "swap" : "reschedule", input.swap ?? null, input.start ?? null, input.end ?? null, input.reason]);
      await audit(client, scope, row.id, "exam_duty.requested", sitting.revision);
      return row.id;
    } catch (error) {
      if ((error as { constraint?: string }).constraint === "exam_duty_request_open") throw new WorkflowError("A request for this duty is already waiting for the exam cell.");
      throw error;
    }
  });
}

export type DutyChangeRequest = { id: string; sitting_id: string; requested_by: string; title: string; course: string; section: string; room: string; teacher: string;
  current_start: Date; current_end: Date; kind: "swap" | "reschedule"; swap_with: string | null; requested_start: string | null; requested_end: string | null;
  reason: string; state: "pending" | "approved" | "rejected"; decision_reason: string | null; created_at: Date; decided_at: Date | null };

/** The exam cell (the office or its delegate) sees every waiting request and the last 30 days of decisions; a teacher sees their own. */
export async function dutyChangeRequests(scope: Scope) {
  const office = await hasDuty(scope, "exam_cell");
  if (!office && scope.role !== "faculty") return [];
  return (await db.query<DutyChangeRequest>(`SELECT q.id,q.sitting_id,q.requested_by,e.title,c.name AS course,sec.name AS section,room.name AS room,u.name AS teacher,
      lower(e.slot) AS current_start,upper(e.slot) AS current_end,q.kind,w.name AS swap_with,to_char(q.starts_local,'YYYY-MM-DD"T"HH24:MI') AS requested_start,
      to_char(q.ends_local,'YYYY-MM-DD"T"HH24:MI') AS requested_end,q.reason,q.state,q.decision_reason,q.created_at,q.decided_at
    FROM exam_duty_request q JOIN exam_sitting e ON (e.institution_id,e.id)=(q.institution_id,q.sitting_id)
    JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section sec ON (sec.institution_id,sec.id)=(e.institution_id,e.section_id) JOIN campus_resource room ON (room.institution_id,room.id)=(e.institution_id,e.room_id)
    JOIN "user" u ON u.id=q.requested_by LEFT JOIN "user" w ON w.id=q.swap_with
    WHERE q.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND ($4 OR q.requested_by=$2) AND (q.state='pending' OR q.decided_at > clock_timestamp()-interval '30 days')
    ORDER BY (q.state='pending') DESC,q.created_at,q.id LIMIT 200`, [scope.institution, scope.account, scope.role, office])).rows;
}

export async function decideDutyChange(scope: Scope, raw: unknown) {
  const input = decisionInput.parse(raw);
  if (input.decision === "rejected" && !input.reason) throw new WorkflowError("Give a reason the teacher will see.");
  return transaction(async client => {
    if (!(await hasDuty(scope, "exam_cell", client))) throw dutyUnavailable();
    const { rows: [request] } = await client.query<{ sitting_id: string; sitting_revision: number; requested_by: string; swap_with: string | null; start: string | null;
      end: string | null; reason: string; state: string }>(`SELECT sitting_id,sitting_revision,requested_by,swap_with,to_char(starts_local,'YYYY-MM-DD"T"HH24:MI') AS start,
        to_char(ends_local,'YYYY-MM-DD"T"HH24:MI') AS end,reason,state FROM exam_duty_request WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.request]);
    // An exam-cell delegate never decides their own request.
    if (!request || request.requested_by === scope.account) throw dutyUnavailable();
    if (request.state !== "pending") throw new WorkflowError("This request has already been decided.");
    // The sitting must still be as the teacher saw it; changeSitting refuses a changed revision, a past time or any clash.
    if (input.decision === "approved") await joinTransaction(client, () => changeSitting(scope, { exam: request.sitting_id, revision: request.sitting_revision,
      reason: `Invigilator request: ${request.reason}`.slice(0, 500), invigilator: request.swap_with ?? undefined, start: request.start ?? undefined, end: request.end ?? undefined }));
    await client.query(`UPDATE exam_duty_request SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.request, input.decision, scope.account, input.reason || null]);
    await audit(client, scope, input.request, `exam_duty.${input.decision}`);
    return input.request;
  });
}

/** Current teachers other than the caller, whom an invigilator may name for a swap. */
export async function dutyColleagues(scope: Scope) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
    WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL AND m.account_id<>$2
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role='faculty' AND me.ended_at IS NULL)
    ORDER BY u.name,u.id LIMIT 300`, [scope.institution, scope.account])).rows;
}
