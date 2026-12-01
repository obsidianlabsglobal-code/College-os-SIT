import type {Scope} from "../scope";
import {db} from "../db";
import {transportMemberSql} from "./catalog";
import {tripServiceStateSql} from "./service-state";

type Counts={scheduled:number;completed:number;cancelled:number;active:number;preparing:number;delayed:number;paused:number;receiving:number;stale:number;waiting:number;
  disruptions:number;overdue:number;service_samples:number;service_on_time:number;eta_ratings:number;eta_accurate:number;forecast_samples:number;forecast_mean_error_seconds:number|null};
type Mode="live"|"simulated";
type ActiveBus={vehicle:string;route:string;mode:Mode;signal:"receiving"|"stale"|"waiting";last_received:Date|null};
const access="EXISTS ("+transportMemberSql("$2","$3")+")";
const modeScope= "($4::boolean OR t.mode='simulated')";
export async function transportCommandCentre(s:Scope){
  if(s.role!=="transport"&&s.role!=="principal")return null;
  const args=[s.institution,s.account,s.role,process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true"];
  const counts=await db.query<Counts & {mode:Mode}>(`
    WITH current_trips AS (
      SELECT t.id,t.state,t.mode,${tripServiceStateSql("t")} AS service_state,
        CASE WHEN p.received_at IS NULL THEN 'waiting'
          WHEN least(p.received_at,p.observed_at)<clock_timestamp()-interval '90 seconds' THEN 'stale' ELSE 'receiving' END AS gps
      FROM transport_trip t
      LEFT JOIN transport_latest_position l ON (l.institution_id,l.trip_id)=(t.institution_id,t.id)
      LEFT JOIN transport_position p ON (p.institution_id,p.id)=(l.institution_id,l.position_id)
       AND NOT p.quarantined AND p.source=t.mode AND p.received_at>=clock_timestamp()-interval '7 days'
      WHERE t.institution_id=$1 AND ${modeScope} AND (t.state='active' OR t.service_on=(clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date)
    ), tickets AS (
      SELECT t.mode,count(*)::int AS disputes,count(*) FILTER (WHERE d.update_by<=clock_timestamp())::int AS overdue
      FROM transport_disruption d JOIN transport_trip t ON (t.institution_id,t.id)=(d.institution_id,d.trip_id)
      WHERE d.institution_id=$1 AND d.state='open' AND ${modeScope} GROUP BY t.mode
    ), ratings AS (
      SELECT t.mode,count(*)::int AS n,count(*) FILTER (WHERE f.accurate)::int AS accurate
      FROM transport_eta_feedback f JOIN transport_trip t ON (t.institution_id,t.id)=(f.institution_id,f.trip_id)
      WHERE f.institution_id=$1 AND f.created_at>=clock_timestamp()-interval '30 days' AND ${modeScope} GROUP BY t.mode
    ), service AS (
      SELECT t.mode,count(*)::int AS samples,
        count(*) FILTER (WHERE a.recorded_at<=t.scheduled_departure_at+make_interval(mins=>last_stop.arrival_offset_min::int))::int AS on_time
      FROM transport_trip t
      JOIN LATERAL (
        SELECT s.stop_id,s.arrival_offset_min FROM transport_route_stop s
        WHERE (s.institution_id,s.route_id,s.revision)=(t.institution_id,t.route_id,t.revision)
        ORDER BY s.stop_order DESC LIMIT 1
      ) last_stop ON true
      JOIN transport_stop_event a ON (a.institution_id,a.trip_id,a.stop_id)=(t.institution_id,t.id,last_stop.stop_id)
        AND a.event_kind='arrival'
      WHERE t.institution_id=$1 AND t.state='completed' AND a.recorded_at>=clock_timestamp()-interval '30 days'
        AND ${modeScope} GROUP BY t.mode
    ), measured AS (
      SELECT t.mode,count(*)::int AS samples,
        round(avg(abs(extract(epoch FROM (a.recorded_at-f.expected_at)))))::int AS mean_error_seconds
      FROM transport_stop_forecast f
      JOIN transport_trip t ON (t.institution_id,t.id)=(f.institution_id,f.trip_id)
      JOIN transport_stop_event a ON (a.institution_id,a.trip_id,a.stop_id)=(f.institution_id,f.trip_id,f.stop_id)
        AND a.event_kind='arrival' AND a.recorded_at>=f.forecast_at
      WHERE f.institution_id=$1 AND a.recorded_at>=clock_timestamp()-interval '30 days'
        AND ${modeScope} GROUP BY t.mode
    )
    SELECT m.mode,
      count(t.id) FILTER (WHERE t.state='scheduled')::int AS scheduled,
      count(t.id) FILTER (WHERE t.state='completed')::int AS completed,
      count(t.id) FILTER (WHERE t.state='cancelled')::int AS cancelled,
      count(t.id) FILTER (WHERE t.state='active')::int AS active,
      count(t.id) FILTER (WHERE t.service_state='preparing')::int AS preparing,
      count(t.id) FILTER (WHERE t.service_state='delayed')::int AS delayed,
      count(t.id) FILTER (WHERE t.service_state='paused')::int AS paused,
      count(t.id) FILTER (WHERE t.state='active' AND t.gps='receiving')::int AS receiving,
      count(t.id) FILTER (WHERE t.state='active' AND t.gps='stale')::int AS stale,
      count(t.id) FILTER (WHERE t.state='active' AND t.gps='waiting')::int AS waiting,
      COALESCE(d.disputes,0) AS disruptions,COALESCE(d.overdue,0) AS overdue,
      COALESCE(r.n,0) AS eta_ratings,COALESCE(r.accurate,0) AS eta_accurate,COALESCE(x.samples,0) AS forecast_samples,
      x.mean_error_seconds AS forecast_mean_error_seconds,
      COALESCE(y.samples,0) AS service_samples,COALESCE(y.on_time,0) AS service_on_time
    FROM (VALUES ('live'),('simulated')) m(mode)
    LEFT JOIN current_trips t ON t.mode=m.mode LEFT JOIN tickets d ON d.mode=m.mode LEFT JOIN ratings r ON r.mode=m.mode
    LEFT JOIN measured x ON x.mode=m.mode LEFT JOIN service y ON y.mode=m.mode
    WHERE ${access}
    GROUP BY m.mode,d.disputes,d.overdue,r.n,r.accurate,x.samples,x.mean_error_seconds,y.samples,y.on_time ORDER BY m.mode`,args);
  if(!counts.rowCount)return null;
  const buses=s.role==="transport"?(await db.query<ActiveBus>(`
    SELECT v.label AS vehicle,r.label AS route,t.mode,p.received_at AS last_received,
      CASE WHEN p.received_at IS NULL THEN 'waiting'
        WHEN least(p.received_at,p.observed_at)<clock_timestamp()-interval '90 seconds' THEN 'stale' ELSE 'receiving' END AS signal
    FROM transport_trip t JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    LEFT JOIN transport_latest_position l ON (l.institution_id,l.trip_id)=(t.institution_id,t.id)
    LEFT JOIN transport_position p ON (p.institution_id,p.id)=(l.institution_id,l.position_id)
      AND NOT p.quarantined AND p.source=t.mode AND p.received_at>=clock_timestamp()-interval '7 days'
    WHERE t.institution_id=$1 AND t.state='active' AND ${access} AND ${modeScope} ORDER BY t.mode,v.label LIMIT 60`,args)).rows:[];
  return {liveEnabled:args[3]===true,counts:counts.rows,buses};
}
