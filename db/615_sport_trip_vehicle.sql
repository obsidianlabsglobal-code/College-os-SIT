-- SP-014: when the sports office approves a fixture trip it assigns one of the college's own vehicles. A vehicle can
-- serve only one approved sports trip at a time. The transport lane's tables are read, never changed.
CREATE TABLE sport_trip_vehicle (
  institution_id uuid NOT NULL,
  travel_id uuid NOT NULL,
  vehicle_id uuid NOT NULL,
  journey tstzrange NOT NULL CHECK (NOT isempty(journey) AND NOT lower_inf(journey) AND NOT upper_inf(journey)),
  assigned_by text NOT NULL REFERENCES "user",
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,travel_id),
  FOREIGN KEY (institution_id,travel_id) REFERENCES sport_travel_request,
  FOREIGN KEY (institution_id,vehicle_id) REFERENCES transport_vehicle,
  EXCLUDE USING gist (institution_id WITH =,vehicle_id WITH =,journey WITH &&)
);
GRANT SELECT, INSERT ON sport_trip_vehicle TO nexus_app;
