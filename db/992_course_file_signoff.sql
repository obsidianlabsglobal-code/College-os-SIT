-- Batch Q: the department head's sign-off on an offering's course file. Each sign-off is a dated note kept as history
-- (never edited); the latest one is shown on the printable course file.
CREATE TABLE course_file_signoff (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  offering_id uuid NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 1000),
  signed_by text NOT NULL REFERENCES "user",
  signed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,offering_id) REFERENCES offering
);
CREATE INDEX course_file_signoff_offering ON course_file_signoff (institution_id,offering_id,signed_at DESC);
GRANT SELECT, INSERT ON course_file_signoff TO nexus_app;
