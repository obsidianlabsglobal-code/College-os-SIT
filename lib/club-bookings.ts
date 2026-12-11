import { db } from "./db";
import type { Scope } from "./scope";

/** Design Bible p22 booking calendar: requested and confirmed bookings over the next seven days of the college's calendar,
 * for the resources the caller is a current custodian of (the same scope as the custodian queue in resource-views). */
export async function custodianWeek(scope: Scope) {
  const { rows } = await db.query<{ id: string; resource_id: string; resource: string; state: "requested" | "confirmed"; starts: Date; ends: Date; day: string; timezone: string }>(`
    WITH week AS (SELECT i.timezone,(clock_timestamp() AT TIME ZONE i.timezone)::date AS first FROM institution i WHERE i.id=$1)
    SELECT b.id,b.resource_id,r.name AS resource,b.state,lower(b.slot) AS starts,upper(b.slot) AS ends,w.timezone,
      to_char(lower(b.slot) AT TIME ZONE w.timezone,'YYYY-MM-DD') AS day
    FROM resource_booking b JOIN campus_resource r ON (r.institution_id,r.id)=(b.institution_id,b.resource_id) CROSS JOIN week w
    WHERE b.institution_id=$1 AND b.state IN ('requested','confirmed')
      AND lower(b.slot) >= w.first::timestamp AT TIME ZONE w.timezone AND lower(b.slot) < (w.first+7)::timestamp AT TIME ZONE w.timezone
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM resource_custodian g WHERE (g.institution_id,g.resource_id,g.account_id)=(b.institution_id,b.resource_id,$2)
        AND g.revoked_at IS NULL AND g.starts_at<=clock_timestamp() AND g.ends_at>clock_timestamp())
    ORDER BY r.name,lower(b.slot),b.id LIMIT 300`, [scope.institution, scope.account, scope.role]);
  return rows;
}
