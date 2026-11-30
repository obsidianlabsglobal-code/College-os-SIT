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

// AGHD-003: up to three alternative times for each clashing draft the HOD can see, found deterministically. Same length,
// weekdays from the draft's own day for 7 days, starts every 30 minutes from 9 AM with the end by 5 PM (institution time).
// A candidate is kept only when the section (or batch), teacher and room are free of published, held and other draft
// classes and the room has no confirmed or approved booking. Read-only: the office still moves and publishes the draft.
// shortcut: alternatives for two drafts are checked separately and may overlap each other; upgrade if the office asks for a whole-week solver.
export type DraftAlternative = { draft: string; starts_at: Date; ends_at: Date };
export async function draftAlternatives(scope: Scope, drafts: string[]): Promise<DraftAlternative[]> {
  if (scope.role !== "hod" || !drafts.length) return [];
  const free = (column: string, extra = "") => `NOT EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.${column}=d.${column}
    AND x.id<>d.id AND x.state IN ('published','conducted','draft') AND x.slot && c.slot${extra})`;
  return (await db.query<DraftAlternative>(`WITH d AS (
      SELECT s.id,s.section_id,s.section_span,s.faculty_id,s.room_id,s.slot,i.timezone,(lower(s.slot) AT TIME ZONE i.timezone)::date AS local_day,upper(s.slot)-lower(s.slot) AS len
      FROM class_session s JOIN institution i ON i.id=s.institution_id
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course co ON (co.institution_id,co.id)=(o.institution_id,o.course_id)
      JOIN membership h ON h.institution_id=s.institution_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL AND h.department_id=co.department_id
      WHERE s.institution_id=$1 AND s.id=ANY($3::uuid[]) AND s.state='draft'
    ), c AS (
      SELECT d.id,n,m,tstzrange(((d.local_day+n)+make_interval(mins=>m)) AT TIME ZONE d.timezone,((d.local_day+n)+make_interval(mins=>m)+d.len) AT TIME ZONE d.timezone,'[)') AS slot
      FROM d CROSS JOIN generate_series(0,6) n CROSS JOIN generate_series(540,990,30) m
      WHERE extract(isodow FROM d.local_day+n) < 6 AND make_interval(mins=>m)+d.len <= interval '17 hours'
    ), ok AS (
      SELECT c.id,c.slot,row_number() OVER (PARTITION BY c.id ORDER BY c.n,c.m) AS rank FROM c JOIN d ON d.id=c.id
      WHERE lower(c.slot) > clock_timestamp() AND NOT (c.slot && d.slot)
        AND ${free("section_id", " AND x.section_span && d.section_span")} AND ${free("faculty_id")} AND ${free("room_id")}
        AND NOT EXISTS (SELECT 1 FROM resource_booking b WHERE b.institution_id=$1 AND b.resource_id=d.room_id AND b.state='confirmed' AND b.slot && c.slot)
        AND NOT EXISTS (SELECT 1 FROM facility_booking b WHERE b.institution_id=$1 AND b.resource_id=d.room_id AND b.state='approved' AND b.slot && c.slot)
    )
    SELECT id AS draft,lower(slot) AS starts_at,upper(slot) AS ends_at FROM ok WHERE rank<=3 ORDER BY id,rank`,
  [scope.institution, scope.account, drafts.slice(0, 40)])).rows;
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
