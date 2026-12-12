import type {Scope} from "../scope";
import {db} from "../db";
import {transportMemberSql} from "./catalog";

// Read-only views for the transport office and principal (Design Bible p25): the fleet table, a repair timeline and
// a 30-day final-stop punctuality trend. Nothing here writes, and nothing reads positions, riders or drivers.

export type FleetRow={id:string;label:string;seats:number|null;permitted:number|null;active:boolean;open_repairs:number;
  last_service:string|null;upcoming:number;devices:number};
/** Transport office: every bus with its seats, permitted riders, open repairs, last recorded service and trips still to run. */
export async function officeFleetTable(s:Scope){
  if(s.role!=="transport")return [];
  return (await db.query<FleetRow>(`SELECT v.id,v.label,v.seat_capacity AS seats,v.permitted_capacity AS permitted,v.active,
      (SELECT count(*) FROM transport_maintenance m WHERE (m.institution_id,m.vehicle_id)=(v.institution_id,v.id) AND m.cleared_at IS NULL)::int AS open_repairs,
      (SELECT to_char(max(m.service_on),'YYYY-MM-DD') FROM transport_maintenance m WHERE (m.institution_id,m.vehicle_id)=(v.institution_id,v.id)) AS last_service,
      (SELECT count(*) FROM transport_trip t WHERE (t.institution_id,t.vehicle_id)=(v.institution_id,v.id) AND t.state IN ('scheduled','active')
        AND t.service_on>=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date)::int AS upcoming,
      (SELECT count(*) FROM transport_boarding_device d WHERE (d.institution_id,d.vehicle_id)=(v.institution_id,v.id) AND d.revoked_at IS NULL)::int AS devices
    FROM transport_vehicle v WHERE v.institution_id=$1 AND EXISTS (${transportMemberSql("$2","'transport'")})
    ORDER BY v.active DESC,v.label LIMIT 100`,[s.institution,s.account])).rows;
}

export type RepairRow={id:string;vehicle:string;summary:string;recorded_at:string;service_on:string|null;cleared_at:string|null};
/** Transport office: maintenance records opened in the last `days` days, or still open, with when each was logged, serviced and cleared. */
export async function officeRepairTimeline(s:Scope,days=90){
  if(s.role!=="transport"||!Number.isInteger(days)||days<1||days>365)return [];
  return (await db.query<RepairRow>(`SELECT m.id,v.label AS vehicle,m.summary,to_char(m.recorded_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS recorded_at,
      to_char(m.service_on,'YYYY-MM-DD') AS service_on,to_char(m.cleared_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS cleared_at
    FROM transport_maintenance m JOIN transport_vehicle v ON (v.institution_id,v.id)=(m.institution_id,m.vehicle_id)
    WHERE m.institution_id=$1 AND (m.cleared_at IS NULL OR m.recorded_at>=clock_timestamp()-make_interval(days=>$3::int))
      AND EXISTS (${transportMemberSql("$2","'transport'")})
    ORDER BY m.recorded_at DESC,m.id LIMIT 40`,[s.institution,s.account,days])).rows;
}

export type PunctualityDay={mode:"live"|"simulated";day:string;samples:number;on_time:number;late_minutes:number|null};
/**
 * Transport office and principal: per service day of the last 30 days, completed trips whose final-stop arrival was
 * confirmed by staff, how many arrived by the scheduled time, and the average minutes late of the late ones. Same rule as
 * the command centre's 30-day count; live trips only unless live tracking is off for the viewer's institution.
 */
export async function punctualityTrend(s:Scope){
  if(s.role!=="transport"&&s.role!=="principal")return [];
  return (await db.query<PunctualityDay>(`WITH arrivals AS (
      SELECT t.mode,to_char(t.service_on,'YYYY-MM-DD') AS day,
        extract(epoch FROM a.recorded_at-(t.scheduled_departure_at+make_interval(mins=>last_stop.arrival_offset_min::int)))/60 AS late
      FROM transport_trip t
      JOIN LATERAL (SELECT x.stop_id,x.arrival_offset_min FROM transport_route_stop x
        WHERE (x.institution_id,x.route_id,x.revision)=(t.institution_id,t.route_id,t.revision) ORDER BY x.stop_order DESC LIMIT 1) last_stop ON true
      JOIN transport_stop_event a ON (a.institution_id,a.trip_id,a.stop_id)=(t.institution_id,t.id,last_stop.stop_id) AND a.event_kind='arrival'
      WHERE t.institution_id=$1 AND t.state='completed' AND a.recorded_at>=clock_timestamp()-interval '30 days'
        AND ($4::boolean OR t.mode='simulated') AND EXISTS (${transportMemberSql("$2","$3")}))
    SELECT mode,day,count(*)::int AS samples,count(*) FILTER (WHERE late<=0)::int AS on_time,
      round(avg(late) FILTER (WHERE late>0))::int AS late_minutes
    FROM arrivals GROUP BY mode,day ORDER BY mode,day`,
    [s.institution,s.account,s.role,process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true"])).rows;
}
