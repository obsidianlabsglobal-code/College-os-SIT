import { db } from "./db";
import type { Scope } from "./scope";

// Design Bible row 364 (campus twin). The college records no floor plans, buildings or floor numbers: each room has a
// name, a free-text location, a type and seats. So rooms are grouped by their recorded location. "In use now" and the
// next change come from today's timetable (published or conducted classes) and approved bookings only — exactly what the
// room check (busyTimes) already shows any current member. Never who booked a room, why, or which class it is.

export type TwinRoom = { id: string; name: string; location: string; room_type: string | null; seats: number | null;
  busy: "class" | "booked" | null; until: Date | null; next: Date | null; taken_today: number };

export async function campusTwin(scope: Scope): Promise<TwinRoom[]> {
  return (await db.query<TwinRoom>(`WITH today AS (
      SELECT tstzrange(clock_timestamp(),(date_trunc('day',clock_timestamp() AT TIME ZONE i.timezone)+interval '1 day') AT TIME ZONE i.timezone) AS rest,
        tstzrange(date_trunc('day',clock_timestamp() AT TIME ZONE i.timezone) AT TIME ZONE i.timezone,
          (date_trunc('day',clock_timestamp() AT TIME ZONE i.timezone)+interval '1 day') AT TIME ZONE i.timezone) AS span
      FROM institution i WHERE i.id=$1
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)),
    taken AS (
      SELECT s.room_id AS room,s.slot,'class' AS kind FROM class_session s,today
        WHERE s.institution_id=$1 AND s.room_id IS NOT NULL AND s.state IN ('published','conducted') AND s.slot && today.span
      UNION ALL
      SELECT b.resource_id,b.slot,'booked' FROM facility_booking b,today
        WHERE b.institution_id=$1 AND b.state='approved' AND b.slot && today.span)
    SELECT r.id,r.name,r.location,r.room_type,r.capacity AS seats,
      (SELECT t.kind FROM taken t WHERE t.room=r.id AND t.slot @> clock_timestamp() ORDER BY t.kind LIMIT 1) AS busy,
      (SELECT max(upper(t.slot)) FROM taken t WHERE t.room=r.id AND t.slot @> clock_timestamp()) AS until,
      (SELECT min(lower(t.slot)) FROM taken t,today WHERE t.room=r.id AND lower(t.slot)>clock_timestamp() AND today.rest @> lower(t.slot)) AS next,
      (SELECT count(*)::int FROM taken t WHERE t.room=r.id) AS taken_today
    FROM campus_resource r,today WHERE r.institution_id=$1 AND r.kind='room'
    ORDER BY r.location,r.name,r.id LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}
