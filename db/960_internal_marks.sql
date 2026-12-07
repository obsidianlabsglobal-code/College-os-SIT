-- SA-015 (marks): per-student continuous internal evaluation marks. A current teacher of an offering defines an assessment
-- (for example IA-1, out of 30, optional weight and date) and enters each rostered student's marks, or records them absent.
-- Marks are private to the course's teachers until the assessment is published. After publication a change is a new
-- revision with a reason; earlier revisions are kept as the correction trail. Revision 1 may be edited only while unpublished.
CREATE TABLE internal_assessment (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  max_marks smallint NOT NULL CHECK (max_marks BETWEEN 1 AND 200),
  weight smallint CHECK (weight BETWEEN 1 AND 100),
  held_on date,
  created_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_by text REFERENCES "user",
  published_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering,
  CHECK ((published_by IS NULL) = (published_at IS NULL))
);
CREATE UNIQUE INDEX internal_assessment_name ON internal_assessment (institution_id,offering_id,lower(btrim(name)));

CREATE TABLE internal_mark (
  institution_id uuid NOT NULL,
  assessment_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  revision integer NOT NULL CHECK (revision > 0),
  marks numeric(4,1) CHECK (marks >= 0 AND marks * 2 = trunc(marks * 2)),
  absent boolean NOT NULL DEFAULT false,
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 300),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,assessment_id,student_id,revision),
  FOREIGN KEY (institution_id,assessment_id) REFERENCES internal_assessment,
  CHECK (absent = (marks IS NULL)),
  CHECK (revision = 1 OR reason IS NOT NULL)
);

GRANT SELECT, INSERT ON internal_assessment, internal_mark TO nexus_app;
GRANT UPDATE (published_by,published_at) ON internal_assessment TO nexus_app;
GRANT UPDATE (marks,absent,recorded_by,recorded_at) ON internal_mark TO nexus_app;
GRANT DELETE ON internal_assessment, internal_mark TO nexus_app;
