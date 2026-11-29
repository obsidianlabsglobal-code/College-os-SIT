-- CR-028: external learning credentials are kept separate from institution-issued certificates.
CREATE TABLE learning_credential (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  student_id text NOT NULL REFERENCES "user",
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  issuer text NOT NULL CHECK (length(btrim(issuer)) BETWEEN 1 AND 140),
  earned_on date NOT NULL,
  evidence_url text NOT NULL CHECK (length(evidence_url) <= 2048 AND evidence_url LIKE 'https://%'),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decision text CHECK (decision IN ('verified','returned')),
  reviewed_by text REFERENCES "user",
  reviewed_at timestamptz,
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK ((decision IS NULL AND reviewed_by IS NULL AND reviewed_at IS NULL AND reason IS NULL)
    OR (decision IS NOT NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND reason IS NOT NULL))
);
CREATE INDEX learning_credential_student ON learning_credential (institution_id, student_id, submitted_at DESC, id);
CREATE INDEX learning_credential_pending ON learning_credential (institution_id, submitted_at, id)
  WHERE withdrawn_at IS NULL AND decision IS NULL;
GRANT SELECT, INSERT ON learning_credential TO nexus_app;
GRANT UPDATE (decision, reviewed_by, reviewed_at, reason, withdrawn_at) ON learning_credential TO nexus_app;
