-- SL-016: the office records student representatives, elected or appointed, college-wide or for one department, with the
-- reason (for example the election it follows). Ending a term also needs a reason. Every current member reads the current
-- representatives; the office also reads past terms.
CREATE TABLE student_representative (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  position text NOT NULL CHECK (length(btrim(position)) BETWEEN 1 AND 120),
  department_id uuid,
  basis text NOT NULL CHECK (basis IN ('elected','appointed')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  recorded_by text NOT NULL REFERENCES "user",
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_by text REFERENCES "user",
  ended_at timestamptz,
  end_reason text CHECK (length(btrim(end_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((ended_at IS NULL) = (ended_by IS NULL) AND (ended_at IS NULL) = (end_reason IS NULL))
);
CREATE UNIQUE INDEX student_representative_current ON student_representative (institution_id,student_id,lower(position),coalesce(department_id,'00000000-0000-0000-0000-000000000000'::uuid)) WHERE ended_at IS NULL;
GRANT SELECT, INSERT ON student_representative TO nexus_app;
GRANT UPDATE (ended_by,ended_at,end_reason) ON student_representative TO nexus_app;
