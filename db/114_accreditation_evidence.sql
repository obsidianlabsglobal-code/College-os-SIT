-- DH-024 / LE-017: accreditation evidence. A department head (for their department) or the office (institution-wide)
-- cites one existing approved record against a criterion with a short claim; the principal approves or returns it with a
-- reason. The cited record is resolved on every read, so its current state and verifier stay traceable.
CREATE TABLE accreditation_evidence (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  department_id uuid,
  criterion text NOT NULL CHECK (length(btrim(criterion)) BETWEEN 1 AND 160),
  claim text NOT NULL CHECK (length(btrim(claim)) BETWEEN 1 AND 1000),
  source_kind text NOT NULL CHECK (source_kind IN ('course_outcome','development_record','research_project','improvement_action')),
  source_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','approved','returned')),
  submitted_by text NOT NULL REFERENCES "user",
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK ((state = 'submitted') = (decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)),
  CHECK (decided_by IS NULL OR decided_by <> submitted_by)
);
CREATE UNIQUE INDEX accreditation_evidence_live ON accreditation_evidence (institution_id,lower(btrim(criterion)),source_kind,source_id) WHERE state <> 'returned';
GRANT SELECT, INSERT ON accreditation_evidence TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason) ON accreditation_evidence TO nexus_app;
