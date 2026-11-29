import { db } from "./db";
import type { Scope } from "./scope";

// DH-008: the HOD's planning view of office drafts for their department's courses, with the same clashes publication
// would refuse (section, teacher, room) plus confirmed room bookings. Read-only: the office still publishes.
export type PlanningDraft = { id: string; course: string; section: string; teacher: string; room: string; starts_at: Date; ends_at: Date;
  section_clash: boolean; teacher_clash: boolean; room_clash: boolean; booking_clash: boolean };

export async function departmentDrafts(scope: Scope): Promise<PlanningDraft[]> {
  if (scope.role !== "hod") return [];
  // SA-009: parallel lab batches of one section do not clash; a whole-section class spans every batch.
  const busy = (column: string, extra = "") => `EXISTS (SELECT 1 FROM class_session o WHERE o.institution_id=s.institution_id AND o.${column}=s.${column}
    AND o.id<>s.id AND o.state IN ('published','conducted') AND o.slot && s.slot${extra})`;
  return (await db.query<PlanningDraft>(`SELECT s.id,c.name AS course,sec.name AS section,u.name AS teacher,r.name AS room,
      lower(s.slot) AS starts_at,upper(s.slot) AS ends_at,
      ${busy("section_id", " AND o.section_span && s.section_span")} AS section_clash,${busy("faculty_id")} AS teacher_clash,${busy("room_id")} AS room_clash,
      EXISTS (SELECT 1 FROM resource_booking b WHERE b.institution_id=s.institution_id AND b.resource_id=s.room_id AND b.state='confirmed' AND b.slot && s.slot) AS booking_clash
    FROM class_session s
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
    JOIN "user" u ON u.id=s.faculty_id
    JOIN campus_resource r ON (r.institution_id,r.id)=(s.institution_id,s.room_id)
    JOIN membership h ON h.institution_id=s.institution_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL AND h.department_id=c.department_id
    WHERE s.institution_id=$1 AND s.state='draft' AND upper(s.slot) > now()
    ORDER BY lower(s.slot),c.name LIMIT 200`, [scope.institution, scope.account])).rows;
}
