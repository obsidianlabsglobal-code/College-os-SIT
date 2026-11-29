CREATE TABLE class_change_proposal (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL,
  session_revision integer NOT NULL CHECK (session_revision >= 0),
  faculty_id text NOT NULL REFERENCES "user",
  starts_at timestamp NOT NULL,
  ends_at timestamp NOT NULL CHECK (ends_at > starts_at),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at timestamptz,
  decided_by text REFERENCES "user",
  decision_reason text,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,session_id) REFERENCES class_session,
  CHECK ((status='pending') = (decided_at IS NULL)),
  CHECK ((status='pending') = (decided_by IS NULL))
);
CREATE UNIQUE INDEX class_change_pending ON class_change_proposal (institution_id,session_id) WHERE status='pending';
GRANT SELECT,INSERT ON class_change_proposal TO nexus_app;
GRANT UPDATE (status,decided_at,decided_by,decision_reason) ON class_change_proposal TO nexus_app;
