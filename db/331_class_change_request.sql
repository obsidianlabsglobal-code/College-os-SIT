-- AGFT-007: a teacher asks the office to move one of their upcoming published classes. Nothing changes until the office
-- approves; approval moves the class through the office's own schedule service in the same transaction.
CREATE TABLE class_change_request (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  session_revision integer NOT NULL CHECK (session_revision >= 0),
  requested_by text NOT NULL REFERENCES "user",
  starts_local timestamp NOT NULL,
  ends_local timestamp NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','approved','rejected')),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,session_id) REFERENCES class_session,
  CHECK (ends_local > starts_local AND starts_local::date = ends_local::date),
  CHECK ((state = 'pending') = (decided_by IS NULL AND decided_at IS NULL)),
  CHECK (state <> 'rejected' OR decision_reason IS NOT NULL)
);
CREATE UNIQUE INDEX class_change_request_open ON class_change_request (institution_id,session_id) WHERE state = 'pending';
CREATE INDEX class_change_request_teacher ON class_change_request (institution_id,requested_by,created_at DESC);
GRANT SELECT, INSERT ON class_change_request TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason) ON class_change_request TO nexus_app;
