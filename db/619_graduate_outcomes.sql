-- CR-033: the office lists each graduating student once in a cohort year and records outcomes it verified against evidence.
-- A student holds at most one current outcome of each type; a retracted record stays for audit and is not counted.
CREATE TABLE graduate_cohort_member (
  institution_id uuid NOT NULL REFERENCES institution,
  student_id text NOT NULL REFERENCES "user",
  graduation_year smallint NOT NULL CHECK (graduation_year BETWEEN 2000 AND 2100),
  added_by text NOT NULL REFERENCES "user",
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,student_id)
);
CREATE TABLE graduate_outcome (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('placement','higher_studies','entrepreneurship')),
  evidence text NOT NULL CHECK (length(btrim(evidence)) BETWEEN 1 AND 500),
  verified_by text NOT NULL REFERENCES "user",
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  retracted_by text REFERENCES "user",
  retracted_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,student_id) REFERENCES graduate_cohort_member ON DELETE CASCADE,
  CHECK ((retracted_by IS NULL) = (retracted_at IS NULL))
);
CREATE UNIQUE INDEX graduate_outcome_current ON graduate_outcome (institution_id,student_id,kind) WHERE retracted_at IS NULL;
GRANT SELECT, INSERT ON graduate_cohort_member TO nexus_app;
GRANT SELECT, INSERT ON graduate_outcome TO nexus_app;
GRANT UPDATE (retracted_by,retracted_at) ON graduate_outcome TO nexus_app;
