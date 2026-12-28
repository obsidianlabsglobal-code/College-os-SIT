import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { holidayOn, lockSchedule } from "./academic-day";

// Term end dates and holidays against the weekly timetable. New weekly classes stop at the term end and skip holidays
// (lib/academic-day.ts usableSlots). Classes already on the timetable are brought in line here: a class after the term end or on a
// holiday is cancelled with that reason (a draft is removed). A class that already has attendance is never touched, and a
// cancelled class has no marks, so it never counts in anyone's attendance percentage.

const editors = ["admin", "hod"];
const unavailable = () => new WorkflowError("Only the office or a department head can change term dates.");

export type TermEnd = { id: string; name: string; ends_on: string | null };
export async function termEnds(scope: Scope): Promise<TermEnd[]> {
  if (!editors.includes(scope.role)) return [];
  return (await db.query<TermEnd>(`SELECT t.id,t.name,to_char(t.ends_on,'YYYY-MM-DD') AS ends_on FROM academic_term t
    WHERE t.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM offering o WHERE o.institution_id=t.institution_id AND o.term_id=t.id)
    ORDER BY t.created_at DESC,t.name LIMIT 12`, [scope.institution, scope.account, scope.role])).rows;
}

/** Cancels (or, for drafts, removes) classes without attendance that fall after their term's end or on a holiday. $2: one term, or all;
 * $3: one class, or all. A class that moved to the next semester (lib/semester-move.ts) stops on its own last day. */
export async function applyTeachingCalendar(client: PoolClient, scope: Scope, term: string | null = null, section: string | null = null) {
  const hit = `SELECT s.id,s.state,CASE WHEN (lower(s.slot) AT TIME ZONE i.timezone)::date>least(t.ends_on,w.last_day) THEN 'After the term end'
      ELSE 'Holiday: '||${holidayOn("(lower(s.slot) AT TIME ZONE i.timezone)::date")} END AS reason
    FROM class_session s JOIN institution i ON i.id=s.institution_id
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    JOIN offering_semester w ON (w.institution_id,w.offering_id)=(o.institution_id,o.id)
    WHERE s.institution_id=$1 AND ($2::uuid IS NULL OR o.term_id=$2) AND ($3::uuid IS NULL OR o.section_id=$3) AND s.state IN ('draft','published')
      AND NOT EXISTS (SELECT 1 FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))`;
  const removed = await client.query(`DELETE FROM class_session WHERE institution_id=$1 AND id IN (SELECT id FROM (${hit}) h WHERE h.state='draft' AND h.reason IS NOT NULL)`,
    [scope.institution, term, section]);
  // s.state is looked at again on the row itself: a teacher may be saving its attendance now, and then it is held and stays.
  const { rows } = await client.query<{ id: string; revision: number }>(`UPDATE class_session s SET state='cancelled',change_reason=h.reason,revision=s.revision+1
    FROM (${hit}) h WHERE s.institution_id=$1 AND s.id=h.id AND s.state='published' AND h.state='published' AND h.reason IS NOT NULL RETURNING s.id,s.revision`, [scope.institution, term, section]);
  // Its own action, not class.cancelled: a holiday must not send one cancellation alert per class.
  for (const row of rows) await audit(client, scope, row.id, "class.calendar_cancelled", row.revision);
  return { cancelled: rows.length, removed: removed.rowCount ?? 0, ids: rows.map(row => row.id) };
}

const termInput = z.object({ term: z.uuid(), ends: z.iso.date().nullable() });
export async function setTermEnd(scope: Scope, raw: unknown) {
  const input = termInput.parse(raw);
  if (!editors.includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!actor.rowCount) throw unavailable();
    await lockSchedule(client, scope.institution);
    const updated = await client.query("UPDATE academic_term SET ends_on=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.term, input.ends]);
    if (!updated.rowCount) throw new WorkflowError("This term is unavailable.");
    await audit(client, scope, input.term, "term.end_set");
    const { cancelled, removed } = await applyTeachingCalendar(client, scope, input.term);
    return { cancelled, removed };
  });
}
