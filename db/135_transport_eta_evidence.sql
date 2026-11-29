-- One prospective, short-horizon ETA per dated trip and stop. No location or rider data.
CREATE TABLE transport_stop_forecast (
  institution_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  route_id uuid NOT NULL,
  revision smallint NOT NULL,
  stop_id uuid NOT NULL,
  forecast_at timestamptz NOT NULL,
  expected_at timestamptz NOT NULL,
  PRIMARY KEY (institution_id,trip_id,stop_id),
  FOREIGN KEY (institution_id,trip_id,route_id,revision)
    REFERENCES transport_trip(institution_id,id,route_id,revision) ON DELETE CASCADE,
  FOREIGN KEY (institution_id,route_id,revision,stop_id) REFERENCES transport_route_stop,
  CHECK (expected_at > forecast_at AND expected_at <= forecast_at + interval '5 minutes')
);
GRANT SELECT, INSERT ON transport_stop_forecast TO nexus_app;
