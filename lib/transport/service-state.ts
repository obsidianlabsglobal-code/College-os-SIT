// Trip state is recorded by the office/driver; operational overlays come from pre-trip
// checks and open disruptions. A safety pause takes precedence over ordinary delay.
export type RecordedTripState = "scheduled" | "active" | "completed" | "cancelled";
export type TripServiceState = RecordedTripState | "preparing" | "paused" | "delayed";

// Use only the server-owned alias of a transport_trip row in static SQL.
export function tripServiceStateSql(t: "t") {
  return `CASE
    WHEN ${t}.state='scheduled' AND EXISTS (SELECT 1 FROM transport_driver_check c
      WHERE (c.institution_id,c.trip_id)=(${t}.institution_id,${t}.id)) THEN 'preparing'
    WHEN ${t}.state='active' AND EXISTS (SELECT 1 FROM transport_disruption d
      WHERE (d.institution_id,d.trip_id)=(${t}.institution_id,${t}.id) AND d.state='open'
        AND d.kind IN ('breakdown','puncture','accident_injury','accident_no_injuries')) THEN 'paused'
    WHEN ${t}.state='active' AND EXISTS (SELECT 1 FROM transport_disruption d
      WHERE (d.institution_id,d.trip_id)=(${t}.institution_id,${t}.id) AND d.state='open'
        AND d.kind IN ('heavy_traffic','road_block','weather_flooding','driver_delayed','fuel','route_diverted')) THEN 'delayed'
    ELSE ${t}.state END`;
}
