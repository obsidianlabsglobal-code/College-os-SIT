-- Who opened a student's private record (marks and attendance of one person, fees, a case, mentoring notes, personal details), once per
-- opening. The student reads it on Your data, the office in the audit log. The app can add rows and read them, never change one; the
-- worker removes them after a year (lib/retention.ts). Additive: the previous build does not know the table.
CREATE TABLE record_access (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  institution_id uuid NOT NULL REFERENCES institution,
  subject_id text NOT NULL REFERENCES "user" ON DELETE CASCADE,
  reader_id text NOT NULL REFERENCES "user" ON DELETE CASCADE,
  reader_role text NOT NULL CHECK (reader_role IN ('student','faculty','hod','admin','principal','transport','driver','guardian')),
  what text NOT NULL CHECK (what IN ('details','list','marks','attendance','fees','case','support','mentoring','file','application')),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (subject_id <> reader_id)
);
CREATE INDEX record_access_subject ON record_access (institution_id,subject_id,opened_at DESC);
CREATE INDEX record_access_time ON record_access (institution_id,opened_at DESC);
CREATE INDEX record_access_age ON record_access (opened_at);
GRANT SELECT, INSERT ON record_access TO nexus_app;
GRANT SELECT, DELETE ON record_access TO nexus_worker;
