import { z } from "zod";
import { db } from "./db";
import { busySourcesFor } from "./sports";
import type { Scope } from "./scope";

export const availabilityHours = Array.from({ length: 16 }, (_, i) => 6 + i); // 6 am to 10 pm

/** Design Bible p23 availability grid: every registered sports venue against each hour of one day (college time), busy when
 * anything that blocks a booking overlaps that hour (same sources as sportVenueAvailability). Free/busy only, never who or
 * why. For any active member of the college, like the single-venue check. */
export async function sportVenueGrid(scope: Scope, rawDay: unknown) {
  const { rows } = await db.query<{ id: string; name: string; day: string; busy: boolean[] }>(`
    WITH chosen AS (SELECT i.timezone,COALESCE($4::date,(clock_timestamp() AT TIME ZONE i.timezone)::date) AS day FROM institution i WHERE i.id=$1)
    SELECT r.id,r.name,c.day::text AS day,ARRAY(
      SELECT EXISTS (SELECT 1 FROM (${busySourcesFor("r.id")}) occupancy
        WHERE occupancy.slot && tstzrange((c.day+make_interval(hours=>h))::timestamp AT TIME ZONE c.timezone,(c.day+make_interval(hours=>h+1))::timestamp AT TIME ZONE c.timezone))
      FROM unnest($5::int[]) AS h ORDER BY h) AS busy
    FROM sport_venue v JOIN campus_resource r ON (r.institution_id,r.id)=(v.institution_id,v.resource_id) AND r.kind='room' CROSS JOIN chosen c
    WHERE v.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY r.name,r.id LIMIT 30`,
  [scope.institution, scope.account, scope.role, z.iso.date().safeParse(rawDay).data ?? null, availabilityHours]);
  return { day: rows[0]?.day ?? null, venues: rows.map(({ id, name, busy }) => ({ id, name, busy })) };
}
