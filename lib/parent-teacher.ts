import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// Department-run parent–teacher meetings (batch P, db/988). The section's class mentor or the HOD of a department that
// teaches the section schedules one, then records each student's outcome. Students on the section's current rolls see
// upcoming meetings. No guardian account is involved; guardian-requested meetings (db/840) are separate.
const unavailable = () => new WorkflowError("This meeting is unavailable.");
export const outcomeLabels = { attended: "Attended", not_attended: "Did not attend", rescheduled: "Rescheduled" } as const;
export type Outcome = keyof typeof outcomeLabels;

// $1 institution, $2 actor, $3 actor role; `section` is a trusted SQL expression.
const runs = (section: string) => `(($3='faculty' AND EXISTS (SELECT 1 FROM section_mentor sm JOIN membership fm ON fm.institution_id=sm.institution_id
      AND fm.account_id=sm.account_id AND fm.role='faculty' AND fm.ended_at IS NULL
    WHERE sm.institution_id=$1 AND sm.section_id=${section} AND sm.account_id=$2 AND sm.ended_at IS NULL))
  OR ($3='hod' AND EXISTS (SELECT 1 FROM membership h JOIN course c ON (c.institution_id,c.department_id)=(h.institution_id,h.department_id)
    JOIN offering o ON (o.institution_id,o.course_id)=(c.institution_id,c.id)
    WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL AND o.section_id=${section})))`;
const onRoll = (section: string, student: string) => `EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,'student') AND m.ended_at IS NULL
  WHERE r.institution_id=$1 AND o.section_id=${section} AND r.account_id=${student} AND r.role='student' AND r.ended_at IS NULL)`;

/** Sections the actor may schedule for. */
export async function meetingSections(scope: Scope) {
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT s.id,s.name FROM section s WHERE s.institution_id=$1 AND ${runs("s.id")} ORDER BY s.name`,
    [scope.institution, scope.account, scope.role])).rows;
}

export type MeetingStudent = { id: string; name: string; status: Outcome | null; note: string | null };
export type ParentMeeting = { id: string; section: string; starts_at: Date; place: string; agenda: string; scheduler: string; upcoming: boolean;
  changed: boolean; cancelled: boolean; cancel_reason: string | null; students: MeetingStudent[] };
const state = "p.changed_at IS NOT NULL AS changed,p.cancelled_at IS NOT NULL AS cancelled,p.cancel_reason";

/** Staff: meetings for sections they run (upcoming first, then the last 120 days) with each student's outcome. Students: upcoming meetings for their
 * sections, including cancelled ones so they see "Cancelled". */
export async function parentMeetings(scope: Scope): Promise<ParentMeeting[]> {
  if (scope.role === "student") {
    return (await db.query<ParentMeeting>(`SELECT p.id,s.name AS section,p.starts_at,p.place,p.agenda,u.name AS scheduler,true AS upcoming,${state},'[]'::json AS students
      FROM parent_teacher_meeting p JOIN section s ON (s.institution_id,s.id)=(p.institution_id,p.section_id) JOIN "user" u ON u.id=p.scheduled_by
      WHERE p.institution_id=$1 AND p.starts_at >= clock_timestamp() - interval '3 hours' AND ${onRoll("p.section_id", "$2")}
      ORDER BY p.starts_at LIMIT 5`, [scope.institution, scope.account])).rows;
  }
  if (scope.role !== "faculty" && scope.role !== "hod") return [];
  return (await db.query<ParentMeeting>(`SELECT p.id,s.name AS section,p.starts_at,p.place,p.agenda,u.name AS scheduler,p.starts_at >= clock_timestamp() AS upcoming,${state},
      coalesce((SELECT json_agg(json_build_object('id',st.id,'name',st.name,'status',o.status,'note',o.note) ORDER BY st.name,st.id)
        FROM (SELECT DISTINCT r.account_id AS id,${studentName("$1", "r.account_id", "su.name")} AS name FROM roster r
          JOIN offering ro ON (ro.institution_id,ro.id)=(r.institution_id,r.offering_id) JOIN "user" su ON su.id=r.account_id
          JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,'student') AND m.ended_at IS NULL
          WHERE r.institution_id=$1 AND ro.section_id=p.section_id AND r.role='student' AND r.ended_at IS NULL) st
        LEFT JOIN parent_teacher_outcome o ON (o.institution_id,o.meeting_id,o.student_id)=(p.institution_id,p.id,st.id)),'[]') AS students
    FROM parent_teacher_meeting p JOIN section s ON (s.institution_id,s.id)=(p.institution_id,p.section_id) JOIN "user" u ON u.id=p.scheduled_by
    WHERE p.institution_id=$1 AND ${runs("p.section_id")} AND p.starts_at >= clock_timestamp() - interval '120 days'
    ORDER BY p.starts_at >= clock_timestamp() DESC,abs(extract(epoch FROM p.starts_at-clock_timestamp())) LIMIT 50`,
  [scope.institution, scope.account, scope.role])).rows;
}

async function lockActor(client: PoolClient, scope: Scope) {
  if (scope.role !== "faculty" && scope.role !== "hod") throw unavailable();
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, scope.role]);
  if (!rowCount) throw unavailable();
}

const scheduleInput = z.object({
  section: z.uuid(), date: z.iso.date(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time."),
  place: z.string().trim().min(1, "Say where the meeting is.").max(160), agenda: z.string().trim().min(1, "Write the agenda.").max(1000),
});
/** The class mentor or HOD schedules a meeting for a section, at a future college-local date and time. */
export async function scheduleParentMeeting(scope: Scope, raw: unknown) {
  const input = scheduleInput.parse(raw);
  return transaction(async client => {
    await lockActor(client, scope);
    const { rowCount } = await client.query(`SELECT 1 FROM section s WHERE s.institution_id=$1 AND s.id=$4 AND ${runs("s.id")}`,
      [scope.institution, scope.account, scope.role, input.section]);
    if (!rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO parent_teacher_meeting (institution_id,section_id,starts_at,place,agenda,scheduled_by)
      SELECT i.id,$2,($3::date+$4::time) AT TIME ZONE i.timezone,$5,$6,$7 FROM institution i
      WHERE i.id=$1 AND ($3::date+$4::time) AT TIME ZONE i.timezone > clock_timestamp() RETURNING id`,
    [scope.institution, input.section, input.date, input.time, input.place, input.agenda, scope.account]);
    if (!row) throw new WorkflowError("Choose a date and time in the future.");
    await audit(client, scope, row.id, "ptm.scheduled");
    return row.id;
  });
}

