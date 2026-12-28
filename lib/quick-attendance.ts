import { z } from "zod";
import { transaction } from "./db";
import { audit, WorkflowError } from "./assignments";
import type { Scope } from "./scope";
import { subjectClosed } from "./semester-dates";
import { onlyFor } from "./workflow-error";

// "Record attendance for a class you just held": a teacher whose class is not on the timetable yet adds that one class
// (today or in the last 7 days, already ended, up to 4 hours) and goes straight to its roll sheet. The class is stored as a
// published one-off class of the subject they chose (one they teach) and its section, in a "room not recorded" entry for that section
// (created on first use), so the usual attendance rules, corrections and reports apply unchanged. Such a class clashes only with
// the teacher's own classes (db/920): another teacher of the same section may record their own subject at the same time.
const input = z.object({
  offering: z.uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
});

export function recordHeldClass(scope: Scope, raw: unknown) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const v = input.parse(raw);
  return transaction(async client => {
    const { rows: [own] } = await client.query<{ section_id: string; section: string; timezone: string }>(`SELECT o.section_id,s.name AS section,i.timezone
      FROM roster r JOIN membership m USING (institution_id,account_id,role) JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
      JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id) JOIN institution i ON i.id=o.institution_id
      WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.account_id=$3 AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL
        AND NOT ${subjectClosed("o")}
      FOR SHARE OF r,m`, [scope.institution, v.offering, scope.account]);
    if (!own) throw new WorkflowError("Choose one of the subjects you teach.");
    const { rows: [slot] } = await client.query<{ slot: string | null; problem: string | null }>(`WITH t AS (
        SELECT ($1::date + $2::time) AT TIME ZONE $4 AS a, ($1::date + $3::time) AT TIME ZONE $4 AS b)
      SELECT CASE WHEN b <= a THEN 'order' WHEN b - a > interval '4 hours' THEN 'long'
        WHEN b > clock_timestamp() + interval '1 minute' OR a >= clock_timestamp() THEN 'future'
        WHEN a < clock_timestamp() - interval '7 days' THEN 'old' END AS problem,
        -- Only build the range for a class that has started, so a future day gets the plain message, not a database error.
        CASE WHEN a < least(b, clock_timestamp()) THEN tstzrange(a, least(b, clock_timestamp()), '[)')::text END AS slot FROM t`,
    [v.date, v.start, v.end, own.timezone]);
    if (slot.problem === "order") throw new WorkflowError("The class must end after it starts.");
    if (slot.problem === "long") throw new WorkflowError("A class can be at most 4 hours.");
    if (slot.problem === "future") throw new WorkflowError("Attendance is recorded after the class ends. Choose an end time that has passed.");
    if (slot.problem === "old") throw new WorkflowError("Choose a class from today or the last 7 days.");
    const room = `${own.section} (room not recorded)`;
    await client.query(`INSERT INTO campus_resource (institution_id,name,kind,location) VALUES ($1,$2,'room','Not recorded')
      ON CONFLICT (institution_id,name,location) DO NOTHING`, [scope.institution, room]);
    try {
      const { rows: [created] } = await client.query<{ id: string }>(`INSERT INTO class_session
          (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,recorded_after)
        SELECT $1,gen_random_uuid(),$2,$3,$4,r.id,$5::tstzrange,'published',$4,clock_timestamp(),true
        FROM campus_resource r WHERE r.institution_id=$1 AND r.name=$6 AND r.location='Not recorded' RETURNING id`,
      [scope.institution, v.offering, own.section_id, scope.account, slot.slot, room]);
      await audit(client, scope, created.id, "class.recorded_after", 0);
      return { session: created.id, day: v.date };
    } catch (error) {
      const constraint = (error as { constraint?: string }).constraint;
      if (constraint === "class_faculty_overlap") throw new WorkflowError("You already have a class at that time. Open it from your attendance queue or timetable.");
      throw error;
    }
  });
}
