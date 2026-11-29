-- TR-026 / TO-004: versioned emergency information and the dated trip's conductor.
CREATE TABLE transport_emergency_guidance (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  procedure text NOT NULL CHECK (length(btrim(procedure)) BETWEEN 1 AND 1600),
  channel text NOT NULL CHECK (channel IN ('in_app','transport_desk')),
  proposed_by text NOT NULL REFERENCES "user",
  proposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_by text REFERENCES "user",
  approved_at timestamptz,
  retired_at timestamptz,
  declined_by text REFERENCES "user",
  declined_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CHECK (approved_by IS DISTINCT FROM proposed_by),
  CHECK (retired_at IS NULL OR approved_at IS NOT NULL),
  CHECK ((declined_at IS NULL) = (declined_by IS NULL)),
  CHECK (declined_at IS NULL OR (approved_at IS NULL AND declined_by IS DISTINCT FROM proposed_by))
);
CREATE UNIQUE INDEX transport_emergency_pending ON transport_emergency_guidance (institution_id) WHERE approved_at IS NULL AND declined_at IS NULL;
CREATE UNIQUE INDEX transport_emergency_current ON transport_emergency_guidance (institution_id) WHERE approved_at IS NOT NULL AND retired_at IS NULL;
GRANT SELECT, INSERT ON transport_emergency_guidance TO nexus_app;
GRANT UPDATE (approved_by,approved_at,retired_at,declined_by,declined_at) ON transport_emergency_guidance TO nexus_app;
CREATE TABLE transport_trip_conductor (
  institution_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  conductor_id text REFERENCES "user",
  assigned_by text NOT NULL REFERENCES "user",
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,trip_id),
  FOREIGN KEY (institution_id,trip_id) REFERENCES transport_trip
);
GRANT SELECT, INSERT ON transport_trip_conductor TO nexus_app;
GRANT UPDATE (conductor_id,assigned_by,assigned_at) ON transport_trip_conductor TO nexus_app;


-- TO-012: keep the existing repair constraint; allow independently verified resolved transport cases.
ALTER TABLE case_record
  DROP CONSTRAINT case_record_confirmed,
  ADD CONSTRAINT case_record_confirmed CHECK (confirmed_at IS NULL OR
    (state='resolved' AND kind IN ('facility','transport_incident') AND (kind='facility' OR assigned_to IS DISTINCT FROM opened_by)));
