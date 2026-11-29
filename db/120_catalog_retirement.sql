-- AD-008: the office retires a course or section that no current roster uses, or restores it, with a reason. Retired
-- records keep their offerings and history but cannot get new offerings.
ALTER TABLE course ADD COLUMN retired_at timestamptz;
ALTER TABLE section ADD COLUMN retired_at timestamptz;
CREATE TABLE catalog_retirement (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  entity text NOT NULL CHECK (entity IN ('course','section')),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('retired','restored')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  changed_by text NOT NULL REFERENCES "user",
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
GRANT SELECT, INSERT ON catalog_retirement TO nexus_app;
GRANT UPDATE (retired_at) ON course, section TO nexus_app;
