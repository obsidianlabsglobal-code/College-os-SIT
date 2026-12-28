/** SQL: trip `t` is one nobody has acted on yet: not started, no driver check, no notice, no rider or replacement tied to it. */
export const untouchedTrip = `(t.state='scheduled' AND t.started_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM transport_driver_check k WHERE (k.institution_id,k.trip_id)=(t.institution_id,t.id))
  AND NOT EXISTS (SELECT 1 FROM transport_disruption k WHERE (k.institution_id,k.trip_id)=(t.institution_id,t.id))
  AND NOT EXISTS (SELECT 1 FROM transport_replacement k WHERE (k.institution_id,k.replacement_trip_id)=(t.institution_id,t.id))
  AND NOT EXISTS (SELECT 1 FROM transport_trip_rider k WHERE (k.institution_id,k.trip_id)=(t.institution_id,t.id)))`;
