-- SA-006 / SA-007: approved attendance exceptions (medical leave, official duty). A student asks for a date range; an HOD of a
-- department whose course the student is on decides with a reason. Absences inside an approved range do not count against
-- eligibility. The recorded marks themselves are never changed.
CREATE TABLE attendance_exception (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  starts_on date NOT NULL,
  ends_on date NOT NULL CHECK (ends_on >= starts_on AND ends_on - starts_on <= 30),
  kind text NOT NULL CHECK (kind IN ('medical','official_duty','other')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','declined')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK ((state = 'requested') = (decided_at IS NULL))
);
CREATE INDEX attendance_exception_student ON attendance_exception (institution_id,student_id,starts_on);
GRANT SELECT, INSERT ON attendance_exception TO nexus_app;
GRANT UPDATE (state, decided_by, decided_at, decision_reason) ON attendance_exception TO nexus_app;
