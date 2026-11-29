import { z } from "zod";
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

// INV-010: a read-only snapshot of the timetable for the decision simulator, for the office and the principal. Sections
// and teachers are numbered within the snapshot (never names or account ids); rooms keep their names and capacity. Each
// draft carries the clashes publication would refuse today: section, teacher or room against a published or held class,
// and a confirmed room booking.
export type SnapshotSession = { room: string; section: number; teacher: number; starts_at: Date; ends_at: Date; state: "draft" | "published" | "conducted";
  students: number; section_clash: boolean; teacher_clash: boolean; room_clash: boolean; booking_clash: boolean };
export type TimetableSnapshot = { rooms: { id: string; name: string; capacity: number | null }[]; sessions: SnapshotSession[];
  bookings: { room: string; starts_at: Date; ends_at: Date }[] };
const snapshotWindow = z.object({ from: z.iso.date(), days: z.number().int().min(1).max(14) }).strict();
const planner = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.role IN ('admin','principal') AND m.ended_at IS NULL)`;

export async function timetableRooms(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<{ id: string; name: string; capacity: number | null }>(`SELECT r.id,r.name,r.capacity FROM campus_resource r
    WHERE r.institution_id=$1 AND r.kind='room' AND ${planner} ORDER BY r.name,r.id LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

export async function timetableSnapshot(scope: Scope, raw: unknown): Promise<TimetableSnapshot | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const window = snapshotWindow.parse(raw);
  const args = [scope.institution, scope.account, scope.role, window.from, window.days];
  const span = `(SELECT tstzrange(($4::date)::timestamp AT TIME ZONE i.timezone,($4::date+$5::int)::timestamp AT TIME ZONE i.timezone) FROM institution i WHERE i.id=$1)`;
  const busy = (column: string) => `(s.state='draft' AND EXISTS (SELECT 1 FROM class_session o WHERE o.institution_id=s.institution_id AND o.${column}=s.${column}
    AND o.id<>s.id AND o.state IN ('published','conducted') AND o.slot && s.slot))`;
  const rooms = await timetableRooms(scope);
  if (!rooms.length && !(await db.query(`SELECT 1 WHERE ${planner}`, [scope.institution, scope.account, scope.role])).rowCount) return null;
  const [sessions, bookings] = await Promise.all([
    db.query<SnapshotSession>(`SELECT s.room_id AS room,dense_rank() OVER (ORDER BY s.section_id)::int AS section,
        dense_rank() OVER (ORDER BY s.faculty_id)::int AS teacher,lower(s.slot) AS starts_at,upper(s.slot) AS ends_at,s.state,
        (SELECT count(*)::int FROM roster ro WHERE (ro.institution_id,ro.offering_id)=(s.institution_id,s.offering_id) AND ro.role='student' AND ro.ended_at IS NULL) AS students,
        ${busy("section_id")} AS section_clash,${busy("faculty_id")} AS teacher_clash,${busy("room_id")} AS room_clash,
        (s.state='draft' AND EXISTS (SELECT 1 FROM resource_booking b WHERE b.institution_id=s.institution_id AND b.resource_id=s.room_id
          AND b.state='confirmed' AND b.slot && s.slot)) AS booking_clash
      FROM class_session s WHERE s.institution_id=$1 AND s.state IN ('draft','published','conducted') AND s.slot <@ ${span} AND ${planner}
      ORDER BY lower(s.slot),s.id LIMIT 2000`, args),
    db.query<{ room: string; starts_at: Date; ends_at: Date }>(`SELECT b.resource_id AS room,lower(b.slot) AS starts_at,upper(b.slot) AS ends_at
      FROM resource_booking b WHERE b.institution_id=$1 AND b.state='confirmed' AND b.slot && ${span} AND ${planner}
      ORDER BY lower(b.slot) LIMIT 2000`, args)]);
  return { rooms, sessions: sessions.rows, bookings: bookings.rows };
}
