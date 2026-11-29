-- DH-021: a HOD reviews the fixtures and training sessions of teams in their department's scope (a department team, or
-- an open team with a selected player who is a current student of the department). Each review marks the activity
-- reviewed or flags a concern with a reason, for example a clash with a class or an exam. Reviews are kept; the latest
-- one from a department is its current position. Reviews never change the fixture or the training session.
CREATE TABLE sport_department_review (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid NOT NULL,
  fixture_id uuid,
  training_id uuid,
  decision text NOT NULL CHECK (decision IN ('reviewed','concern')),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  reviewed_by text NOT NULL REFERENCES "user",
  reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  FOREIGN KEY (institution_id,fixture_id) REFERENCES sport_fixture,
  FOREIGN KEY (institution_id,training_id) REFERENCES team_training,
  CHECK (num_nonnulls(fixture_id,training_id) = 1),
  CHECK (decision = 'reviewed' OR reason IS NOT NULL)
);
CREATE INDEX sport_department_review_fixture ON sport_department_review (institution_id,fixture_id,reviewed_at DESC) WHERE fixture_id IS NOT NULL;
CREATE INDEX sport_department_review_training ON sport_department_review (institution_id,training_id,reviewed_at DESC) WHERE training_id IS NOT NULL;
GRANT SELECT, INSERT ON sport_department_review TO nexus_app;
