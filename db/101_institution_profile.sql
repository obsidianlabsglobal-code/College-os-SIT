-- ID-011: per-college configuration the office keeps up to date: a short display name, the current academic year and
-- the campuses. Departments, schemes (programmes) and terms already have their own tables; the interface is English only.
CREATE TABLE institution_profile (
  institution_id uuid PRIMARY KEY REFERENCES institution,
  short_name text CHECK (short_name IS NULL OR length(btrim(short_name)) BETWEEN 1 AND 24),
  academic_year text CHECK (academic_year IS NULL OR academic_year ~ '^20[0-9]{2}-[0-9]{2}$'),
  updated_by text REFERENCES "user",
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE campus (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  address text CHECK (address IS NULL OR length(btrim(address)) BETWEEN 1 AND 200),
  retired_at timestamptz,
  PRIMARY KEY (institution_id,id)
);
CREATE UNIQUE INDEX campus_name ON campus (institution_id,lower(name)) WHERE retired_at IS NULL;
GRANT SELECT, INSERT ON institution_profile, campus TO nexus_app;
GRANT UPDATE (short_name,academic_year,updated_by,updated_at) ON institution_profile TO nexus_app;
GRANT UPDATE (name,address,retired_at) ON campus TO nexus_app;