const outcomeInput = z.object({ meeting: z.uuid(), student: z.string().min(1).max(100), status: z.enum(["attended", "not_attended", "rescheduled"]),
  note: z.string().trim().max(500).optional().transform(v => v || null) });
/** Record or correct one student's outcome. Attended / not attended can be recorded once the meeting has started. */
export async function recordParentMeetingOutcome(scope: Scope, raw: unknown) {
  const input = outcomeInput.parse(raw);
  return transaction(async client => {
    await lockActor(client, scope);
    const { rows: [meeting] } = await client.query<{ started: boolean }>(`SELECT p.starts_at <= clock_timestamp() AS started FROM parent_teacher_meeting p
      WHERE p.institution_id=$1 AND p.id=$4 AND p.cancelled_at IS NULL AND ${runs("p.section_id")} AND ${onRoll("p.section_id", "$5")}`,
    [scope.institution, scope.account, scope.role, input.meeting, input.student]);
    if (!meeting) throw unavailable();
    if (input.status !== "rescheduled" && !meeting.started) throw new WorkflowError("Record attendance once the meeting has started.");
    const { rows: [row] } = await client.query<{ revision: number }>(`INSERT INTO parent_teacher_outcome (institution_id,meeting_id,student_id,status,note,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (institution_id,meeting_id,student_id) DO UPDATE
      SET status=EXCLUDED.status,note=EXCLUDED.note,revision=parent_teacher_outcome.revision+1,recorded_by=EXCLUDED.recorded_by,recorded_at=clock_timestamp()
      RETURNING revision`, [scope.institution, input.meeting, input.student, input.status, input.note, scope.account]);
    await audit(client, scope, input.meeting, "ptm.outcome_recorded", row.revision);
  });
}

// Lock a meeting the actor runs that has not started and is not cancelled; anything else is refused before a write.
async function lockChangeable(client: PoolClient, scope: Scope, meeting: string) {
  await lockActor(client, scope);
  const { rows: [row] } = await client.query<{ started: boolean; cancelled: boolean }>(`SELECT p.starts_at <= clock_timestamp() AS started,
      p.cancelled_at IS NOT NULL AS cancelled FROM parent_teacher_meeting p WHERE p.institution_id=$1 AND p.id=$4 AND ${runs("p.section_id")} FOR UPDATE OF p`,
  [scope.institution, scope.account, scope.role, meeting]);
  if (!row) throw unavailable();
  if (row.cancelled) throw new WorkflowError("This meeting was cancelled.");
  if (row.started) throw new WorkflowError("This meeting has already started, so it can no longer be changed.");
}

const editInput = scheduleInput.omit({ section: true }).extend({ meeting: z.uuid() });
/** Move or edit a meeting before it starts. Students see the new date, time and place with a "Time changed" note. */
export async function editParentMeeting(scope: Scope, raw: unknown) {
  const input = editInput.parse(raw);
  return transaction(async client => {
    await lockChangeable(client, scope, input.meeting);
    const { rowCount } = await client.query(`UPDATE parent_teacher_meeting p SET starts_at=($3::date+$4::time) AT TIME ZONE i.timezone,place=$5,agenda=$6,
      changed_at=clock_timestamp() FROM institution i WHERE i.id=p.institution_id AND p.institution_id=$1 AND p.id=$2
      AND ($3::date+$4::time) AT TIME ZONE i.timezone > clock_timestamp()`,
    [scope.institution, input.meeting, input.date, input.time, input.place, input.agenda]);
    if (!rowCount) throw new WorkflowError("Choose a date and time in the future.");
    await audit(client, scope, input.meeting, "ptm.changed");
  });
}

const cancelInput = z.object({ meeting: z.uuid(), reason: z.string().trim().min(1, "Say why the meeting is cancelled.").max(500) });
/** Cancel a meeting before it starts, with a reason students see. The reason stays on the meeting; the audit event has none. */
export async function cancelParentMeeting(scope: Scope, raw: unknown) {
  const input = cancelInput.parse(raw);
  return transaction(async client => {
    await lockChangeable(client, scope, input.meeting);
    await client.query(`UPDATE parent_teacher_meeting SET cancelled_at=clock_timestamp(),cancelled_by=$3,cancel_reason=$4 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, input.meeting, scope.account, input.reason]);
    await audit(client, scope, input.meeting, "ptm.cancelled");
  });
}
