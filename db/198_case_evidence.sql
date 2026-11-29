-- OP-007 / OP-015: evidence on repair and safety reports. The reporter attaches photos when reporting; the owner attaches a photo
-- or PDF when recording the outcome, which the reporter sees before confirming or reopening. Files are kept privately in the
-- database and served only through an access-checked download; the type is recorded from the file's own bytes.
CREATE TABLE case_evidence (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL,
  stage text NOT NULL CHECK (stage IN ('report','resolution')),
  filename text NOT NULL CHECK (length(btrim(filename)) BETWEEN 1 AND 150),
  mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png','application/pdf')),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 4194304),
  uploaded_by text NOT NULL REFERENCES "user",
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,case_id) REFERENCES case_record ON DELETE CASCADE,
  CHECK (stage = 'resolution' OR mime <> 'application/pdf')
);
CREATE INDEX case_evidence_case ON case_evidence (institution_id,case_id,created_at);
GRANT SELECT, INSERT ON case_evidence TO nexus_app;
