-- OP-017: resource use with documented provenance. The office records a month's reading for one building (a room location, or the
-- whole campus) and one resource — electricity in kWh, water in kL, fuel in litres or waste in kg — with where the figure comes from
-- (a meter reading, utility bill, delivery note or weighing record, its reference and date) and who recorded it. A correction is a
-- new version with a reason; earlier versions are never changed. Reports sum the latest version of each entry and list its sources.
CREATE TABLE resource_entry (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  building text NOT NULL CHECK (length(btrim(building)) BETWEEN 1 AND 120),
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  resource text NOT NULL CHECK (resource IN ('electricity','water','fuel','waste')),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX resource_entry_month ON resource_entry (institution_id,month,building,resource);

CREATE TABLE resource_entry_version (
  institution_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  quantity numeric(12,2) NOT NULL CHECK (quantity >= 0),
  source_kind text NOT NULL CHECK (source_kind IN ('meter','bill','delivery','weighing')),
  source_ref text NOT NULL CHECK (length(btrim(source_ref)) BETWEEN 1 AND 120),
  read_on date NOT NULL,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,entry_id,version),
  FOREIGN KEY (institution_id,entry_id) REFERENCES resource_entry,
  CHECK ((version = 1) = (reason IS NULL))
);

GRANT SELECT, INSERT ON resource_entry, resource_entry_version TO nexus_app;
