-- AI-015 (and AI-005, AI-017, AI-018 cases): stored results of the deterministic AURA agent evaluation suite.
-- The office runs the fixed fictional suite against the catalog runtime with a test model; nothing is sent anywhere.
CREATE TABLE aura_evaluation_run (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_by text NOT NULL REFERENCES "user",
  suite_version integer NOT NULL CHECK (suite_version > 0),
  model_label text NOT NULL CHECK (char_length(model_label) BETWEEN 1 AND 80),
  cases integer NOT NULL CHECK (cases BETWEEN 1 AND 200),
  passed integer NOT NULL CHECK (passed >= 0),
  failed integer NOT NULL CHECK (failed >= 0),
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,id),
  CHECK (passed + failed = cases),
  CHECK (finished_at >= started_at)
);
CREATE INDEX aura_evaluation_run_recent ON aura_evaluation_run (institution_id,finished_at DESC);

CREATE TABLE aura_evaluation_result (
  institution_id uuid NOT NULL,
  run_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 200),
  case_key text NOT NULL CHECK (case_key ~ '^[a-z0-9-]{3,60}$'),
  agent text NOT NULL CHECK (agent ~ '^[A-Z]{2,6}-[0-9]{3}$'),
  category text NOT NULL CHECK (category IN ('groundedness','prompt_injection','cost','tool_selection','failure_recovery')),
  passed boolean NOT NULL,
  detail text NOT NULL CHECK (char_length(detail) BETWEEN 1 AND 400),
  tool_calls integer NOT NULL CHECK (tool_calls BETWEEN 0 AND 20),
  model_calls integer NOT NULL CHECK (model_calls BETWEEN 0 AND 3),
  estimated_micros bigint NOT NULL CHECK (estimated_micros >= 0),
  PRIMARY KEY (institution_id,run_id,sequence),
  FOREIGN KEY (institution_id,run_id) REFERENCES aura_evaluation_run
);
GRANT SELECT,INSERT ON aura_evaluation_run,aura_evaluation_result TO nexus_app;
