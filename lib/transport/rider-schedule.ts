import {db} from "../db";
import type {Scope} from "../scope";
import {accountInActiveDepartmentSql} from "../active-departments";
import {transportMemberSql} from "./catalog";

export async function upcomingRiderTrips(s:Scope){
  if(s.role!=="student")return [];
  return (await db.query<{id:string;day:string;stop:string;destination:string;direction:"inbound"|"outbound";
    pickup_at:string;arrival_at:string;mode:"simulated"|"live";state:"scheduled"|"cancelled"}>(`
    SELECT t.id,to_char(t.service_on,'YYYY-MM-DD') AS day,x.label AS stop,z.label AS destination,r.direction,t.mode,t.state,
      to_char((t.scheduled_departure_at+make_interval(mins=>x.arrival_offset_min::int)) AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS pickup_at,
      to_char((t.scheduled_departure_at+make_interval(mins=>z.arrival_offset_min::int)) AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS arrival_at
    FROM transport_route_choice p JOIN transport_trip t ON (t.institution_id,t.route_id)=(p.institution_id,p.route_id)
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    JOIN transport_route_stop x ON (x.institution_id,x.route_id,x.revision,x.stop_id)=(t.institution_id,t.route_id,t.revision,p.stop_id)
    JOIN LATERAL (SELECT label,arrival_offset_min FROM transport_route_stop z
      WHERE (z.institution_id,z.route_id,z.revision)=(t.institution_id,t.route_id,t.revision) ORDER BY z.stop_order DESC LIMIT 1) z ON true
    WHERE p.institution_id=$1 AND p.student_id=$2 AND r.active
      AND (t.mode='simulated' OR $3::boolean)
      AND t.service_on BETWEEN (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AND (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date+14
      AND (t.state='scheduled' OR (t.state='cancelled' AND EXISTS (
        SELECT 1 FROM transport_disruption d JOIN transport_disruption_receipt b ON (b.institution_id,b.disruption_id)=(d.institution_id,d.id)
        WHERE (d.institution_id,d.trip_id)=(t.institution_id,t.id) AND d.kind='trip_cancelled' AND b.student_id=$2)))
      AND EXISTS (${transportMemberSql("$2","'student'")}) AND ${accountInActiveDepartmentSql("$2")}
    ORDER BY t.service_on,t.scheduled_departure_at,t.id LIMIT 12`,[s.institution,s.account,process.env.NEXUS_TRANSPORT_LIVE_ENABLED==="true"])).rows;
}
