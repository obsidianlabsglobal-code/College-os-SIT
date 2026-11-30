-- SL-007: the office publishes a directory of college offices: where each is, its hours, what to bring and how to reach it
-- (counter, phone, email or the in-app request desk). Every current member reads it; withdrawn entries leave the directory.
CREATE TABLE office_directory_entry (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  location text NOT NULL CHECK (length(btrim(location)) BETWEEN 1 AND 200),
  hours text NOT NULL CHECK (length(btrim(hours)) BETWEEN 1 AND 120),
  requirements text NOT NULL CHECK (length(btrim(requirements)) BETWEEN 1 AND 1000),
  channel text NOT NULL CHECK (channel IN ('counter','phone','email','request')),
  contact text NOT NULL CHECK (length(btrim(contact)) BETWEEN 1 AND 200),
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_by text REFERENCES "user",
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL))
);
CREATE INDEX office_directory_current ON office_directory_entry (institution_id,name) WHERE withdrawn_at IS NULL;
GRANT SELECT, INSERT ON office_directory_entry TO nexus_app;
GRANT UPDATE (withdrawn_by,withdrawn_at) ON office_directory_entry TO nexus_app;
