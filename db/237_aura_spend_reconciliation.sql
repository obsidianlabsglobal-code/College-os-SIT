-- AI-010, AI-005: AURA spending limits per institution and AI feature, a usage ledger for catalog agent model calls,
-- and reconciliation of recorded usage against a fictional provider usage statement that the office imports.
-- Nothing here calls a provider: a statement is text the office pastes, and every match is by provider request ID.
CREATE TABLE aura_spend_cap (
  institution_id uuid NOT NULL REFERENCES institution,
  feature text NOT NULL CHECK (feature IN ('all','event_suggestions','request_interpretation','study_tutor','knowledge_assistant',
    'faculty_workflow','catalog_agents')),
  period text NOT NULL CHECK (period IN ('day','month')),
  cap_micros bigint NOT NULL CHECK (cap_micros BETWEEN 1 AND 1000000000),
  set_by text NOT NULL REFERENCES "user",
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (institution_id,feature,period)
);
GRANT SELECT,INSERT,DELETE ON aura_spend_cap TO nexus_app;
GRANT UPDATE (cap_micros,set_by,set_at) ON aura_spend_cap TO nexus_app;

-- Worst-case spend is reserved before a catalog agent's paid model call and replaced by reported usage after it.
-- A call whose outcome is unknown keeps its reservation as spent until a statement shows otherwise.
CREATE TABLE aura_usage_reservation (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id text NOT NULL REFERENCES "user",
  feature text NOT NULL CHECK (feature IN ('event_suggestions','request_interpretation','study_tutor','knowledge_assistant',
    'faculty_workflow','catalog_agents')),
  operation text NOT NULL CHECK (char_length(operation) BETWEEN 1 AND 100),
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','settled','failed','indeterminate')),
  reserved_micros bigint NOT NULL CHECK (reserved_micros BETWEEN 1 AND 1000000000),
  cost_micros bigint CHECK (cost_micros BETWEEN 0 AND 1000000000),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  provider_request_id text CHECK (provider_request_id IS NULL OR char_length(provider_request_id) BETWEEN 3 AND 120),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  settled_at timestamptz,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,actor_id,operation),
  CHECK ((state='reserved') = (settled_at IS NULL)),
  CHECK (state<>'settled' OR cost_micros IS NOT NULL)
);
CREATE INDEX aura_usage_reservation_spend ON aura_usage_reservation (institution_id,created_at DESC);
GRANT SELECT,INSERT ON aura_usage_reservation TO nexus_app;
GRANT UPDATE (state,cost_micros,input_tokens,output_tokens,provider_request_id,settled_at) ON aura_usage_reservation TO nexus_app;

CREATE TABLE aura_provider_statement (
  institution_id uuid NOT NULL REFERENCES institution,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  reference text NOT NULL CHECK (char_length(reference) BETWEEN 1 AND 80),
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 60),
  period_from date NOT NULL,
  period_to date NOT NULL,
  imported_by text NOT NULL REFERENCES "user",
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  line_count integer NOT NULL CHECK (line_count BETWEEN 1 AND 2000),
  billed_micros bigint NOT NULL CHECK (billed_micros >= 0),
  recorded_micros bigint NOT NULL CHECK (recorded_micros >= 0),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','reconciled')),
  reconciled_by text REFERENCES "user",
  reconciled_at timestamptz,
  PRIMARY KEY (institution_id,id),
  UNIQUE (institution_id,reference),
  CHECK (period_to >= period_from AND period_to - period_from <= 92),
  CHECK ((state='reconciled') = (reconciled_at IS NOT NULL AND reconciled_by IS NOT NULL))
);
GRANT SELECT,INSERT ON aura_provider_statement TO nexus_app;
GRANT UPDATE (state,reconciled_by,reconciled_at) ON aura_provider_statement TO nexus_app;

CREATE TABLE aura_statement_line (
  institution_id uuid NOT NULL,
  statement_id uuid NOT NULL,
  line integer NOT NULL CHECK (line BETWEEN 1 AND 2000),
  provider_request_id text NOT NULL CHECK (char_length(provider_request_id) BETWEEN 3 AND 120),
  occurred_on date NOT NULL,
  model text NOT NULL CHECK (char_length(model) BETWEEN 1 AND 100),
  input_tokens integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens integer NOT NULL CHECK (output_tokens >= 0),
  billed_micros bigint NOT NULL CHECK (billed_micros BETWEEN 0 AND 1000000000),
  PRIMARY KEY (institution_id,statement_id,line),
  FOREIGN KEY (institution_id,statement_id) REFERENCES aura_provider_statement
);
GRANT SELECT,INSERT ON aura_statement_line TO nexus_app;

-- One row per statement line or recorded call in the period. Every difference waits for the office's review note.
CREATE TABLE aura_reconciliation_item (
  institution_id uuid NOT NULL,
  statement_id uuid NOT NULL,
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 6000),
  kind text NOT NULL CHECK (kind IN ('matched','amount_differs','tokens_differ','not_recorded','not_billed','unconfirmed','duplicate_line')),
  feature text CHECK (feature IS NULL OR feature IN ('event_suggestions','request_interpretation','study_tutor','knowledge_assistant',
    'faculty_workflow','catalog_agents')),
  ledger text CHECK (ledger IS NULL OR ledger IN ('request','tutor','agent')),
  record_ref text CHECK (record_ref IS NULL OR char_length(record_ref) BETWEEN 1 AND 100),
  provider_request_id text CHECK (provider_request_id IS NULL OR char_length(provider_request_id) BETWEEN 3 AND 120),
  line integer CHECK (line BETWEEN 1 AND 2000),
  occurred_at timestamptz,
  recorded_micros bigint CHECK (recorded_micros >= 0),
  billed_micros bigint CHECK (billed_micros >= 0),
  recorded_tokens integer CHECK (recorded_tokens >= 0),
  billed_tokens integer CHECK (billed_tokens >= 0),
  review_state text NOT NULL CHECK (review_state IN ('none','open','reviewed')),
  review_note text CHECK (review_note IS NULL OR char_length(review_note) BETWEEN 3 AND 500),
  reviewed_by text REFERENCES "user",
  reviewed_at timestamptz,
  PRIMARY KEY (institution_id,statement_id,sequence),
  FOREIGN KEY (institution_id,statement_id) REFERENCES aura_provider_statement,
  CHECK ((kind='matched') = (review_state='none')),
  CHECK ((review_state='reviewed') = (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL AND review_note IS NOT NULL))
);
GRANT SELECT,INSERT ON aura_reconciliation_item TO nexus_app;
GRANT UPDATE (review_state,review_note,reviewed_by,reviewed_at) ON aura_reconciliation_item TO nexus_app;
