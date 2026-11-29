-- AD-014: scholarship schemes posted by the office, student applications with a recorded eligibility check, routing by the
-- office to the principal, and the principal's decision with a reason. NEXUS records the check and the decision; it never
-- awards anything itself and moves no money.
CREATE TABLE scholarship_scheme (
  institution_id uuid REFERENCES institution NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  sponsor text NOT NULL CHECK (length(btrim(sponsor)) BETWEEN 1 AND 160),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 1000),
  min_semester integer NOT NULL CHECK (min_semester BETWEEN 1 AND 10),
  max_semester integer NOT NULL CHECK (max_semester BETWEEN 1 AND 10),
  closes_on date NOT NULL,
  posted_by text NOT NULL REFERENCES "user",
  posted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  withdrawn_at timestamptz,
  PRIMARY KEY (institution_id,id),
  CHECK (max_semester >= min_semester)
);
CREATE TABLE scholarship_application (
  institution_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  scheme_id uuid NOT NULL,
  student_id text NOT NULL REFERENCES "user",
  statement text NOT NULL CHECK (length(btrim(statement)) BETWEEN 1 AND 2000),
  -- The eligibility check as last run (at submission, and again when the office routes it): each named check with pass or fail. Metadata about the record, not a decision.
  checks jsonb NOT NULL CHECK (jsonb_typeof(checks)='array'),
  eligible boolean NOT NULL,
  state text NOT NULL DEFAULT 'submitted' CHECK (state IN ('submitted','routed','awarded','declined','withdrawn')),
  submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  routed_by text REFERENCES "user",
  routed_at timestamptz,
  route_note text CHECK (route_note IS NULL OR length(btrim(route_note)) BETWEEN 1 AND 500),
  decided_by text REFERENCES "user",
  decided_at timestamptz,
  decision_reason text CHECK (decision_reason IS NULL OR length(btrim(decision_reason)) BETWEEN 1 AND 500),
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,scheme_id,student_id),
  FOREIGN KEY (institution_id,scheme_id) REFERENCES scholarship_scheme,
  CHECK ((routed_at IS NULL) = (routed_by IS NULL) AND (routed_at IS NULL) = (route_note IS NULL)),
  CHECK ((state IN ('awarded','declined')) = (decided_at IS NOT NULL AND decided_by IS NOT NULL AND decision_reason IS NOT NULL)),
  CHECK (state NOT IN ('routed','awarded','declined') OR routed_at IS NOT NULL)
);
GRANT SELECT, INSERT ON scholarship_scheme, scholarship_application TO nexus_app;
GRANT UPDATE (withdrawn_at) ON scholarship_scheme TO nexus_app;
GRANT UPDATE (checks,eligible,state,routed_by,routed_at,route_note,decided_by,decided_at,decision_reason) ON scholarship_application TO nexus_app;
