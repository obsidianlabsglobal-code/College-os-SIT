-- These records are explicit office observations. GPS projections cannot write them.
CREATE TABLE transport_stop_event (
  institution_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  route_id uuid NOT NULL,
  revision smallint NOT NULL,
  stop_id uuid NOT NULL,
  event_kind text NOT NULL CHECK (event_kind IN ('arrival','departure')),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by text NOT NULL REFERENCES "user",
  PRIMARY KEY (institution_id,trip_id,stop_id,event_kind),
  FOREIGN KEY (institution_id,trip_id,route_id,revision) REFERENCES transport_trip(institution_id,id,route_id,revision),
  FOREIGN KEY (institution_id,route_id,revision,stop_id) REFERENCES transport_route_stop
);
GRANT SELECT,INSERT ON transport_stop_event TO nexus_app;
