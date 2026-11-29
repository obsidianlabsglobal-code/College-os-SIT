-- LE-013: industry agreements. The office records an agreement (partner, purpose, optional department, term); the principal
-- approves or returns it with a reason. On an approved agreement the office assigns dated responsibilities to current staff,
-- and only the responsible person marks one done.
CREATE TABLE partnership_agreement (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  partner text NOT NULL CHECK (length(btrim(partner)) BETWEEN 1 AND 160),
  purpose text NOT NULL CHECK (length(btrim(purpose)) BETWEEN 1 AND 1000),
  department_id uuid,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  state text NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed','approved','returned')),
  recorded_by text NOT NULL REFERENCES "user",
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,department_id) REFERENCES department,
  CHECK (starts_on <= ends_on),
  CHECK ((state = 'proposed') = (decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL))
);
CREATE TABLE partnership_responsibility (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  agreement_id uuid NOT NULL,
  task text NOT NULL CHECK (length(btrim(task)) BETWEEN 1 AND 300),
  owner_id text NOT NULL REFERENCES "user",
  due_on date NOT NULL,
  assigned_by text NOT NULL REFERENCES "user",
  done_at timestamptz,
  PRIMARY KEY (institution_id,id),
  FOREIGN KEY (institution_id,agreement_id) REFERENCES partnership_agreement
);
GRANT SELECT, INSERT ON partnership_agreement, partnership_responsibility TO nexus_app;
GRANT UPDATE (state,decided_by,decided_at,decision_reason) ON partnership_agreement TO nexus_app;
GRANT UPDATE (done_at) ON partnership_responsibility TO nexus_app;
