CREATE TABLE transport_occupancy (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL,
  rider_count smallint NOT NULL CHECK (rider_count BETWEEN 0 AND 600),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recorded_by text NOT NULL REFERENCES "user",
  supersedes uuid,
  correction_reason text,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,trip_id,id),
  FOREIGN KEY (institution_id,trip_id) REFERENCES transport_trip(institution_id,id),
  FOREIGN KEY (institution_id,trip_id,supersedes) REFERENCES transport_occupancy(institution_id,trip_id,id),
  CHECK ((supersedes IS NULL) = (correction_reason IS NULL)),
  CHECK (correction_reason IS NULL OR length(btrim(correction_reason)) BETWEEN 1 AND 160),
  CHECK (observed_at <= recorded_at)
);
CREATE INDEX transport_occupancy_latest ON transport_occupancy(institution_id,trip_id,recorded_at DESC,id DESC);
GRANT SELECT,INSERT ON transport_occupancy TO nexus_app;
