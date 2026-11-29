import { z } from "zod";
import { db } from "./db";
import type { Scope } from "./scope";

// LE-018: a third decision scenario — moving a section's upcoming classes for one course to another room and/or time. Read-only and
// principal-only. Each upcoming published class is moved by the same shift and/or to the chosen room, then checked against the
// records as they stand now: other published or conducted classes, sittings that are not cancelled, approved facility bookings and
// confirmed resource bookings; the room's recorded seats against current enrolment; and students' other classes at the new time.
export const timetableAssumptions = [
  "Only the upcoming published classes of the chosen course and section move; each moves by the same shift and, if chosen, to the same room.",
  "Clashes are checked against other published classes, examination sittings that are not cancelled, approved room bookings and confirmed event bookings, as recorded now. Requests still waiting for a decision are not counted.",
  "Capacity compares the room's recorded seats with the students enrolled now. A room with no recorded seats is reported as unknown.",
  "Teacher preferences, travel between buildings, holidays and bookings made later are not modelled. Nothing is changed by running this comparison.",
];
const input = z.object({ offering: z.uuid(), room: z.uuid().optional(), shift: z.coerce.number().int().min(-1440).max(1440).multipleOf(15) })
  .refine(v => v.room || v.shift !== 0, { message: "Choose a different room, a time shift, or both." });

export type MovedClass = { id: string; start: Date; finish: Date; new_start: Date; room: string; new_room: string;
  room_clash: string | null; section_clash: boolean; teacher_clash: boolean; students_clashing: number };
export type TimetableScenario = { course: string; section: string; enrolled: number; room: string | null; capacity: number | null; shortfall: number | null;
  classes: MovedClass[]; clashing_classes: number; students_affected: number };

/** LE-018: compare a proposed room or time change for one offering's upcoming classes. Null for anyone but the principal. */
export async function timetableScenario(scope: Scope, raw: unknown): Promise<TimetableScenario | null> {
  if (scope.role !== "principal") return null;
  const x = input.parse(raw);
  const { rows: [head] } = await db.query<{ course: string; section: string; enrolled: number; room: string | null; capacity: number | null; room_ok: boolean }>(`
    SELECT c.name AS course,s.name AS section,
      (SELECT count(*)::int FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL) AS enrolled,
      room.name||' · '||room.location AS room,room.capacity,($3::uuid IS NULL OR room.id IS NOT NULL) AS room_ok
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    LEFT JOIN campus_resource room ON room.institution_id=o.institution_id AND room.id=$3 AND room.kind='room'
    WHERE o.institution_id=$1 AND o.id=$2
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$4 AND role='principal' AND ended_at IS NULL)`,
  [scope.institution, x.offering, x.room ?? null, scope.account]);
  if (!head || !head.room_ok) return null;
  const { rows } = await db.query<MovedClass>(`WITH moved AS (
      SELECT cs.id,cs.section_id,cs.faculty_id,lower(cs.slot) AS start,upper(cs.slot) AS finish,old.name AS room,coalesce($3::uuid,cs.room_id) AS new_room_id,
        tstzrange(lower(cs.slot)+make_interval(mins=>$4),upper(cs.slot)+make_interval(mins=>$4),'[)') AS new_slot
      FROM class_session cs JOIN campus_resource old ON (old.institution_id,old.id)=(cs.institution_id,cs.room_id)
      WHERE cs.institution_id=$1 AND cs.offering_id=$2 AND cs.state='published' AND lower(cs.slot) > clock_timestamp())
    SELECT m.id,m.start,m.finish,lower(m.new_slot) AS new_start,m.room,nr.name AS new_room,
      CASE WHEN EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.offering_id<>$2 AND x.room_id=m.new_room_id
             AND x.state IN ('published','conducted') AND x.slot && m.new_slot) THEN 'Another class is in the room'
           WHEN EXISTS (SELECT 1 FROM exam_sitting e WHERE e.institution_id=$1 AND e.room_id=m.new_room_id AND e.state<>'cancelled' AND e.slot && m.new_slot)
             THEN 'An examination sitting is in the room'
           WHEN EXISTS (SELECT 1 FROM facility_booking b WHERE b.institution_id=$1 AND b.resource_id=m.new_room_id AND b.state='approved' AND b.slot && m.new_slot)
             OR EXISTS (SELECT 1 FROM resource_booking b WHERE b.institution_id=$1 AND b.resource_id=m.new_room_id AND b.state='confirmed' AND b.slot && m.new_slot)
             THEN 'The room is booked' END AS room_clash,
      (EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.offering_id<>$2 AND x.section_id=m.section_id AND x.state IN ('published','conducted') AND x.slot && m.new_slot)
        OR EXISTS (SELECT 1 FROM exam_sitting e WHERE e.institution_id=$1 AND e.section_id=m.section_id AND e.state<>'cancelled' AND e.slot && m.new_slot)) AS section_clash,
      (EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.offering_id<>$2 AND x.faculty_id=m.faculty_id AND x.state IN ('published','conducted') AND x.slot && m.new_slot)
        OR EXISTS (SELECT 1 FROM exam_sitting e WHERE e.institution_id=$1 AND e.invigilator_id=m.faculty_id AND e.state<>'cancelled' AND e.slot && m.new_slot)) AS teacher_clash,
      (SELECT count(DISTINCT r.account_id)::int FROM roster r
        JOIN roster other ON other.institution_id=r.institution_id AND other.account_id=r.account_id AND other.role='student' AND other.ended_at IS NULL AND other.offering_id<>$2
        JOIN class_session x ON (x.institution_id,x.offering_id)=(other.institution_id,other.offering_id) AND x.state IN ('published','conducted') AND x.slot && m.new_slot
        WHERE (r.institution_id,r.offering_id)=($1,$2) AND r.role='student' AND r.ended_at IS NULL) AS students_clashing
    FROM moved m JOIN campus_resource nr ON (nr.institution_id,nr.id)=($1,m.new_room_id)
    ORDER BY m.start,m.id LIMIT 200`, [scope.institution, x.offering, x.room ?? null, x.shift]);
  const capacity = x.room ? head.capacity : null;
  return { course: head.course, section: head.section, enrolled: head.enrolled, room: x.room ? head.room : null, capacity,
    shortfall: x.room && capacity !== null ? Math.max(0, head.enrolled - capacity) : null, classes: rows,
    clashing_classes: rows.filter(r => r.room_clash || r.section_clash || r.teacher_clash || r.students_clashing).length,
    students_affected: rows.length ? head.enrolled : 0 };
}

/** The offerings and rooms the principal can choose from. */
export async function timetableScenarioOptions(scope: Scope) {
  if (scope.role !== "principal") return { offerings: [], rooms: [] };
  const ok = `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='principal' AND ended_at IS NULL)`;
  const [offerings, rooms] = await Promise.all([
    db.query<{ id: string; label: string }>(`SELECT o.id,c.name||' · '||s.name||' · '||t.name AS label FROM offering o
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) WHERE o.institution_id=$1 AND ${ok} ORDER BY label`, [scope.institution, scope.account]),
    db.query<{ id: string; label: string }>(`SELECT id,name||' · '||location||coalesce(' · '||capacity||' seats','') AS label FROM campus_resource
      WHERE institution_id=$1 AND kind='room' AND ${ok} ORDER BY name,location LIMIT 300`, [scope.institution, scope.account])]);
  return { offerings: offerings.rows, rooms: rooms.rows };
}
