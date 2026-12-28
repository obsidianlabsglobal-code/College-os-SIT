import { accountInActiveDepartmentSql } from "./active-departments";
import { db } from "./db";
import type { Scope } from "./scope";
import { transportMemberSql } from "./transport/catalog";

// A student's next bus, from whichever record the college has: the college's own bus list, or else the stop they picked on a published
// route. One query, one answer, for home, My academics and the ask box, so the three can never disagree.

export type RiderStop = {
  /** Their stop, as the record writes it. */ stop: string; /** The bus of the list, or the route. */ bus: string; /** Which record says so. */ from: "list" | "route";
  /** The next bus still to come: at their stop, or for the trip home when it leaves college. Null when the college has set no time. */
  next: { at: Date; home: boolean } | null;
  /** The next bus to college at their stop, also while the trip home is the next one. */ pickup: Date | null };

const zone = "'Asia/Kolkata'";
/** SQL: service `x` runs on day `d.day`: its weekday, no holiday (left out in `days`), and its trip of that day not cancelled. A service that
 * was retired still runs on the days its trips were left to run (lib/transport/retire-service.ts). */
const runs = `(x.active OR EXISTS (SELECT 1 FROM transport_trip t WHERE t.institution_id=x.institution_id AND t.schedule_id=x.id AND t.service_on=d.day
  AND t.mode='live' AND t.state IN ('scheduled','active'))) AND x.weekday=EXTRACT(ISODOW FROM d.day) AND NOT EXISTS (SELECT 1 FROM transport_trip t WHERE t.institution_id=x.institution_id
  AND t.schedule_id=x.id AND t.service_on=d.day AND t.state='cancelled')`;
/** SQL: route `r` is open to riders, and `x` one of its services as it is published now. */
const service = `r.active AND r.published_revision IS NOT NULL AND x.revision=r.published_revision`;

/** Null when no stop is chosen (or the chosen one was taken off the list). */
export async function riderStop(scope: Scope): Promise<RiderStop | null> {
  if (scope.role !== "student") return null;
  const { rows: [row] } = await db.query<{ stop: string; bus: string; from: "list" | "route"; next: { at: string; home: boolean } | null; pickup: string | null }>(`
    WITH me AS (SELECT 1 WHERE EXISTS (${transportMemberSql("$2", "'student'")})),
    days AS (SELECT d.day FROM (SELECT (clock_timestamp() AT TIME ZONE ${zone})::date+n AS day FROM generate_series(0,13) n) d
      WHERE NOT EXISTS (SELECT 1 FROM public.transport_holiday($1,d.day))),
    listed AS (SELECT b.code,b.route_id,b.return_route_id,s.label,s.pickup_time FROM me CROSS JOIN transport_bus_rider p
      JOIN transport_bus b ON (b.institution_id,b.id)=(p.institution_id,p.bus_id)
      JOIN transport_bus_stop s ON (s.institution_id,s.id)=(p.institution_id,p.stop_id) AND s.stop_order IS NOT NULL
      WHERE p.institution_id=$1 AND p.account_id=$2 AND p.active LIMIT 1),
    chosen AS (SELECT r.id,r.label AS route,r.direction,r.institution_id,t.label,t.arrival_offset_min AS minutes FROM me CROSS JOIN transport_route_choice p
      JOIN transport_route r ON (r.institution_id,r.id)=(p.institution_id,p.route_id) AND r.active
      JOIN transport_route_stop t ON (t.institution_id,t.route_id,t.revision,t.stop_id)=(r.institution_id,r.id,r.published_revision,p.stop_id)
      WHERE p.institution_id=$1 AND p.student_id=$2 AND NOT EXISTS (SELECT 1 FROM listed) AND ${accountInActiveDepartmentSql("$2")}),
    buses AS (
      -- The list's own pickup time: on the days the bus runs as a route, or Monday to Saturday while the office never made a weekly service for it.
      -- Once its services are retired, the time on the list promises no bus.
      SELECT false AS home,(d.day+l.pickup_time) AT TIME ZONE ${zone} AS at FROM listed l CROSS JOIN days d WHERE l.pickup_time IS NOT NULL
        AND CASE WHEN EXISTS (SELECT 1 FROM transport_schedule x WHERE x.institution_id=$1 AND x.route_id=l.route_id)
          THEN EXISTS (SELECT 1 FROM transport_schedule x WHERE x.institution_id=$1 AND x.route_id=l.route_id AND ${runs}) ELSE EXTRACT(ISODOW FROM d.day)<7 END
      UNION ALL SELECT true,(d.day+x.departure) AT TIME ZONE ${zone} FROM listed l JOIN transport_route r ON (r.institution_id,r.id)=($1,l.return_route_id)
        JOIN transport_schedule x ON (x.institution_id,x.route_id)=(r.institution_id,r.id) CROSS JOIN days d WHERE ${service} AND ${runs}
      -- A stop picked on a published route, and the same stop on the route's trip home.
      UNION ALL SELECT c.direction='outbound',(d.day+x.departure) AT TIME ZONE ${zone}+CASE WHEN c.direction='outbound' THEN interval '0' ELSE make_interval(mins=>c.minutes::int) END
        FROM chosen c JOIN transport_route r ON (r.institution_id,r.id)=(c.institution_id,c.id) JOIN transport_schedule x ON (x.institution_id,x.route_id)=(r.institution_id,r.id)
        CROSS JOIN days d WHERE ${service} AND ${runs})
    SELECT coalesce(l.label,c.label) AS stop,coalesce(l.code,c.route) AS bus,CASE WHEN l.label IS NULL THEN 'route' ELSE 'list' END AS "from",
      (SELECT json_build_object('at',b.at,'home',b.home) FROM buses b WHERE b.at>clock_timestamp() ORDER BY b.at LIMIT 1) AS next,
      (SELECT to_json(min(b.at)) FROM buses b WHERE b.at>clock_timestamp() AND NOT b.home) AS pickup
    FROM (SELECT 1) one LEFT JOIN listed l ON true LEFT JOIN LATERAL (SELECT c.label,c.route FROM chosen c ORDER BY c.direction='outbound',c.id LIMIT 1) c ON true
    WHERE l.label IS NOT NULL OR c.label IS NOT NULL`, [scope.institution, scope.account]);
  return row ? { ...row, next: row.next && { ...row.next, at: new Date(row.next.at) }, pickup: row.pickup ? new Date(row.pickup) : null } : null;
}
