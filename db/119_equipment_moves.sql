-- OP-005: the office moves a piece of equipment to a new location with a reason; every move keeps the old and new place.
CREATE TABLE equipment_move (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL,
  from_location text NOT NULL,
  to_location text NOT NULL CHECK (length(btrim(to_location)) BETWEEN 1 AND 120),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 300),
  moved_by text NOT NULL REFERENCES "user",
  moved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,resource_id) REFERENCES campus_resource,
  CHECK (from_location <> to_location)
);
CREATE INDEX equipment_move_recent ON equipment_move (institution_id,moved_at DESC);
GRANT SELECT, INSERT ON equipment_move TO nexus_app;
GRANT UPDATE (location) ON campus_resource TO nexus_app;
