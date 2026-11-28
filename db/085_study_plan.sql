-- PL-004: a learner-controlled study schedule. Private to the student, like the rest of My learning (083).
CREATE TABLE study_block (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  day date NOT NULL,
  starts_at time NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 15 AND 240),
  topic text NOT NULL CHECK (length(btrim(topic)) BETWEEN 1 AND 120),
  done_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id)
);
CREATE INDEX study_block_student ON study_block (institution_id,student_id,day,starts_at);
GRANT SELECT, INSERT ON study_block TO nexus_app;
GRANT UPDATE (done_at, removed_at) ON study_block TO nexus_app;
