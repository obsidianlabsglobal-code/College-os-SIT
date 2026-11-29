import type {PoolClient} from "pg";

// The caller locks the replacement trip first. Consider its seats (not standing limit) and reserve a seat
// for each intended rider even if they have not checked in yet.
export function replacementAvailableSql(trip:string, stop:string, incident:string){
  return `(t.seats_at_start IS NOT NULL AND t.seats_at_start >=
    GREATEST(
      (SELECT count(*) FROM transport_trip_rider p WHERE (p.institution_id,p.trip_id)=(t.institution_id,t.id) AND p.released_at IS NULL),
      COALESCE((SELECT o.rider_count FROM transport_occupancy o WHERE (o.institution_id,o.trip_id)=(t.institution_id,t.id)
        ORDER BY o.recorded_at DESC,o.id DESC LIMIT 1),0)
    ) + (SELECT count(DISTINCT u.student_id) FROM transport_disruption_receipt u
        WHERE u.institution_id=t.institution_id AND (u.disruption_id=${incident} OR EXISTS (
          SELECT 1 FROM transport_replacement a JOIN transport_disruption d ON (d.institution_id,d.id)=(a.institution_id,a.disruption_id)
          WHERE a.institution_id=u.institution_id AND a.disruption_id=u.disruption_id AND a.replacement_trip_id=${trip}
            AND a.confirmed_at IS NOT NULL AND d.state='open')))
    AND NOT EXISTS (SELECT 1 FROM transport_stop_event e WHERE (e.institution_id,e.trip_id)=(t.institution_id,t.id) AND e.stop_id=${stop}))`;
}

export async function confirmedReplacement(c:PoolClient,inst:string,incident:string,mode:string){
  return (await c.query<{stop:string;route:string;route_id:string}>(`
    SELECT s.label AS stop,r.label AS route,r.id AS route_id FROM transport_replacement a
    JOIN transport_trip t ON (t.institution_id,t.id)=(a.institution_id,a.replacement_trip_id)
    JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id)
    JOIN transport_route_stop s ON (s.institution_id,s.route_id,s.revision,s.stop_id)=(a.institution_id,a.route_id,a.revision,a.stop_id)
    WHERE a.institution_id=$1 AND a.disruption_id=$2 AND t.mode=$3 AND t.state='active' AND a.confirmed_at IS NOT NULL
    AND ${replacementAvailableSql("t.id","a.stop_id","$2")} FOR UPDATE OF t`,[inst,incident,mode])).rows[0]??null;
}
