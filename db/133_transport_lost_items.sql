CREATE TABLE transport_lost_item (
  institution_id uuid NOT NULL,
  trip_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  opened_by text NOT NULL REFERENCES "user",
  kind text NOT NULL CHECK (kind IN ('lost','found')),
  category text NOT NULL CHECK (category IN ('bag','electronics','clothing','documents','other')),
  details text NOT NULL CHECK (length(btrim(details)) BETWEEN 3 AND 300),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  closed_at timestamptz,
  closed_by text REFERENCES "user",
  match_id uuid,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,trip_id,id),
  FOREIGN KEY (institution_id,trip_id) REFERENCES transport_trip(institution_id,id),
  FOREIGN KEY (institution_id,trip_id,match_id) REFERENCES transport_lost_item(institution_id,trip_id,id),
  CHECK ((closed_at IS NULL)=(closed_by IS NULL)),
  CHECK (match_id IS NULL OR (match_id<>id AND closed_at IS NOT NULL))
);
CREATE INDEX transport_lost_item_trips ON transport_lost_item(institution_id,trip_id,category,kind);
GRANT SELECT,INSERT ON transport_lost_item TO nexus_app;
GRANT UPDATE (closed_at,closed_by,match_id) ON transport_lost_item TO nexus_app;
