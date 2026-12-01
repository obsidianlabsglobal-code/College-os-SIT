-- ID-012: approved imports and reconciliation with outside systems.
-- (a) Each roster import records where its list came from and who in the college authorized it. Older previews keep NULL;
--     the service requires both for every new preview.
ALTER TABLE roster_import
  ADD COLUMN source_system text CHECK (source_system IS NULL OR length(btrim(source_system)) BETWEEN 2 AND 120),
  ADD COLUMN authorized_by text CHECK (authorized_by IS NULL OR length(btrim(authorized_by)) BETWEEN 2 AND 120),
  ADD CONSTRAINT roster_import_source_pair CHECK ((source_system IS NULL) = (authorized_by IS NULL));

-- (b) Read-and-report reconciliation: the office compares an outside system's student list with the college's active
--     students. Nothing is applied to any student. Counts are stored with the run; per-row outcomes keep only what the
--     office needs to act: the matched account, and the outside list's values only where NEXUS has no match or differs.
CREATE TABLE import_reconciliation (
  institution_id uuid REFERENCES institution NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  source_system text NOT NULL CHECK (length(btrim(source_system)) BETWEEN 2 AND 120),
  authorized_by text NOT NULL CHECK (length(btrim(authorized_by)) BETWEEN 2 AND 120),
  run_by text NOT NULL REFERENCES "user",
  run_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outside_rows integer NOT NULL CHECK (outside_rows BETWEEN 1 AND 400),
  matched integer NOT NULL CHECK (matched >= 0),
  differs integer NOT NULL CHECK (differs >= 0),
  only_outside integer NOT NULL CHECK (only_outside >= 0),
  only_nexus integer NOT NULL CHECK (only_nexus >= 0),
  PRIMARY KEY (institution_id,id),
  CHECK (matched + differs + only_outside = outside_rows)
);
CREATE INDEX import_reconciliation_recent ON import_reconciliation (institution_id,run_at DESC);

CREATE TABLE import_reconciliation_row (
  institution_id uuid NOT NULL,
  run_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 1),
  outcome text NOT NULL CHECK (outcome IN ('matched','differs','only_outside','only_nexus')),
  line integer CHECK (line >= 2),
  account_id text REFERENCES "user",
  fields text[] NOT NULL DEFAULT '{}' CHECK (fields <@ ARRAY['name','email','usn']::text[]),
  outside_name text CHECK (outside_name IS NULL OR length(outside_name) BETWEEN 1 AND 120),
  outside_email text CHECK (outside_email IS NULL OR length(outside_email) BETWEEN 3 AND 254),
  outside_usn text CHECK (outside_usn IS NULL OR outside_usn ~ '^[A-Z0-9]{6,16}$'),
  PRIMARY KEY (institution_id,run_id,position),
  FOREIGN KEY (institution_id,run_id) REFERENCES import_reconciliation,
  CHECK ((outcome = 'only_nexus') = (line IS NULL)),
  CHECK ((outcome = 'only_outside') = (account_id IS NULL)),
  CHECK ((outcome = 'differs') = (cardinality(fields) > 0)),
  CHECK (outcome = 'only_outside' OR outcome = 'differs' OR (outside_name IS NULL AND outside_email IS NULL AND outside_usn IS NULL)),
  CHECK (outcome <> 'only_outside' OR (outside_name IS NOT NULL AND outside_email IS NOT NULL AND outside_usn IS NOT NULL))
);
GRANT SELECT, INSERT ON import_reconciliation, import_reconciliation_row TO nexus_app;
